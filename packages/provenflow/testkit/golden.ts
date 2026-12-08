/**
 * The golden runner: a scenario is a list of commands, each with the reply, events and effects it
 * must produce. Imports node:assert only, plus types, so a host can copy it; the core and a store
 * factory are passed in.
 *
 * Scenario format (JSON, format 1):
 *   {
 *     "format": 1, "name": "...", "description": "...",
 *     "given": { "config": { "maxAwaiting": null }, "state": { ...fields laid over initialState } },
 *     "steps": [
 *       { "at": "<ISO>", "cmd": { "type", "by", "cmdId", "payload" },     // cmd.at is the step's at
 *         "reply":   { ... },        // subset of the reply; absent: { "ok": true }
 *         "events":  [ ... ],        // exactly these, in order, as stored: with seq, without ts
 *                                    //   (every stored ts must equal the step's at); absent: []
 *         "effects": [ ... ],        // exactly these, in order; absent: []
 *         "changes": [ ... ] }       // optional: rows a host's projector derives from the state
 *     ],                             //   before and after (atrium's `on` rows); any order
 *     "final": { "state": { ... }, "lastSeq": 7 }   // state: subset of the stored state
 *   }
 *
 * Ids come from env.newId: "<prefix>-<n>", counted per prefix from 1, so runs are reproducible.
 */
import assert from "node:assert/strict";
import type { FlowStore } from "../src/store.ts";
import type { Command, FlowState, StepEnv, StepResult } from "../src/types.ts";

export const GOLDEN_FORMAT = 1;

export interface GoldenStep {
	at: string;
	cmd: Omit<Command, "at">;
	note?: string;
	reply?: Record<string, unknown>;
	events?: Record<string, unknown>[];
	effects?: Record<string, unknown>[];
	changes?: unknown[];
}

export interface GoldenScenario {
	format: number;
	name: string;
	description?: string;
	given?: { config?: Partial<FlowState["config"]>; state?: Record<string, unknown> };
	steps: GoldenStep[];
	final?: { state?: Record<string, unknown>; lastSeq?: number };
}

export interface GoldenCore {
	step: (state: FlowState, cmd: Command, env: StepEnv) => StepResult;
	initialState: (config?: Partial<FlowState["config"]>) => FlowState;
	makeStore: () => FlowStore;
	/** Rows describing what changed from one state to the next (for scenarios with `changes`). */
	project?: (before: FlowState, after: FlowState) => unknown[];
}

export async function runGolden(scenario: GoldenScenario, core: GoldenCore): Promise<void> {
	assert.equal(scenario.format, GOLDEN_FORMAT, `${scenario.name}: format ${scenario.format}, this runner reads ${GOLDEN_FORMAT}`);
	assert.ok(Array.isArray(scenario.steps) && scenario.steps.length > 0, `${scenario.name}: no steps`);
	const store = core.makeStore();
	const start = { ...core.initialState(scenario.given?.config), ...(scenario.given?.state ?? {}) } as FlowState;
	const seeded = await store.commit({ state: start, events: [], at: scenario.steps[0]!.at, expectRev: 0 });
	assert.ok(seeded.ok, `${scenario.name}: the store refused the starting state`);

	const counters = new Map<string, number>();
	const newId = (prefix: string) => {
		const n = (counters.get(prefix) ?? 0) + 1;
		counters.set(prefix, n);
		return `${prefix}-${n}`;
	};

	for (const [i, s] of scenario.steps.entries()) {
		const where = `${scenario.name}, step ${i + 1} (${s.cmd.type}${s.note ? `: ${s.note}` : ""})`;
		const { state, rev } = await store.load();
		assert.ok(state, `${where}: no state in the store`);
		const before = JSON.stringify(state);
		const cmd = { ...s.cmd, at: s.at } as Command;
		const out = core.step(state, cmd, { now: s.at, newId });
		assert.equal(JSON.stringify(state), before, `${where}: step changed the state it was given`);

		assertSubset(s.reply ?? { ok: true }, out.reply, `${where}: reply`);
		const committed = await store.commit({ state: out.state, events: out.events, at: s.at, expectRev: rev });
		assert.ok(committed.ok, `${where}: the store refused the commit`);
		for (const e of committed.events) assert.equal(e.ts, s.at, `${where}: event ${e.seq} has ts ${e.ts}`);
		const events = committed.events.map(({ ts: _ts, ...rest }) => rest);
		assert.deepEqual(events, s.events ?? [], `${where}: events`);
		assert.deepEqual(JSON.parse(JSON.stringify(out.effects)), s.effects ?? [], `${where}: effects`);

		if (s.changes !== undefined) {
			assert.ok(core.project, `${where}: the scenario lists changes, but no projector was given`);
			const rows = core.project(state, out.state);
			assert.deepEqual(sortRows(rows), sortRows(s.changes), `${where}: changes`);
		}
	}

	if (scenario.final?.state) assertSubset(scenario.final.state, (await store.load()).state, `${scenario.name}: final state`);
	if (scenario.final?.lastSeq !== undefined) assert.equal(await store.lastSeq(), scenario.final.lastSeq, `${scenario.name}: final lastSeq`);
}

const sortRows = (rows: unknown[]) => rows.map((r) => JSON.stringify(r)).sort();

/** expected must be found in actual: objects by their listed keys, arrays element by element and of the same length. */
export function assertSubset(expected: unknown, actual: unknown, where: string): void {
	if (Array.isArray(expected)) {
		assert.ok(Array.isArray(actual), `${where}: expected an array, got ${JSON.stringify(actual)}`);
		assert.equal(actual.length, expected.length, `${where}: length (got ${JSON.stringify(actual)})`);
		expected.forEach((e, i) => assertSubset(e, actual[i], `${where}[${i}]`));
		return;
	}
	if (typeof expected === "object" && expected !== null) {
		assert.ok(typeof actual === "object" && actual !== null && !Array.isArray(actual), `${where}: expected an object, got ${JSON.stringify(actual)}`);
		for (const [k, v] of Object.entries(expected)) {
			assert.ok(Object.hasOwn(actual, k), `${where}.${k}: missing (got ${JSON.stringify(actual)})`);
			assertSubset(v, (actual as Record<string, unknown>)[k], `${where}.${k}`);
		}
		return;
	}
	assert.deepEqual(actual, expected, `${where}`);
}

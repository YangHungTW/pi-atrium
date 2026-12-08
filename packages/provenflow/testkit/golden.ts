/**
 * The golden runner: a scenario is a list of steps, each a command or a host's report on an effect,
 * with the reply, events, effects and state changes it must produce. Imports node:assert only, plus
 * types, so a host can copy it; the core, a store factory and (for `changes`) a projector are passed in.
 *
 * Scenario format (JSON, format 2):
 *   {
 *     "format": 2, "name": "...", "description": "...",
 *     "actors": { "user": { "kind": "person" }, ... },  // names a step's `by` may use instead of an Actor
 *     "given": { "config": { "maxAwaiting": null }, "state": { ...fields laid over initialState } },
 *     "steps": [
 *       { "at": "<ISO>",
 *         "cmd": { "type", "by", "cmdId", "payload" },  // cmd.at is the step's at; by: an Actor or a name in actors
 *         // or, instead of cmd, what the host reports on an effect (sent as effect.report, by the host):
 *         "report": { "effectId" | "effect": "<kind>", "outcome", "data", "reason", "by": "<host name>" },
 *         "group": "...",               // consecutive steps with the same group are one group (atrium: one `do`)
 *         "reply":   { ... },           // subset of the reply; absent: { "ok": true }
 *         "events":  [ ... ],           // exactly these, in order, as stored: with seq, without ts (every
 *                                       //   stored ts must equal the step's at); absent: not checked;
 *                                       //   [] : no events at all
 *         "effects": [ ... ],           // exactly these, in order; absent: not checked; [] : none
 *         "changes": [ ... ] }          // rows the projector derives from each state change
 *     ],
 *     "final": { "state": { ... }, "lastSeq": 7 }  // state: subset of the stored state
 *   }
 *
 * `changes` are checked per group, never per step: the expected rows are those written on any step
 * of the group, the actual rows are those of every step in it, one after the other (so an in-between
 * state shows: planned→queued and queued→running, not planned→running). Both are compared as
 * multisets, in any order. A group where no step writes `changes` is not checked.
 *
 * Ids come from env.newId: "<prefix>-<n>", counted per prefix from 1, so runs are reproducible.
 */
import assert from "node:assert/strict";
import type { FlowStore } from "../src/store.ts";
import type { Actor, Command, FlowState, StepEnv, StepResult } from "../src/types.ts";

export const GOLDEN_FORMAT = 2;

/** What the host reports on an effect: the runner sends it as effect.report, by the host. */
export interface GoldenReport {
	/** The effect, by id; or by `effect`, its kind, when exactly one of that kind is pending. */
	effectId?: string;
	effect?: string;
	outcome: string;
	data?: Record<string, unknown>;
	reason?: string;
	/** The host's name (default "hub"). */
	by?: string;
	cmdId?: string;
}

export interface GoldenStep {
	at: string;
	cmd?: Omit<Command, "at" | "by"> & { by: Actor | string };
	report?: GoldenReport;
	group?: string;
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
	actors?: Record<string, Actor>;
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

const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
const STEP_KEYS = new Set(["at", "cmd", "report", "group", "note", "reply", "events", "effects", "changes"]);
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isText = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;

/** Every problem with the scenario's form (not its expectations); [] when the runner can read it. */
export function validateScenario(s: unknown): string[] {
	if (!isObj(s)) return ["a scenario is an object"];
	const out: string[] = [];
	if (s.format !== GOLDEN_FORMAT) out.push(`format ${String(s.format)}: this runner reads ${GOLDEN_FORMAT}`);
	if (!isText(s.name)) out.push("name");
	const actors = isObj(s.actors) ? s.actors : {};
	if (s.actors !== undefined && !isObj(s.actors)) out.push("actors is an object");
	for (const [name, a] of Object.entries(actors)) if (!isObj(a) || !["person", "agent", "host"].includes(a.kind as string)) out.push(`actors.${name}: kind`);
	if (!Array.isArray(s.steps) || s.steps.length === 0) return [...out, "steps: at least one"];
	s.steps.forEach((st: unknown, i: number) => {
		const at = `steps[${i}]`;
		if (!isObj(st)) return void out.push(`${at}: an object`);
		for (const k of Object.keys(st)) if (!STEP_KEYS.has(k)) out.push(`${at}.${k}: unknown key`);
		if (typeof st.at !== "string" || !ISO_RE.test(st.at)) out.push(`${at}.at: an ISO time`);
		if ((st.cmd === undefined) === (st.report === undefined)) out.push(`${at}: exactly one of cmd and report`);
		if (st.cmd !== undefined) {
			const c = st.cmd;
			if (!isObj(c) || !isText(c.type) || !isText(c.cmdId) || !("payload" in c)) out.push(`${at}.cmd: type, cmdId and payload`);
			else if (typeof c.by === "string" ? !Object.hasOwn(actors, c.by) : !isObj(c.by)) out.push(`${at}.cmd.by: an Actor or a name in actors (${JSON.stringify(c.by)})`);
		}
		if (st.report !== undefined) {
			const r = st.report;
			if (!isObj(r) || !isText(r.outcome)) out.push(`${at}.report: outcome`);
			else if (isText(r.effectId) === isText(r.effect)) out.push(`${at}.report: exactly one of effectId and effect`);
		}
		for (const k of ["events", "effects", "changes"]) if (st[k] !== undefined && !Array.isArray(st[k])) out.push(`${at}.${k}: an array`);
		if (st.reply !== undefined && !isObj(st.reply)) out.push(`${at}.reply: an object`);
		if (st.group !== undefined && !isText(st.group)) out.push(`${at}.group: a name`);
	});
	return out;
}

export async function runGolden(scenario: GoldenScenario, core: GoldenCore): Promise<void> {
	const problems = validateScenario(scenario);
	assert.deepEqual(problems, [], `${scenario.name}: the scenario's form`);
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
	const actors = scenario.actors ?? {};

	// the group being collected: its name, the rows expected and the rows seen so far
	let group: { name: string; where: string; expected: unknown[] | undefined; actual: unknown[] } | undefined;
	const closeGroup = () => {
		if (!group || group.expected === undefined) return;
		assert.deepEqual(sortRows(group.actual), sortRows(group.expected), `${group.where}: changes`);
	};

	for (const [i, s] of scenario.steps.entries()) {
		const { state, rev } = await store.load();
		assert.ok(state, `${scenario.name}, step ${i + 1}: no state in the store`);
		const cmd = s.cmd ? ({ ...s.cmd, by: typeof s.cmd.by === "string" ? actors[s.cmd.by]! : s.cmd.by, at: s.at } as Command) : reportCommand(s.report!, state, s.at, i);
		const where = `${scenario.name}, step ${i + 1} (${s.cmd ? cmd.type : `report ${(cmd.payload as { effectId: string }).effectId}`}${s.note ? `: ${s.note}` : ""})`;

		const name = s.group ?? `#${i}`;
		if (group?.name !== name) {
			closeGroup();
			group = { name, where: s.group ? `${scenario.name}, group ${s.group} (from step ${i + 1})` : where, expected: undefined, actual: [] };
		}
		if (s.changes !== undefined) group.expected = [...(group.expected ?? []), ...s.changes];

		const before = JSON.stringify(state);
		const out = core.step(state, cmd, { now: s.at, newId });
		assert.equal(JSON.stringify(state), before, `${where}: step changed the state it was given`);

		assertSubset(s.reply ?? { ok: true }, out.reply, `${where}: reply`);
		const committed = await store.commit({ state: out.state, events: out.events, at: s.at, expectRev: rev });
		assert.ok(committed.ok, `${where}: the store refused the commit`);
		for (const e of committed.events) assert.equal(e.ts, s.at, `${where}: event ${e.seq} has ts ${e.ts}`);
		if (s.events !== undefined) assert.deepEqual(committed.events.map(({ ts: _ts, ...rest }) => rest), s.events, `${where}: events`);
		if (s.effects !== undefined) assert.deepEqual(JSON.parse(JSON.stringify(out.effects)), s.effects, `${where}: effects`);
		if (core.project) group.actual.push(...core.project(state, out.state));
		else assert.ok(group.expected === undefined, `${where}: the scenario lists changes, but no projector was given`);
	}
	closeGroup();

	if (scenario.final?.state) assertSubset(scenario.final.state, (await store.load()).state, `${scenario.name}: final state`);
	if (scenario.final?.lastSeq !== undefined) assert.equal(await store.lastSeq(), scenario.final.lastSeq, `${scenario.name}: final lastSeq`);
}

/** A report step as the effect.report command the host would send. */
function reportCommand(r: GoldenReport, state: FlowState, at: string, i: number): Command {
	let effectId = r.effectId;
	if (effectId === undefined) {
		const ofKind = Object.values(state.pending).filter((e) => e.kind === r.effect);
		assert.equal(ofKind.length, 1, `step ${i + 1}: report on "${r.effect}": ${ofKind.length} pending effects of that kind (${ofKind.map((e) => e.effectId).join(", ")})`);
		effectId = ofKind[0]!.effectId;
	}
	const payload = { effectId, outcome: r.outcome, ...(r.data !== undefined ? { data: r.data } : {}), ...(r.reason !== undefined ? { reason: r.reason } : {}) };
	return { type: "effect.report", at, by: { kind: "host", name: r.by ?? "hub" }, cmdId: r.cmdId ?? `report-${i + 1}`, payload };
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

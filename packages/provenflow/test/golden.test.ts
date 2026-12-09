// Every scenario in golden/ through the runner, then proof that the runner notices a changed
// expectation: each expected event, effect and reply is altered in turn and the run must fail.
// Then the runner's rules one by one: changes per group (one atrium `do`), events and effects left
// unchecked when absent, the in-between states of a group, the host's reports on effects.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { type FlowState, initialState, MemoryStore, step } from "../src/index.ts";
import { type GoldenCore, type GoldenScenario, runGolden, validateScenario } from "../testkit/golden.ts";

const DIR = new URL("../golden/", import.meta.url);
const files = readdirSync(DIR).filter((f) => f.endsWith(".json")).sort();
const load = (f: string) => JSON.parse(readFileSync(new URL(f, DIR), "utf8")) as GoldenScenario;
const core: GoldenCore = { step, initialState, makeStore: () => new MemoryStore() };
const fails = async (s: GoldenScenario, core2: GoldenCore = core) => assert.rejects(runGolden(s, core2), assert.AssertionError);

test("the scenarios are there", () => {
	assert.deepEqual(files, ["confirm-answered.json", "confirm-auto-approved.json", "confirm-withdrawn.json", "effect-data.json", "guard-denied.json"]);
});

for (const f of files) {
	describe(`golden ${f}`, () => {
		test("passes", async () => {
			await runGolden(load(f), core);
		});

		test("fails when any expected event is changed, dropped or added", async () => {
			const base = load(f);
			let changed = 0;
			for (const [i, s] of base.steps.entries()) {
				assert.ok(Array.isArray(s.events), `step ${i + 1} says what events it expects (an empty list too)`);
				for (const j of (s.events ?? []).keys()) {
					for (const mutate of [
						(e: Record<string, unknown>) => ({ ...e, type: `${e.type}.x` }),
						(e: Record<string, unknown>) => ({ ...e, seq: (e.seq as number) + 1 }),
						(e: Record<string, unknown>) => ({ ...e, extra: true }),
						(e: Record<string, unknown>) => Object.fromEntries(Object.entries(e).filter(([k]) => k !== Object.keys(e).at(-1))),
					]) {
						const sc = load(f);
						sc.steps[i]!.events![j] = mutate(sc.steps[i]!.events![j]!);
						await fails(sc);
						changed++;
					}
					const dropped = load(f);
					dropped.steps[i]!.events!.splice(j, 1);
					await fails(dropped);
				}
				const added = load(f);
				added.steps[i]!.events = [...(added.steps[i]!.events ?? []), { seq: 999, type: "attention" }];
				await fails(added);
			}
			assert.ok(changed > 0, "the scenario has events to change");
		});

		test("fails when an expected effect, the reply or the final state is changed", async () => {
			const base = load(f);
			for (const [i, s] of base.steps.entries()) {
				const sc = load(f);
				sc.steps[i]!.effects = [...(s.effects ?? []), { effectId: "eff-x", kind: "notify" }];
				await fails(sc);
				const r = load(f);
				r.steps[i]!.reply = { ...(s.reply ?? { ok: true }), ok: !(s.reply?.ok ?? true) };
				await fails(r);
			}
			const fin = load(f);
			fin.final = { ...fin.final, lastSeq: (fin.final?.lastSeq ?? 0) + 1 };
			await fails(fin);
		});
	});
}

// ---- the runner's rules ------------------------------------------------------------------------

const AT = "2026-12-08T09:00:00.000Z";
const host = { kind: "host", name: "hub" } as const;
const openCmd = (cmdId: string, title = "t") => ({ type: "ask.open", cmdId, by: host, payload: { kind: "kill", title, detail: "", choices: [{ id: "kill", label: "kill" }] } });
/** A projector over open asks: one row per ask added or gone, and one for the count. */
const project = (b: FlowState, a: FlowState) => {
	const rows: unknown[] = [];
	for (const id of Object.keys(a.asks)) if (!Object.hasOwn(b.asks, id)) rows.push({ on: "ask", ask: id, from: null, to: "open" });
	for (const id of Object.keys(b.asks)) if (!Object.hasOwn(a.asks, id)) rows.push({ on: "ask", ask: id, from: "open", to: null });
	const n = (s: FlowState) => Object.keys(s.asks).length;
	if (n(a) !== n(b)) rows.push({ on: "open", from: n(b), to: n(a) });
	return rows;
};
const withProjector: GoldenCore = { ...core, project };
const scenario = (steps: GoldenScenario["steps"], extra: Partial<GoldenScenario> = {}): GoldenScenario => ({ format: 2, name: "rule", steps, ...extra });

test("(1) changes are compared per group: the rows of every step between two atrium `do`s, together", async () => {
	// two steps, one group; the rows may be written on any step of it
	const rows = [
		{ on: "ask", ask: "ask-1", from: null, to: "open" },
		{ on: "open", from: 0, to: 1 },
		{ on: "ask", ask: "ask-2", from: null, to: "open" },
		{ on: "open", from: 1, to: 2 },
	];
	await runGolden(scenario([{ at: AT, group: "do-1", cmd: openCmd("a"), changes: rows }, { at: AT, group: "do-1", cmd: openCmd("b") }]), withProjector);
	await runGolden(scenario([{ at: AT, group: "do-1", cmd: openCmd("a") }, { at: AT, group: "do-1", cmd: openCmd("b"), changes: [...rows].reverse() }]), withProjector);
	// per step, the same rows would not match: the first step makes only half of them
	await fails(scenario([{ at: AT, cmd: openCmd("a"), changes: rows }, { at: AT, cmd: openCmd("b") }]), withProjector);
	// a row missing, or one too many, fails the group
	await fails(scenario([{ at: AT, group: "g", cmd: openCmd("a"), changes: rows.slice(1) }, { at: AT, group: "g", cmd: openCmd("b") }]), withProjector);
	await fails(scenario([{ at: AT, group: "g", cmd: openCmd("a"), changes: [...rows, rows[0]] }, { at: AT, group: "g", cmd: openCmd("b") }]), withProjector);
	// two groups with the same name apart from each other are two groups
	await fails(
		scenario([
			{ at: AT, group: "g", cmd: openCmd("a"), changes: rows },
			{ at: AT, group: "h", cmd: openCmd("b") },
			{ at: AT, group: "g", cmd: openCmd("c") },
		]),
		withProjector,
	);
	// a group where no step writes changes is not checked; changes without a projector are an error
	await runGolden(scenario([{ at: AT, group: "g", cmd: openCmd("a") }, { at: AT, group: "g", cmd: openCmd("b") }]), withProjector);
	await assert.rejects(runGolden(scenario([{ at: AT, cmd: openCmd("a"), changes: [] }]), core), /no projector/);
});

test("(2) events and effects: absent is not checked, [] means none", async () => {
	await runGolden(scenario([{ at: AT, cmd: openCmd("a") }]), core); // makes 3 events and an effect: not checked
	await fails(scenario([{ at: AT, cmd: openCmd("a"), events: [] }]));
	await fails(scenario([{ at: AT, cmd: openCmd("a"), effects: [] }]));
	const refused = { at: AT, cmd: { type: "ask.answer", cmdId: "x", by: { kind: "person" } as const, payload: { id: "nope" } }, reply: { ok: false } };
	await runGolden(scenario([{ ...refused, events: [], effects: [] }]), core);
});

test("(3) a group's changes are the union of its steps' changes: in-between states count", async () => {
	// open, then answer, in one group: the ask comes and goes; the net change would be nothing
	const answer = { type: "ask.answer", cmdId: "ans", by: { kind: "person" } as const, payload: { id: "ask-1", choice: "kill" } };
	const union = [
		{ on: "ask", ask: "ask-1", from: null, to: "open" },
		{ on: "open", from: 0, to: 1 },
		{ on: "ask", ask: "ask-1", from: "open", to: null },
		{ on: "open", from: 1, to: 0 },
	];
	await runGolden(scenario([{ at: AT, group: "g", cmd: openCmd("a"), changes: union }, { at: AT, group: "g", cmd: answer }]), withProjector);
	await fails(scenario([{ at: AT, group: "g", cmd: openCmd("a"), changes: [] }, { at: AT, group: "g", cmd: answer }]), withProjector);
});

test("(4) the host's report on an effect: by kind or by id, sent as effect.report by the host", async () => {
	// land refused: the host reports it; the core records it as a finding
	const given = {
		state: { pending: { "eff-9": { effectId: "eff-9", kind: "git.land", plan: "plan-a" }, "eff-8": { effectId: "eff-8", kind: "proof.run", subject: {}, command: "npm test" } } },
	};
	const refused = { result: "refused", files: ["README.md"], checkoutUnchanged: true };
	await runGolden(
		scenario(
			[
				{
					at: AT,
					report: { effect: "git.land", outcome: "failed", data: refused, reason: "land_refused" },
					reply: { ok: true, data: { effectId: "eff-9", outcome: "failed" } },
					events: [{ seq: 1, type: "finding", severity: "error", what: "effect_failed", effectId: "eff-9", note: "land_refused" }],
					effects: [],
				},
				{ at: AT, report: { effectId: "eff-8", outcome: "ok", by: "hub:verify" }, reply: { ok: true }, events: [] },
			],
			{ given, final: { state: { pending: {} } } },
		),
		core,
	);
	// the report goes out as the host would send it
	let seen: unknown;
	const spy: GoldenCore = { ...core, step: (s, c, e) => ((seen = c), step(s, c, e)) };
	await runGolden(scenario([{ at: AT, report: { effectId: "eff-8", outcome: "ok", by: "hub:verify", data: { exit: 0 } } }], { given }), spy);
	assert.deepEqual(seen, { type: "effect.report", at: AT, by: { kind: "host", name: "hub:verify" }, cmdId: "report-1", payload: { effectId: "eff-8", outcome: "ok", data: { exit: 0 } } });
	// by kind needs exactly one pending effect of that kind
	await fails(scenario([{ at: AT, report: { effect: "pr.open", outcome: "ok" } }], { given }));
});

test("names in `actors` stand for Actors in cmd.by", async () => {
	let seen: unknown;
	const spy: GoldenCore = { ...core, step: (s, c, e) => ((seen = c.by), step(s, c, e)) };
	const actors = { Nadia: { kind: "agent", role: "manager", name: "Nadia", office: "main" } as const };
	await runGolden(scenario([{ at: AT, cmd: { type: "ask.answer", cmdId: "x", by: "Nadia", payload: { id: "ask-1" } }, reply: { ok: false, code: "not_allowed" } }], { actors }), spy);
	assert.deepEqual(seen, actors.Nadia);
});

test("the form of a scenario is checked before it runs, every problem listed", () => {
	assert.deepEqual(validateScenario(scenario([{ at: AT, cmd: openCmd("a") }])), []);
	const bad = validateScenario({
		format: 1,
		name: "",
		steps: [
			{ at: "today", cmd: openCmd("a"), report: { effect: "x", outcome: "ok" } },
			{ at: AT, cmd: { ...openCmd("b"), by: "nobody" } },
			{ at: AT, report: { outcome: "ok" }, events: {}, extra: 1 },
		],
	});
	for (const p of ["format 1", "name", "steps[0].at", "steps[0]: exactly one of cmd and report", "steps[1].cmd.by", "steps[2].report: exactly one of effectId and effect", "steps[2].events", "steps[2].extra"]) {
		assert.ok(bad.some((x) => x.startsWith(p)), `${p} in ${JSON.stringify(bad)}`);
	}
});

// Every scenario in golden/ through the runner, then proof that the runner notices a changed
// expectation: each expected event, effect and reply is altered in turn and the run must fail.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { initialState, MemoryStore, step } from "../src/index.ts";
import { type GoldenCore, type GoldenScenario, runGolden } from "../testkit/golden.ts";

const DIR = new URL("../golden/", import.meta.url);
const files = readdirSync(DIR).filter((f) => f.endsWith(".json")).sort();
const load = (f: string) => JSON.parse(readFileSync(new URL(f, DIR), "utf8")) as GoldenScenario;
const core: GoldenCore = { step, initialState, makeStore: () => new MemoryStore() };
const fails = async (s: GoldenScenario) => assert.rejects(runGolden(s, core), assert.AssertionError);

test("the three first scenarios are there", () => {
	assert.deepEqual(files, ["confirm-answered.json", "confirm-withdrawn.json", "guard-denied.json"]);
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

test("changes rows need a projector, and are compared in any order", async () => {
	const sc = load("guard-denied.json");
	sc.steps[0]!.changes = [{ on: "notice", key: "guard:eff-9" }];
	await assert.rejects(runGolden(sc, core), /no projector/);
	const project = (b: { notices: object }, a: { notices: object }) =>
		Object.keys(a.notices).filter((k) => !Object.hasOwn(b.notices, k)).map((key) => ({ on: "notice", key }));
	await runGolden(sc, { ...core, project });
	sc.steps[0]!.changes = [{ on: "notice", key: "guard:eff-8" }];
	await assert.rejects(runGolden(sc, { ...core, project }), assert.AssertionError);
});

// atrium's 10 golden fixtures (copied unchanged from atrium main c2627d0, test/fixtures/flow-golden/)
// read and converted into provenflow scenarios with no form errors. They do not run yet: plans
// and items come with S5. What they still need is listed below and in the README.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { COMMAND_TYPES, type FlowState, initialState, MemoryStore, step } from "../src/index.ts";
import { ATRIUM_ACTORS, ATRIUM_COMMANDS, fromAtrium, missingCommands, projectAtrium } from "../testkit/atrium.ts";
import { type GoldenReport, type GoldenScenario, type GoldenStep, runGolden, validateScenario } from "../testkit/golden.ts";

const DIR = new URL("./fixtures/atrium/", import.meta.url);
const files = readdirSync(DIR).filter((f) => f.endsWith(".json")).sort();
const raw = (f: string) => JSON.parse(readFileSync(new URL(f, DIR), "utf8")) as { scenario: string; sequence: Record<string, unknown>[] };

/**
 * The commands the core still lacks before atrium's scenarios can run (the README lists the same).
 * The host's reports they also need go through effect.report, which the core has.
 */
const STILL_MISSING = ["plan.submit", "plan.approve", "item.report", "item.retry", "item.revise", "plan.cancel", "plan.land", "pr.open", "pr.observed", "pr.merge"];

test("all ten of atrium's fixtures are here", () => {
	assert.deepEqual(files, [
		"a-happy.json",
		"b-verify-retry.json",
		"c-verify-fails.json",
		"d-conflict.json",
		"e-check-retry.json",
		"f-gate-retry.json",
		"g-revise.json",
		"h-cancel.json",
		"i-land-conflict.json",
		"j-pull-request.json",
	]);
});

for (const f of files) {
	test(`${f}: converts with no form errors, one group per do, every on row kept`, () => {
		const fx = raw(f);
		const sc = fromAtrium(fx);
		assert.deepEqual(validateScenario(sc), []);
		const dos = fx.sequence.filter((r) => "do" in r);
		const ons = fx.sequence.filter((r) => "on" in r);
		assert.equal(sc.steps.length, dos.length);
		assert.deepEqual(new Set(sc.steps.map((s) => s.group)).size, dos.length);
		assert.deepEqual(sc.steps.flatMap((s) => s.changes ?? []), ons);
		assert.deepEqual(sc.steps.map((s) => s.cmd!.type), dos.map((d) => ATRIUM_COMMANDS[d.do as string]!.type));
		// atrium's clock: 10 s a do, from 2026-01-01T00:00:00Z
		assert.deepEqual(sc.steps.map((s) => s.at), dos.map((_, i) => new Date(Date.parse("2026-01-01T00:00:00.000Z") + i * 10_000).toISOString()));
		// every name in a by is in the table, and the person is only ever "user"
		for (const s of sc.steps) {
			const by = sc.actors![s.cmd!.by as string]!;
			assert.ok(by, `${s.cmd!.by}`);
			if (by.kind === "person") assert.equal(s.cmd!.by, "user");
		}
	});
}

test("the actor table: the user is the person, Nadia is the manager, Mika and Jun are workers, the hub's parts are hosts", () => {
	assert.deepEqual(ATRIUM_ACTORS.user, { kind: "person" });
	assert.deepEqual(ATRIUM_ACTORS.Nadia, { kind: "agent", role: "manager", name: "Nadia", office: "main" });
	assert.equal(ATRIUM_ACTORS.Mika!.kind === "agent" && ATRIUM_ACTORS.Mika!.role, "worker");
	assert.equal(ATRIUM_ACTORS.Jun!.kind === "agent" && ATRIUM_ACTORS.Jun!.role, "worker");
	for (const h of ["hub", "hub:verify", "hub:gate", "hub:pr", "hub:restore", "hub:auto-approve", "routine"]) assert.deepEqual(ATRIUM_ACTORS[h], { kind: "host", name: h });
});

test("a fixture in the wrong form is refused, with every problem listed", () => {
	assert.throws(() => fromAtrium({ sequence: [] }), /scenario, sequence/);
	assert.throws(
		() =>
			fromAtrium({
				scenario: "bad",
				sequence: [
					{ on: "plan", from: null, to: "proposed" },
					{ do: "deploy", by: "user" },
					{ do: "land", by: "Yuna" },
					{ do: "report_done", by: "Mika", item: "w1", colour: "red" },
					{ on: "weather", to: "rain" },
					{ on: "plan", from: "a", to: "b", why: "?" },
					{ do: "land", on: "plan" },
				],
			}),
		(e: Error) =>
			[
				"sequence[0]: a change before the first do",
				'sequence[1]: unknown do "deploy"',
				'sequence[2]: unknown by "Yuna"',
				"sequence[3]: report_done has no field colour",
				'sequence[4]: unknown on "weather"',
				"sequence[5]: plan has no field why",
				"sequence[6]: exactly one of do and on",
			].every((p) => e.message.includes(p)),
	);
});

test("what the core still lacks to run them: these command types", () => {
	assert.deepEqual(missingCommands(COMMAND_TYPES), STILL_MISSING);
	const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
	for (const t of STILL_MISSING) assert.ok(readme.includes(`\`${t}\``), `README lists ${t}`);
});

// ---- the land group, with atrium's projector ---------------------------------------------------------
// plan.land (the user's `do`) comes with S5; what the core keeps already is the host's report on the
// git.land it asks for. So the group runs from a done plan with that effect pending: the host reports,
// and projectAtrium must give exactly the group's rows from atrium's fixture.

const withAtrium = { step, initialState, makeStore: () => new MemoryStore(), project: projectAtrium };
const landGroup = (f: string): GoldenStep => {
	const s = fromAtrium(raw(f)).steps.find((x) => x.group?.endsWith(":land"));
	assert.ok(s, `${f} has a land group`);
	return s;
};
const landScenario = (f: string, report: GoldenReport, changes = landGroup(f).changes): GoldenScenario => {
	const g = landGroup(f);
	return {
		format: 2,
		name: `${f}, land group`,
		given: { state: { plans: { plan: { id: "plan", status: "done" } }, pending: { "eff-1": { effectId: "eff-1", kind: "git.land", plan: "plan" } } } },
		steps: [{ at: g.at, group: g.group, report, ...(changes ? { changes } : {}) }],
		final: { state: { plans: { plan: { id: "plan", status: "done" } } } },
	};
};
const refused = { effect: "git.land", outcome: "failed", reason: "land_refused", data: { result: "refused", files: ["README.md"], checkoutUnchanged: true } };

test("i: the land group's row comes from the host's report: result refused, its files, the checkout unchanged; the plan stays done", async () => {
	assert.deepEqual(landGroup("i-land-conflict.json").changes, [{ on: "land", result: "refused", files: ["README.md"], checkoutUnchanged: true }]);
	await runGolden(landScenario("i-land-conflict.json", refused), withAtrium);
	// what the host said is what the row shows: other files, or a moved checkout, do not pass
	for (const data of [{ ...refused.data, files: ["A.md"] }, { ...refused.data, checkoutUnchanged: false }]) {
		await assert.rejects(runGolden(landScenario("i-land-conflict.json", { ...refused, data }), withAtrium), assert.AssertionError);
	}
	// and a land that went in is no refusal
	await assert.rejects(runGolden(landScenario("i-land-conflict.json", { effect: "git.land", outcome: "ok" }), withAtrium), assert.AssertionError);
});

test("a: a land that goes in is the row landed false -> true, and nothing else; the plan stays done", async () => {
	assert.deepEqual(landGroup("a-happy.json").changes, [{ on: "landed", from: false, to: true }]);
	await runGolden(landScenario("a-happy.json", { effect: "git.land", outcome: "ok", data: { commits: { "/work/demo": "1a2b3c4" } } }), withAtrium);
	await assert.rejects(runGolden(landScenario("a-happy.json", refused), withAtrium), assert.AssertionError);
});

test("projectAtrium: a new plan starts from null, as atrium's recorder writes it", () => {
	const before = initialState();
	const after: FlowState = { ...before, plans: { plan: { id: "plan", status: "proposed" } } };
	assert.deepEqual(projectAtrium(before, after), [
		{ on: "plan", from: null, to: "proposed" },
		{ on: "landed", from: null, to: false },
	]);
	assert.deepEqual(projectAtrium(after, after), []);
});

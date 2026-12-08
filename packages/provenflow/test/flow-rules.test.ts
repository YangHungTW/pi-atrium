// The requirement flow moved from pi-atrium (src/flow/): its rules one by one. pi-atrium's own tests
// (test/run.sh, and the byte-for-byte baseline) check that the host behaves as before the move.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
	attention,
	awaitingChanged,
	awaitingPrs,
	blockedBy,
	completeStage,
	currentStage,
	defaultFlow,
	engineStages,
	eventLine,
	eventLines,
	lastSeqIn,
	MAX_LINE,
	overdueExperiment,
	parseFlow,
	pointTo,
	readEventLines,
	type Requirement,
	reqEvents,
	type Stage,
	stageIndex,
	toEngineRequirement,
	utf8Length,
} from "../src/flow/index.ts";
import { flow } from "../src/index.ts";

const AT = "2026-12-08T09:00:00.000Z";
const req = (fields: Partial<Requirement> = {}): Requirement => ({
	id: "add-cart",
	project: "shop",
	projectPath: "/p/shop",
	title: "購物車",
	status: "implementing",
	branch: "req/add-cart",
	created: AT,
	updated: AT,
	prs: {},
	verified: {},
	history: [{ ts: AT, status: "planning", note: "開始", by: "owner" }],
	...fields,
});
const pr = (n: number) => ({ url: `https://github.com/acme/shop/pull/${n}`, base: "staging", opened: AT, lines: 1, files: 1 });
const DEFAULT = defaultFlow([{ name: "staging", base: "staging" }, { name: "prod", base: "main" }]);

test("the package entry exports the flow as `flow`", () => {
	assert.equal(flow.parseFlow, parseFlow);
	assert.deepEqual([...flow.STAGE_TYPES], ["approve", "implement", "gate", "hook", "pr", "verify", "wait"]);
});

test("defaultFlow: a PR per environment, verify between, wait for the last merge", () => {
	assert.deepEqual(DEFAULT.map((s) => `${s.id}:${s.type}`), ["staging-pr:pr", "staging-verify:verify", "prod-pr:pr", "prod-merged:wait"]);
});

test("parseFlow: ids, defaults and errors", () => {
	const ok = parseFlow([{ type: "approve", label: "計畫" }, { type: "implement" }, { type: "hook", run: "x" }, { type: "pr", base: "main", maxLines: 50 }, { type: "wait", for: "merged", pr: "main" }]);
	assert.ok("stages" in ok);
	assert.deepEqual(ok.stages.map((s) => s.id), ["approve-1", "implement", "hook-3", "main-pr", "main-merged"]);
	for (const [raw, part] of [
		["default", "企業預設"],
		[[], "非空"],
		[[{ type: "nope" }], "不支援"],
		[[{ type: "pr" }], "base"],
		[[{ type: "verify", env: "x" }], "env"],
		[[{ type: "hook", run: "x", extra: 1 }], "不認得"],
		[[{ type: "gate" }, { type: "gate" }], "重複"],
	] as const) {
		const r = parseFlow(raw);
		assert.ok("error" in r && r.error.includes(part), JSON.stringify(r));
	}
});

test("currentStage, completeStage (the host gives the time), pointTo and blockedBy", () => {
	const parsed = parseFlow([{ type: "approve", label: "計畫" }, { type: "implement" }, { type: "pr", base: "main" }]);
	assert.ok("stages" in parsed);
	const stages: Stage[] = parsed.stages;
	const r = req();
	assert.equal(pointTo(r, stages)?.id, "approve-1");
	assert.deepEqual(r.stage, { id: "approve-1", name: "計畫", type: "approve", who: "person" });
	assert.deepEqual(r.flow, [{ id: "approve-1", kind: "approve", name: "計畫" }, { id: "implement", kind: "implement", name: "實作" }, { id: "main-pr", kind: "pr", name: "開 main PR" }]);
	assert.match(blockedBy(r, stages, stages[2]!) ?? "", /計畫/);
	assert.equal(completeStage(r, stages, stages[0]!, "dispatcher", AT, "ok")?.id, "implement");
	assert.deepEqual(r.stages, { "approve-1": { at: AT, by: "dispatcher", note: "ok" } });
	assert.equal(currentStage(r, stages)?.id, "implement");
	// before flows, an opened PR counts as its stage done
	r.stages = { ...r.stages, implement: { at: AT, by: "owner" } };
	r.prs.main = pr(1);
	assert.equal(currentStage(r, stages), undefined);
	assert.equal(blockedBy(r, stages, stages[2]!), undefined);
});

test("reqEvents: order and fields; awaiting.changed only when given", () => {
	const before = req();
	const after = req({ status: "in_pr", prs: { staging: pr(1) }, stage: { id: "staging-verify", name: "你驗證 staging", type: "verify", who: "person" } });
	assert.deepEqual(reqEvents(undefined, before), [{ type: "req.created", project: "shop", id: "add-cart", title: "購物車", kind: "requirement" }]);
	assert.deepEqual(
		reqEvents(before, after, { count: 1, limit: null }).map((e) => e.type),
		["req.status", "req.stage", "pr.opened", "awaiting.changed"],
	);
	assert.deepEqual(reqEvents(before, after, { count: 3, limit: 2 }).at(-1), { type: "awaiting.changed", count: 3, limit: 2 });
	assert.ok(awaitingChanged(before, after));
	assert.ok(!awaitingChanged(after, after));
});

test("awaitingPrs: one item per PR, why it waits and the requirement kind", () => {
	const reqs = [req({ prs: { staging: pr(1), prod: pr(2) }, verified: { staging: AT } }), req({ id: "gone", status: "killed", prs: { staging: pr(3) } })];
	assert.deepEqual(awaitingPrs(reqs), [{ project: "shop", id: "add-cart", kind: "verify", reqKind: "requirement", title: "購物車", env: "prod", url: pr(2).url }]);
});

test("attention and overdue experiments use the time the host gives", () => {
	const exp = req({ id: "exp", spec: { kind: "experiment", goal: "g", guardrails: [], done: [], checks: [], constraints: [], metric: "點擊率", killBy: "2026-12-01" } });
	assert.equal(overdueExperiment(exp, new Date("2026-11-01T00:00:00Z")), undefined);
	assert.ok((overdueExperiment(exp, new Date("2026-12-10T12:00:00Z")) ?? 0) >= 8);
	assert.deepEqual(attention([exp], new Date("2026-11-01T00:00:00Z")), []);
	assert.deepEqual(attention([exp, req({ id: "stuck", status: "blocked" })], new Date("2026-12-10T12:00:00Z")).map((a) => a.kind), ["overdue_experiment", "blocked"]);
});

test("engine view: stages from the snapshot, else the project (asked only then); index null in its two cases", () => {
	let asked = 0;
	const project = () => (asked++, DEFAULT.map((s) => ({ id: s.id, kind: s.type, name: s.id })));
	const own = req({ flow: [{ id: "a", kind: "approve", name: "A" }], stage: { id: "a", name: "A", type: "approve", who: "person" } });
	assert.deepEqual([engineStages(own, project).length, stageIndex(own, engineStages(own, project)), asked], [1, 0, 0]);
	const older = req({ stage: { id: "staging-verify", name: "x", type: "verify", who: "person" } });
	const v = toEngineRequirement(older, project);
	assert.deepEqual([v.index, v.total, asked], [1, 4, 1]);
	const moved = toEngineRequirement(req({ stage: { id: "implement-2", name: "x", type: "implement", who: "owner" } }), project);
	assert.deepEqual([moved.index, moved.total], [null, 4]);
	const task = toEngineRequirement(req({ type: "task" }), project);
	assert.deepEqual([task.stages, task.index, task.total, task.kind], [[], null, 0, "task"]);
	const done = req({ stages: Object.fromEntries(DEFAULT.map((s) => [s.id, { at: AT, by: "owner" }])) });
	assert.equal(stageIndex(done, engineStages(done, project)), 4);
});

test("event lines: consecutive seq, one ts, shortened under MAX_LINE bytes", () => {
	const lines = eventLines([{ type: "a" }, { type: "b", note: "x" }], 7, AT);
	assert.deepEqual(lines, [`{"seq":8,"ts":"${AT}","type":"a"}\n`, `{"seq":9,"ts":"${AT}","type":"b","note":"x"}\n`]);
	const long = eventLine({ seq: 1, ts: AT, type: "req.status", note: "很長的說明".repeat(2000), title: "標題".repeat(2000) });
	assert.ok(utf8Length(long) < MAX_LINE && long.endsWith("\n") && JSON.parse(long).note.endsWith("…"));
});

test("reading lines: the last whole seq, and each seq once above the cursor", () => {
	assert.equal(lastSeqIn(""), 0);
	assert.equal(lastSeqIn('{"seq":1}\n{"seq":2}\n{"seq":3'), 2); // the torn last line is not whole yet
	assert.equal(lastSeqIn('t":1}\n{"seq":5}\nnot json\n'), 5);
	const lines = [`{"seq":1,"ts":"${AT}","type":"a"}`, "broken", `{"seq":2,"ts":"${AT}","type":"b"}`, `{"seq":2,"ts":"${AT}","type":"b"}`, `{"seq":3,"type":"no ts"}`];
	const r = readEventLines(lines, 1);
	assert.deepEqual([r.events.map((e) => e.seq), r.after], [[2], 2]);
	assert.deepEqual(readEventLines(lines, 0, Date.parse(AT)).events, []);
});

// The requirement flow moved from pi-atrium (src/flow/): its rules one by one. pi-atrium's own tests
// (test/run.sh, and the byte-for-byte baseline) check that the host behaves as before the move.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
	attention,
	awaitingChanged,
	awaitingPrs,
	blockedBy,
	blockedOn,
	completeStage,
	currentStage,
	defaultFlow,
	engineStages,
	eventLine,
	eventLines,
	flowDrift,
	FLOW_MESSAGE_CODES,
	type FlowMessage,
	lastSeqIn,
	MAX_LINE,
	onHold,
	overdueExperiment,
	parseFlow,
	pointTo,
	readEventLines,
	realignFlow,
	type Requirement,
	reqEvents,
	type Say,
	type Stage,
	stageName,
	stageIndex,
	toEngineRequirement,
	utf8Length,
} from "../src/flow/index.ts";
import { flow } from "../src/index.ts";

const SRC = join(dirname(fileURLToPath(import.meta.url)), "..", "src");
const SRC_FILES = readdirSync(SRC, { recursive: true, encoding: "utf8" })
	.filter((f) => f.endsWith(".ts"))
	.map((f) => join(SRC, f));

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
// A host's wording, for the tests: a label as it is, every other message as its JSON.
const say: Say = (m) => (m.code === "stage.label" ? m.label : JSON.stringify(m));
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
	const cases: [unknown, FlowMessage][] = [
		["default", { code: "flow.preset", preset: "default" }],
		[[], { code: "flow.empty" }],
		[[7], { code: "flow.not_object", at: 1 }],
		[[{ type: "nope" }], { code: "flow.bad_type", at: 1, type: "nope", allowed: ["approve", "implement", "gate", "hook", "pr", "verify", "wait"] }],
		[[{ type: "hook", run: "x", extra: 1 }], { code: "flow.unknown_fields", at: 1, type: "hook", fields: ["extra"], allowed: ["label", "run", "timeoutSec"] }],
		[[{ type: "pr" }], { code: "flow.pr_base", at: 1 }],
		[[{ type: "pr", base: "main" }, { type: "pr", base: "main" }], { code: "flow.env_repeated", at: 2, name: "main" }],
		[[{ type: "pr", base: "main", maxFiles: 0 }], { code: "flow.not_positive", at: 1, field: "maxFiles" }],
		[[{ type: "verify", env: "x" }], { code: "flow.verify_env", at: 1 }],
		[[{ type: "pr", base: "main" }, { type: "wait", for: "deployed", pr: "main" }], { code: "flow.wait_for", at: 2 }],
		[[{ type: "wait", for: "merged", pr: "main" }], { code: "flow.wait_pr", at: 1 }],
		[[{ type: "hook" }], { code: "flow.hook_run", at: 1 }],
		[[{ type: "hook", run: "x", timeoutSec: 1.5 }], { code: "flow.not_positive", at: 1, field: "timeoutSec" }],
		[[{ type: "gate", id: "Bad" }], { code: "flow.bad_id", at: 1, id: "Bad" }],
		[[{ type: "gate" }, { type: "gate" }], { code: "flow.id_repeated", at: 2, id: "gate" }],
	];
	for (const [raw, error] of cases) assert.deepEqual(parseFlow(raw), { error }, JSON.stringify(raw));
});

test("the core holds no text for people: every message is a code with its values", () => {
	const parsed = parseFlow([{ type: "approve" }, { type: "implement" }, { type: "gate" }, { type: "hook", run: "x" }, { type: "pr", base: "main" }, { type: "verify", env: "main" }, { type: "wait", for: "merged", pr: "main" }, { type: "gate", id: "g2", label: "再檢查" }]);
	assert.ok("stages" in parsed);
	assert.deepEqual(parsed.stages.map(stageName), [
		{ code: "stage.type", type: "approve" },
		{ code: "stage.type", type: "implement" },
		{ code: "stage.type", type: "gate" },
		{ code: "stage.hook", run: "x" },
		{ code: "stage.pr", name: "main" },
		{ code: "stage.verify", env: "main" },
		{ code: "stage.wait", pr: "main" },
		{ code: "stage.label", label: "再檢查" },
	]);
	assert.equal(new Set(FLOW_MESSAGE_CODES).size, FLOW_MESSAGE_CODES.length);
	assert.ok(FLOW_MESSAGE_CODES.includes("status") && FLOW_MESSAGE_CODES.includes("attention.overdue"));
	// no CJK character outside comments anywhere in src/ (comments may hold examples in any language)
	const cjk = /[\u3000-\u303f\u3400-\u4dbf\u4e00-\u9fff\uff00-\uffef]/;
	for (const file of SRC_FILES) {
		const code = readFileSync(file, "utf8")
			.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, " "))
			.split("\n")
			.map((line) => line.replace(/(^|[^:"'`])\/\/.*$/, "$1"));
		code.forEach((line, i) => assert.ok(!cjk.test(line), `${file}:${i + 1}: ${line.trim()}`));
	}
});

test("currentStage, completeStage (the host gives the time), pointTo and blockedBy", () => {
	const parsed = parseFlow([{ type: "approve", label: "計畫" }, { type: "implement" }, { type: "pr", base: "main" }]);
	assert.ok("stages" in parsed);
	const stages: Stage[] = parsed.stages;
	const r = req();
	assert.equal(pointTo(r, stages, say)?.id, "approve-1");
	assert.deepEqual(r.stage, { id: "approve-1", name: "計畫", type: "approve", who: "person" });
	assert.deepEqual(r.flow, [
		{ id: "approve-1", kind: "approve", name: "計畫" },
		{ id: "implement", kind: "implement", name: '{"code":"stage.type","type":"implement"}' },
		{ id: "main-pr", kind: "pr", name: '{"code":"stage.pr","name":"main"}' },
	]);
	assert.deepEqual(blockedBy(r, stages, stages[2]!), { code: "blocked.approve", stage: { code: "stage.label", label: "計畫" } });
	assert.equal(completeStage(r, stages, stages[0]!, "dispatcher", AT, say, "ok")?.id, "implement");
	assert.deepEqual(r.stage, { id: "implement", name: '{"code":"stage.type","type":"implement"}', type: "implement", who: "owner" });
	assert.deepEqual(blockedBy(r, stages, stages[2]!), { code: "blocked.stage", stage: { code: "stage.type", type: "implement" }, id: "implement" });
	assert.deepEqual(r.stages, { "approve-1": { at: AT, by: "dispatcher", note: "ok" } });
	assert.equal(currentStage(r, stages)?.id, "implement");
	// before flows, an opened PR counts as its stage done
	r.stages = { ...r.stages, implement: { at: AT, by: "owner" } };
	r.prs.main = pr(1);
	assert.equal(currentStage(r, stages), undefined);
	assert.equal(blockedBy(r, stages, stages[2]!), undefined);
});

test("flowDrift and realignFlow: a requirement follows its project's flow after the flow changed", () => {
	const PROD = defaultFlow([{ name: "prod", base: "main" }]);
	const ids = (r: Requirement) => r.flow?.map((s) => s.id);
	const flowOf = (raw: unknown): Stage[] => {
		const p = parseFlow(raw);
		assert.ok("stages" in p);
		return p.stages;
	};
	const LONG = flowOf([{ type: "approve", id: "plan" }, { type: "implement" }, { type: "gate" }, { type: "pr", base: "staging" }, { type: "verify", env: "staging" }, { type: "pr", name: "prod", base: "main" }, { type: "wait", for: "merged", pr: "prod" }]);
	const SHORT = flowOf([{ type: "approve", id: "plan" }, { type: "implement" }, { type: "pr", name: "prod", base: "main" }, { type: "wait", for: "merged", pr: "prod" }]);

	// never pointed, or on the same flow: no drift, and realigning is a no-op that touches nothing
	assert.equal(flowDrift(req(), PROD), undefined);
	const same = req();
	pointTo(same, DEFAULT, say);
	const before = JSON.stringify(same);
	assert.equal(flowDrift(same, DEFAULT), undefined);
	assert.deepEqual(realignFlow(same, DEFAULT, say), { changed: false, kept: [], dropped: [], next: DEFAULT[0] });
	assert.equal(JSON.stringify(same), before);

	// the incident: created on the default flow, then the project turned out to have prod only; nothing done yet
	const r = req({ status: "planning" });
	pointTo(r, DEFAULT, say);
	assert.deepEqual(flowDrift(r, PROD), {
		was: [{ id: "staging-pr", kind: "pr" }, { id: "staging-verify", kind: "verify" }, { id: "prod-pr", kind: "pr" }, { id: "prod-merged", kind: "wait" }],
		now: [{ id: "prod-pr", kind: "pr" }, { id: "prod-merged", kind: "wait" }],
	});
	const moved = realignFlow(r, PROD, say);
	assert.ok(!("refused" in moved) && moved.changed && moved.next?.id === "prod-pr");
	assert.equal(r.stage?.id, "prod-pr");
	assert.deepEqual(ids(r), ["prod-pr", "prod-merged"]);
	assert.equal(flowDrift(r, PROD), undefined);
	assert.equal(r.history.length, 1); // the host records the move; the core leaves the rest alone

	// after the plan was approved: the stage stays done with its record, and what the host keeps
	// beside it (pi-atrium's plan approval) is not touched
	const planned = { ...req(), plan: { at: AT, via: "confirm" } };
	pointTo(planned, LONG, say);
	completeStage(planned, LONG, LONG[0]!, "dispatcher", AT, say, "approved");
	assert.deepEqual(realignFlow(planned, SHORT, say), { changed: true, kept: ["plan"], dropped: [], next: SHORT[1] });
	assert.deepEqual(planned.stages, { plan: { at: AT, by: "dispatcher", note: "approved" } });
	assert.deepEqual(planned.plan, { at: AT, via: "confirm" });

	// after implement is done: kept; a done stage the new flow has not (gate) no longer counts
	const built = req();
	pointTo(built, LONG, say);
	for (const s of LONG.slice(0, 3)) completeStage(built, LONG, s, "owner", AT, say);
	assert.deepEqual(realignFlow(built, SHORT, say), { changed: true, kept: ["plan", "implement"], dropped: ["gate"], next: SHORT[2] });
	assert.deepEqual(Object.keys(built.stages ?? {}), ["plan", "implement"]);

	// an open staging PR, and a recorded verification, for an environment the new flow has no PR for: refused
	const inPr = req({ prs: { staging: pr(1) } });
	pointTo(inPr, DEFAULT, say);
	const untouched = JSON.stringify(inPr);
	assert.deepEqual(realignFlow(inPr, PROD, say), { refused: [{ code: "realign.open_pr", env: "staging", url: pr(1).url }] });
	assert.equal(JSON.stringify(inPr), untouched);
	inPr.verified.staging = AT;
	assert.deepEqual(realignFlow(inPr, PROD, say, ["staging"]), { refused: [{ code: "realign.verified", env: "staging" }] });
	// the host found that PR merged or closed, and nothing was verified there: it may be left behind
	delete inPr.verified.staging;
	const left = realignFlow(inPr, PROD, say, ["staging"]);
	assert.ok(!("refused" in left) && left.next?.id === "prod-pr");

	// a person's stage is never done by the move: the same id as another type, or done under a flow not recorded
	const swapped = req();
	const OWNER_FIRST = flowOf([{ type: "implement", id: "step" }, { type: "pr", base: "main" }]);
	const PERSON_FIRST = flowOf([{ type: "approve", id: "step" }, { type: "pr", base: "main" }]);
	pointTo(swapped, OWNER_FIRST, say);
	completeStage(swapped, OWNER_FIRST, OWNER_FIRST[0]!, "owner", AT, say);
	assert.deepEqual(realignFlow(swapped, PERSON_FIRST, say), { changed: true, kept: [], dropped: ["step"], next: PERSON_FIRST[0] });
	const old = req({ stage: { id: "gone", name: "x", type: "gate", who: "owner" }, stages: { step: { at: AT, by: "owner" } } });
	assert.deepEqual(flowDrift(old, PERSON_FIRST)?.was, [{ id: "gone", kind: "gate" }]);
	const kept = realignFlow(old, PERSON_FIRST, say);
	assert.ok(!("refused" in kept) && kept.dropped.join() === "step" && kept.next?.id === "step");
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

test("attention and overdue experiments use the host's day count, never its clock or time zone", () => {
	const exp = req({ id: "exp", spec: { kind: "experiment", goal: "g", guardrails: [], done: [], checks: [], constraints: [], metric: "點擊率", killBy: "2026-12-01" } });
	const asked: string[] = [];
	const left = (n: number) => (date: string) => (asked.push(date), n);
	assert.equal(overdueExperiment(exp, left(0)), undefined);
	assert.equal(overdueExperiment(exp, left(-9)), 9);
	assert.deepEqual(asked, ["2026-12-01", "2026-12-01"]);
	assert.equal(overdueExperiment(req(), left(-9)), undefined);
	assert.deepEqual(attention([exp], left(3), say), []);
	const verifying = req({ id: "v", prs: { staging: pr(1), prod: pr(2) } });
	assert.deepEqual(attention([exp, verifying, req({ id: "stuck", status: "blocked" })], left(-9), say), [
		{ kind: "verify", items: [{ project: "shop", id: "v", title: "購物車", detail: say({ code: "attention.verify", prs: [{ env: "staging", url: pr(1).url }, { env: "prod", url: pr(2).url }] }) }] },
		{ kind: "overdue_experiment", items: [{ project: "shop", id: "exp", title: "購物車", detail: '{"code":"attention.overdue","days":9,"metric":"點擊率"}' }] },
		{ kind: "blocked", items: [{ project: "shop", id: "stuck", title: "購物車", detail: "開始" }] },
	]);
});

test("blocked: the reason decides whether the person has anything to do", () => {
	const stuck = (blocked?: Requirement["blocked"], id = "stuck") => req({ id, status: "blocked", ...(blocked ? { blocked } : {}) });
	const board = [req({ id: "open-one" }), req({ id: "done-one", status: "done" }), req({ id: "killed-one", status: "killed" }), req({ id: "other", project: "blog" })];
	const find = (id: string) => board.find((x) => x.project === "shop" && x.id === id);
	assert.equal(blockedOn(req(), find), undefined);
	assert.deepEqual(blockedOn(stuck(), find), { reason: "decision", needsPerson: true });
	assert.deepEqual(blockedOn(stuck({ reason: "permission", terminal: "w-1" }), find), { reason: "permission", needsPerson: true, terminal: "w-1" });
	assert.deepEqual(blockedOn(stuck({ reason: "later-version", waitsOn: "open-one" }), find), { reason: "later-version", needsPerson: true });
	const dep = (waitsOn: string) => blockedOn(stuck({ reason: "dependency", waitsOn }), find);
	assert.deepEqual(dep("open-one"), { reason: "dependency", needsPerson: false, waitsOn: "open-one", waitsOnStatus: "implementing" });
	assert.deepEqual(dep("done-one"), { reason: "dependency", needsPerson: false, waitsOn: "done-one", waitsOnStatus: "done" });
	assert.deepEqual(dep("killed-one"), { reason: "dependency", needsPerson: true, waitsOn: "killed-one", waitsOnStatus: "killed" });
	assert.deepEqual(dep("other"), { reason: "dependency", needsPerson: true, waitsOn: "other" }); // another project's: not found
	assert.deepEqual(dep("stuck"), { reason: "dependency", needsPerson: true, waitsOn: "stuck" }); // itself
	assert.deepEqual(blockedOn(stuck({ reason: "dependency" }), find), { reason: "dependency", needsPerson: true });

	// attention keeps what needs the person; onHold takes the rest, with the other requirement's status
	const reqs = [...board, stuck(undefined, "plain"), stuck({ reason: "dependency", waitsOn: "open-one" }, "waits"), stuck({ reason: "dependency", waitsOn: "killed-one" }, "orphan")];
	const blocked = attention(reqs, () => 1, say).find((a) => a.kind === "blocked")!;
	assert.deepEqual(blocked.items.map((i) => i.id), ["plain", "orphan"]);
	assert.equal(blocked.items[0]!.detail, "開始"); // a plain decision: the note as it is
	assert.equal(JSON.parse(blocked.items[1]!.detail).code, "attention.blocked");
	assert.deepEqual(onHold(reqs, say).map((i) => [i.id, i.waitsOn, i.waitsOnStatus]), [["waits", "open-one", "implementing"]]);
	const view = toEngineRequirement(reqs.at(-2)!, () => undefined, say, find);
	assert.deepEqual([view.blocked, JSON.parse(view.statusLabel).code], [{ reason: "dependency", needsPerson: false, waitsOn: "open-one", waitsOnStatus: "implementing" }, "status.blocked"]);
	assert.ok(!("blocked" in toEngineRequirement(req(), () => undefined, say))); // only while blocked
	assert.equal(toEngineRequirement(stuck(), () => undefined, say).statusLabel, '{"code":"status","status":"blocked"}'); // no reason: the label as before

	// req.status carries the reason; a change of reason while blocked is an event, the told mark is not
	const waits = reqs.at(-2)!;
	assert.deepEqual(reqEvents(req({ id: "waits" }), waits), [{ type: "req.status", project: "shop", id: "waits", from: "implementing", to: "blocked", note: "開始", reason: "dependency", waitsOn: "open-one" }]);
	assert.deepEqual(reqEvents(req({ id: "plain" }), stuck(undefined, "plain")), [{ type: "req.status", project: "shop", id: "plain", from: "implementing", to: "blocked", note: "開始" }]);
	assert.deepEqual(reqEvents(waits, { ...waits, blocked: { ...waits.blocked!, told: "done" } }), []);
	assert.deepEqual(reqEvents(waits, { ...waits, blocked: { reason: "decision" } }).map((e) => [e.from, e.to, e.reason]), [["blocked", "blocked", "decision"]]);
});

test("engine view: stages from the snapshot, else the project (asked only then); index null in its two cases", () => {
	let asked = 0;
	const project = () => (asked++, DEFAULT.map((s) => ({ id: s.id, kind: s.type, name: s.id })));
	const own = req({ flow: [{ id: "a", kind: "approve", name: "A" }], stage: { id: "a", name: "A", type: "approve", who: "person" } });
	assert.deepEqual([engineStages(own, project).length, stageIndex(own, engineStages(own, project)), asked], [1, 0, 0]);
	const older = req({ stage: { id: "staging-verify", name: "x", type: "verify", who: "person" } });
	const v = toEngineRequirement(older, project, say);
	assert.deepEqual([v.index, v.total, asked, v.statusLabel], [1, 4, 1, '{"code":"status","status":"implementing"}']);
	const moved = toEngineRequirement(req({ stage: { id: "implement-2", name: "x", type: "implement", who: "owner" } }), project, say);
	assert.deepEqual([moved.index, moved.total], [null, 4]);
	const task = toEngineRequirement(req({ type: "task" }), project, say);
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

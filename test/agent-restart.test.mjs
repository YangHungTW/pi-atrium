// An agent herdr reports finished is restarted when it is dispatched to again (lib/restart.ts): the old terminal
// removed, a new one started with a handoff; a running one only messaged; one elsewhere is name_conflict; agent_send
// says it finished and restarts nothing. Runs alone (node --test test/agent-restart.test.mjs): its own HOME and data,
// no inherited PI_ATRIUM_* or HC_*, and a fake hc (a real herdr is never reached).
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, beforeEach, test } from "node:test";
import { execReady } from "./exec-ready.mjs";

const T = realpathSync(mkdtempSync(join(tmpdir(), "agent-restart-")));
const TERMS = `${T}/terms`; // the fake herdr: one <name>.json per terminal
const LOG = `${T}/hc.log`;
const ROOT = `${T}/projects`;
const SHOP = `${ROOT}/shop`;
const WEB = `${ROOT}/web`;
const TASKS = `${T}/tasks`;
const DATA = `${T}/data`;
for (const k of Object.keys(process.env)) if (k.startsWith("PI_ATRIUM_") || k.startsWith("HC_")) delete process.env[k];
mkdirSync(`${T}/bin`, { recursive: true });
Object.assign(process.env, {
	HOME: `${T}/home`,
	PI_ATRIUM_HOME: `${T}/home/.pi/atrium`,
	PI_ATRIUM_DATA: DATA,
	PI_ATRIUM_PROJECTS_ROOT: ROOT,
	PI_ATRIUM_TASKS_ROOT: TASKS,
	PI_ATRIUM_ROLE: "dispatcher",
	HC_TERMINAL_ID: "t1",
	PATH: [`${T}/bin`, ...process.env.PATH.split(":").filter((d) => d && !existsSync(`${d}/hc`))].join(":"),
});

// The fake hc, as the real one answers (checked read-only: hc get / hc ls --all): "state" live or finished, a finished
// one with reason and exit_code; "status" is the agent's turn (a live agent between turns is "done").
writeFileSync(
	`${T}/bin/hc`,
	`#!/usr/bin/env node
const fs = require("node:fs");
const [cmd, ...a] = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(LOG)}, JSON.stringify([cmd, ...a]) + "\\n");
const T = ${JSON.stringify(TERMS)};
const fail = (kind, message, code = 1) => { process.stderr.write(JSON.stringify({ error: { kind, message } }) + "\\n"); process.exit(code); };
if (fs.existsSync(${JSON.stringify(`${T}/down`)})) fail("unavailable", "herdr server is not running");
const file = (n) => T + "/" + n + ".json";
const term = (n) => (fs.existsSync(file(n)) ? JSON.parse(fs.readFileSync(file(n), "utf8")) : undefined);
if (cmd === "get") {
	const t = term(a[0]);
	if (!t) fail("not_found", 'no terminal "' + a[0] + '"', 3);
	console.log(JSON.stringify({ name: a[0], cwd: t.cwd, state: t.state, reason: t.reason ?? null, exit_code: t.exit_code ?? null, signal: null, status: t.state === "live" ? { app: "pi", state: "done" } : null }));
} else if (cmd === "send") {
	const t = term(a[0]);
	if (!t || t.state !== "live") fail("not_found", 'no live terminal "' + a[0] + '"', 3);
	t.sent = [...(t.sent ?? []), a[1]];
	fs.writeFileSync(file(a[0]), JSON.stringify(t));
} else if (cmd === "rm") {
	if (fs.existsSync(${JSON.stringify(`${T}/rmfail`)})) fail("io", "cannot remove");
	const t = term(a[0]);
	if (!t) fail("not_found", "no terminal", 3);
	if (t.state !== "finished") fail("invalid_params", "still running");
	fs.rmSync(file(a[0]));
} else if (cmd === "run") {
	if (fs.existsSync(${JSON.stringify(`${T}/runfail`)})) fail("spawn_failed", "pi-x: command not found");
	if (fs.existsSync(${JSON.stringify(`${T}/runhang`)})) fail("unavailable", "no answer", 127);
	const name = a[a.indexOf("--name") + 1];
	if (term(name)) fail("conflict", "name " + name + " is taken");
	fs.writeFileSync(file(name), JSON.stringify({ cwd: a[a.indexOf("--cwd") + 1], state: "live", message: a.at(-1) }));
} else if (cmd === "ls") {
	const ts = fs.readdirSync(T).map((f) => ({ name: f.slice(0, -5), ...JSON.parse(fs.readFileSync(T + "/" + f, "utf8")) })).filter((t) => t.state === "live");
	console.log(JSON.stringify({ terminals: ts.map((t, i) => ({ address: "t" + (20 + i), name: t.name, cwd: t.cwd, state: "live", status: "working" })) }));
}
`,
);
chmodSync(`${T}/bin/hc`, 0o755);
await execReady(`${T}/bin/hc`);

for (const repo of [SHOP, WEB]) {
	mkdirSync(repo, { recursive: true });
	execFileSync("sh", ["-c", "git init -q -b main && git config user.email t@t && git config user.name t && echo a > a.txt && git add . && git commit -qm init"], { cwd: repo });
}
const WID = "20261201-cart";
const WT = `${T}/wt-cart`;
execFileSync("git", ["-C", SHOP, "worktree", "add", "-q", "-b", `req/${WID}`, WT]);

const { default: dispatchTools } = await import("../extensions/dispatch.ts");
const { default: taskTools } = await import("../extensions/tasks.ts");
const { readReq, writeReq } = await import("../extensions/lib/board-store.ts");
const { taskRequirement } = await import("../extensions/lib/task-brief.ts");
const { dispatch } = await import("../extensions/lib/dispatch.ts");

const tools = {};
const pi = {
	registerTool: (t) => (tools[t.name] = t),
	exec: (cmd, args, { timeout } = {}) =>
		new Promise((done) => {
			const c = spawn(cmd, args, { timeout });
			let stdout = "";
			let stderr = "";
			c.stdout.on("data", (d) => (stdout += d));
			c.stderr.on("data", (d) => (stderr += d));
			c.on("error", (e) => done({ code: 127, stdout, stderr: String(e), killed: false }));
			c.on("close", (code) => done({ code: code ?? 1, stdout, stderr, killed: false }));
		}),
};
dispatchTools(pi);
taskTools(pi);
// board.ts's tool_result listener (owner-handover): a worker_start that went through makes its caller the owner
const on = {};
process.env.PI_ATRIUM_ROLE = "owner"; // its role, read when it loads
(await import("../extensions/board.ts")).default({ registerTool() {}, registerCommand() {}, on: (e, fn) => (on[e] = fn), exec: pi.exec, sendMessage() {} });
const call = (name, params, cwd = ROOT, ctx = { hasUI: false }) => tools[name].execute("call", params, undefined, undefined, { cwd, ...ctx });
const out = (r) => r.content.map((c) => c.text).join("\n");
/** task_start's answer: its text, or the message of the error it failed with (every failure of it is an error). */
const taskText = (...args) => call("task_start", ...args).then(out, (e) => e.message);

const term = (name) => (existsSync(`${TERMS}/${name}.json`) ? JSON.parse(readFileSync(`${TERMS}/${name}.json`, "utf8")) : undefined);
const setTerm = (name, t) => writeFileSync(`${TERMS}/${name}.json`, JSON.stringify(t));
const ended = (cwd, exit_code = 127) => ({ cwd, state: "finished", reason: "exited", exit_code });
const calls = () => (existsSync(LOG) ? readFileSync(LOG, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const did = (cmd) => calls().filter((c) => c[0] === cmd);
const ledger = () =>
	existsSync(`${DATA}/ledger`) ? readdirSync(`${DATA}/ledger`).flatMap((f) => readFileSync(`${DATA}/ledger/${f}`, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l))) : [];
const now = new Date().toISOString();
const req = (project, id, status, note, extra = {}) =>
	writeReq({ id, project, projectPath: `${ROOT}/${project}`, title: id, status, branch: `req/${id}`, owner: `owner-${project}`, created: now, updated: now, prs: {}, verified: {}, history: [{ ts: now, status, note, by: "owner" }], ...extra });

beforeEach(() => {
	rmSync(TERMS, { recursive: true, force: true });
	mkdirSync(TERMS, { recursive: true });
	rmSync(LOG, { force: true });
	rmSync(DATA, { recursive: true, force: true });
	for (const f of ["down", "rmfail", "runfail", "runhang"]) rmSync(`${T}/${f}`, { force: true });
	process.env.PI_ATRIUM_ROLE = "dispatcher";
});
after(() => rmSync(T, { recursive: true, force: true }));

test("owner_dispatch: a finished owner is removed and started again in the project, with the handoff summary", async () => {
	req("shop", WID, "implementing", "worker 做到結帳頁", { worktree: WT });
	req("shop", "20261101-old", "done", "已上線");
	setTerm("owner-shop", ended(SHOP));
	setTerm(`w-${WID}`, { cwd: WT, state: "live" });
	setTerm("w-20261101-old", ended(WT, 0));
	const r = out(await call("owner_dispatch", { project: "shop", request: "加上優惠券" }));
	assert.match(r, /之前已經結束（exited，exit 127）/);
	assert.match(r, /重新啟動/);
	assert.deepEqual(did("rm"), [["rm", "owner-shop"]]);
	assert.equal(did("run").length, 1);
	const now = term("owner-shop");
	assert.equal(now.state, "live");
	assert.equal(now.cwd, SHOP);
	const m = now.message;
	assert.ok(m.startsWith("【交接】"), m);
	for (const s of ["board", "REQ.md", "SUMMARY.md", "REVIEW.md", `${SHOP}/.pi-task/req/<id>/REQ.md`]) assert.ok(m.includes(s), `${s} in ${m}`);
	assert.match(m, new RegExp(`未完成的需求：\\n- ${WID}（[^）]+）最後 note：worker 做到結帳頁；worktree：${WT}\\n還在跑`));
	assert.ok(!m.includes("20261101-old"), "done requirements are not in the summary");
	assert.match(m, new RegExp(`還在跑的 worker / reviewer / 驗收員：\\n- w-${WID}（t\\d+，working）${WT}\\n它們的回報會送到舊負責人的終端；要它們回報給你，就用 worker_start / reviewer_start / verifier_start 帶 brief 重新派一次。\\n`));
	assert.ok(m.endsWith("加上優惠券"), m);
	const rec = ledger().filter((e) => e.type === "agent-restart");
	assert.equal(rec.length, 1);
	assert.deepEqual([rec[0].name, rec[0].by, rec[0].why, rec[0].ok, rec[0].prev.state, rec[0].prev.reason, rec[0].prev.exit_code], ["owner-shop", "dispatcher", "finished", true, "finished", "exited", 127]);
	assert.ok(ledger().some((e) => e.type === "dispatch" && e.to === "owner-shop" && e.action === "restarted" && e.ok));
});

test("owner_dispatch: with nothing open the summary says 沒有", async () => {
	setTerm("owner-web", ended(WEB, 1));
	await call("owner_dispatch", { project: "web", request: "x" });
	const m = term("owner-web").message;
	assert.match(m, /未完成的需求：\n沒有\n/);
	assert.match(m, /還在跑的 worker \/ reviewer \/ 驗收員：\n沒有\n/);
	assert.ok(!m.includes("重新派一次"), "nothing running: no resend hint");
});

test("owner_dispatch: a running owner (between turns, status done) is only sent the request", async () => {
	setTerm("owner-shop", { cwd: SHOP, state: "live" });
	const r = out(await call("owner_dispatch", { project: "shop", request: "再加到期日" }));
	assert.match(r, /已經在跑/);
	assert.deepEqual(term("owner-shop").sent, ["再加到期日"]);
	assert.equal(did("rm").length + did("run").length, 0);
	assert.equal(ledger().filter((e) => e.type === "agent-restart").length, 0);
});

test("owner_dispatch: a ticket and a branch name the person gave go to the owner as given, for req_update", async () => {
	setTerm("owner-shop", { cwd: SHOP, state: "live" });
	await call("owner_dispatch", { project: "shop", request: "修登入逾時", ticket: " PROJ-9 ", branch: "hotfix/Login_Timeout" });
	assert.deepEqual(term("owner-shop").sent, [
		"修登入逾時\n\n建立需求時（req_update 的 ticket、branch）：\nticket：PROJ-9（分支名稱用 feat/PROJ-9-<id>）\n分支名稱：hotfix/Login_Timeout（使用者指定，照用，不要改）",
	]);
});

test("owner_dispatch: a finished owner in another folder is name_conflict, left alone", async () => {
	setTerm("owner-shop", ended(`${T}/elsewhere`));
	await assert.rejects(call("owner_dispatch", { project: "shop", request: "x" }), (e) => e.message.includes("name_conflict") && e.message.includes(`${T}/elsewhere`));
	assert.equal(did("rm").length + did("run").length + did("send").length, 0);
	assert.equal(term("owner-shop").state, "finished");
});

test("owner_dispatch: herdr not running is still not_in_herdr", async () => {
	writeFileSync(`${T}/down`, "");
	await assert.rejects(call("owner_dispatch", { project: "shop", request: "x" }), /not_in_herdr/);
});

test("restart failing: start_failed saying which step, tried once", async () => {
	setTerm("owner-shop", ended(SHOP));
	writeFileSync(`${T}/rmfail`, "");
	await assert.rejects(call("owner_dispatch", { project: "shop", request: "x" }), (e) => e.message.includes("start_failed") && e.message.includes("hc rm"));
	assert.equal(did("rm").length, 1);
	assert.equal(did("run").length, 0);
	rmSync(`${T}/rmfail`);
	writeFileSync(`${T}/runfail`, "");
	await assert.rejects(call("owner_dispatch", { project: "shop", request: "x" }), (e) => e.message.includes("start_failed") && e.message.includes("hc run") && e.message.includes("command not found"));
	assert.equal(did("run").length, 1);
	const failed = ledger().filter((e) => e.type === "agent-restart");
	assert.deepEqual(failed.map((e) => [e.ok, e.step]), [[false, "rm"], [false, "run"]]);
});

test("worker_start: a finished worker is started again in its worktree, told to read the contract and .pi-task files", async () => {
	process.env.PI_ATRIUM_ROLE = "owner";
	req("shop", WID, "implementing", "x", { worktree: WT });
	setTerm(`w-${WID}`, ended(WT));
	const r = out(await call("worker_start", { id: WID }, SHOP));
	assert.match(r, /重新啟動/);
	const m = term(`w-${WID}`).message;
	assert.ok(m.startsWith("【交接】"), m);
	for (const s of [`${SHOP}/.pi-task/req/${WID}/REQ.md`, `${WT}/.pi-task/SUMMARY.md`, "REVIEW.md", "VERIFY.md"]) assert.ok(m.includes(s), `${s} in ${m}`);
	assert.match(m, /合約在 .*REQ\.md。做法你決定/);
	assert.equal(ledger().filter((e) => e.type === "agent-restart" && e.name === `w-${WID}` && e.ok).length, 1);
	await on.tool_result({ toolName: "worker_start", input: { id: WID }, isError: false }, { cwd: SHOP, hasUI: false });
	assert.equal(readReq("shop", WID).owner, "t1", "the restarting owner claims the requirement, as after any start");
	// running: only the brief sent
	const again = out(await call("worker_start", { id: WID, brief: "修 VERIFY 的第 2 條" }, SHOP));
	assert.match(again, /已經在/);
	assert.deepEqual(term(`w-${WID}`).sent, ["修 VERIFY 的第 2 條"]);
	assert.equal(did("run").length, 1);
});

test("task_start: an open task whose assistant finished is started again with the same id; running, it is left", async () => {
	const ID = "20261205-nas-report";
	const first = await taskText({ title: "NAS 報告", brief: "查硬碟", id: ID });
	assert.match(first, /已開始任務/);
	assert.equal(term(`a-${ID}`).state, "live");
	const left = await taskText({ title: "NAS 報告", brief: "again", id: ID });
	assert.match(left, /已經存在/);
	assert.equal(did("run").length, 1);
	setTerm(`a-${ID}`, ended(`${TASKS}/${ID}`));
	const r = await taskText({ title: "NAS 報告", brief: "繼續寫報告", id: ID });
	assert.match(r, /重新啟動/);
	const m = term(`a-${ID}`).message;
	assert.ok(m.startsWith("【交接】"), m);
	for (const s of [`${TASKS}/${ID}`, "TASK.md", "成果", "繼續寫報告"]) assert.ok(m.includes(s), `${s} in ${m}`);
	assert.equal(ledger().filter((e) => e.type === "agent-restart" && e.name === `a-${ID}` && e.ok).length, 1);
});

test("engine dispatch (lib/dispatch.ts): a finished assistant with the name is restarted with the handoff", async () => {
	const ID = "20261206-engine-task";
	setTerm(`a-${ID}`, ended(`${TASKS}/${ID}`));
	const res = await dispatch({ task: true, key: "k-restart-0001", id: ID, title: "engine", text: "整理資料" }, "fp");
	assert.equal(res.ownerError, undefined, JSON.stringify(res));
	assert.equal(res.owner, `a-${ID}`);
	assert.deepEqual(calls().map((c) => c[0]), ["send", "run", "get", "rm", "run"]);
	const m = term(`a-${ID}`).message;
	assert.ok(m.startsWith("【交接】") && m.includes("TASK.md"), m);
});

test("engine dispatch: a restart that cannot start is an ownerError, tried once", async () => {
	setTerm("owner-shop", ended(SHOP));
	writeFileSync(`${T}/rmfail`, "");
	const res = await dispatch({ project: "shop", task: false, key: "k-restart-0002", text: "x" }, "fp");
	assert.equal(res.owner, null);
	assert.match(res.ownerError.message, /hc rm/);
	assert.equal(did("rm").length, 1);
});

test("a live terminal of the name in another folder: owner_dispatch and worker_start are name_conflict, nothing sent", async () => {
	process.env.PI_ATRIUM_ROLE = "owner";
	req("shop", WID, "implementing", "x", { worktree: WT });
	setTerm("owner-shop", { cwd: `${T}/elsewhere`, state: "live" });
	setTerm(`w-${WID}`, { cwd: `${T}/elsewhere`, state: "live" });
	await assert.rejects(call("owner_dispatch", { project: "shop", request: "x" }), (e) => e.message.includes("name_conflict") && e.message.includes(`${T}/elsewhere`));
	await assert.rejects(call("worker_start", { id: WID }, SHOP), (e) => e.message.includes("name_conflict") && e.message.includes(`${T}/elsewhere`));
	assert.equal(did("send").length + did("rm").length + did("run").length, 0);
	assert.equal(term("owner-shop").sent, undefined);
	assert.equal(term(`w-${WID}`).sent, undefined);
});

test("agent_send: to a finished agent it says so and how to restart; sends and restarts nothing", async () => {
	setTerm("owner-shop", ended(SHOP));
	await assert.rejects(
		call("agent_send", { name: "owner-shop", text: "hi" }),
		(e) => ["已經結束", "exited", "owner_dispatch", "task_start", "worker_start"].every((s) => e.message.includes(s)),
	);
	assert.equal(did("send").length + did("rm").length + did("run").length, 0);
	setTerm("owner-shop", { cwd: SHOP, state: "live" });
	await call("agent_send", { name: "owner-shop", text: "hi" });
	assert.deepEqual(term("owner-shop").sent, ["hi"]);
});

test("a finished terminal of the name in another folder is never removed: engine dispatch is name_conflict, a new task fails to start", async () => {
	setTerm("owner-shop", ended(`${T}/elsewhere`));
	const res = await dispatch({ project: "shop", task: false, key: "k-restart-0003", text: "x" }, "fp");
	assert.equal(res.owner, null);
	assert.equal(res.ownerError.kind, "name_conflict");
	assert.equal(res.ownerError.retryable, true, "as every kind but invalid_params, usage, bad_request (docs/engine-protocol.md)");
	assert.match(res.ownerError.message, /elsewhere/);
	const ID = "20261207-new-task";
	setTerm(`a-${ID}`, ended(`${T}/elsewhere`));
	const r = await taskText({ title: "新任務", brief: "b", id: ID });
	assert.match(r, /啟動助理失敗/);
	assert.equal(did("rm").length, 0);
	assert.equal(did("run").length, 2, "one run each, no second");
	assert.equal(term("owner-shop").state, "finished");
	assert.equal(term(`a-${ID}`).cwd, `${T}/elsewhere`);
	assert.equal(ledger().filter((e) => e.type === "agent-restart").length, 0);
});

test("a new task is never restarted, even when a finished terminal in its folder holds the name", async () => {
	const ID = "20261207-new-task-2";
	setTerm(`a-${ID}`, ended(`${TASKS}/${ID}`));
	const r = await taskText({ title: "新任務", brief: "b", id: ID });
	assert.match(r, /啟動助理失敗/);
	assert.equal(did("rm").length, 0);
	assert.equal(term(`a-${ID}`).state, "finished");
});

test("spawn_pending (its first start timed out, it may still be starting) is not ended: not removed, not restarted", async () => {
	setTerm("owner-shop", { cwd: SHOP, state: "finished", reason: "spawn_pending" });
	await assert.rejects(call("owner_dispatch", { project: "shop", request: "x" }), (e) => e.message.includes("start_failed") && e.message.includes("spawn_pending"));
	const res = await dispatch({ project: "shop", task: false, key: "k-restart-0004", text: "x" }, "fp");
	assert.equal(res.owner, null);
	assert.match(res.ownerError.message, /spawn_pending/);
	await assert.rejects(call("agent_send", { name: "owner-shop", text: "hi" }), (e) => !e.message.includes("已經結束"));
	assert.equal(did("rm").length, 0);
	assert.equal(did("run").length, 1, "only the engine's first run");
	assert.equal(term("owner-shop").reason, "spawn_pending");
});

test("engine dispatch: hc not answering the run is not followed by a look or a restart", async () => {
	setTerm("owner-shop", ended(SHOP));
	writeFileSync(`${T}/runhang`, "");
	const res = await dispatch({ project: "shop", task: false, key: "k-restart-0005", text: "x" }, "fp");
	assert.equal(res.ownerError.kind, "unavailable");
	assert.deepEqual(calls().map((c) => c[0]), ["send", "run"]);
});

test("task_start: a finished admin is restarted only after the person confirms, asked only once it is seen finished", async () => {
	const ID = "20261207-admin-skill";
	const dir = `${TASKS}/${ID}`;
	mkdirSync(dir, { recursive: true });
	writeReq(taskRequirement({ id: ID, dir, title: "加 skill", brief: "加一個全域 skill", kind: "admin", done: [], by: "dispatcher" }));
	const asked = [];
	const ui = (answer) => ({ hasUI: true, ui: { confirm: async (title, message) => (asked.push({ title, message }), answer) } });
	setTerm(`admin-${ID}`, { cwd: dir, state: "live" });
	assert.match(await taskText({ title: "x", brief: "y", id: ID }, ROOT, ui(true)), /已經存在/);
	assert.equal(asked.length, 0, "a running admin: nothing asked");
	setTerm(`admin-${ID}`, ended(dir));
	assert.match(await taskText({ title: "x", brief: "y", id: ID }, ROOT, ui(false)), /沒有同意/);
	assert.equal(asked.length, 1);
	assert.ok(asked[0].message.includes("加 skill") && asked[0].message.includes("加一個全域 skill"), "the board's title and brief, not this call's");
	assert.equal(did("rm").length + did("run").length, 0);
	assert.equal(term(`admin-${ID}`).state, "finished");
	assert.match(await taskText({ title: "x", brief: "y", id: ID }, ROOT, ui(true)), /重新啟動/);
	const run = did("run");
	assert.equal(run.length, 1);
	assert.ok(run[0].includes("pi-admin"), JSON.stringify(run[0]));
	const m = term(`admin-${ID}`).message;
	assert.ok(m.startsWith("【交接】") && m.includes("管理員") && m.includes("TASK.md"), m);
});

test("verifier_start: a finished verifier is restarted in the worktree, marked started for the watch", async () => {
	process.env.PI_ATRIUM_ROLE = "owner";
	req("shop", WID, "verifying", "x", { worktree: WT, spec: { kind: "feature", goal: "g", guardrails: [], done: ["能結帳"], checks: [], constraints: [] } });
	setTerm(`v-${WID}`, ended(WT, 1));
	const r = out(await call("verifier_start", { id: WID }, SHOP));
	assert.match(r, /重新啟動/);
	const m = term(`v-${WID}`).message;
	assert.ok(m.startsWith("【交接】") && m.includes("驗收員") && m.includes("VERIFY.md") && m.includes(`驗收需求 ${WID}`), m);
	assert.ok(readReq("shop", WID).verifyStarted, "markVerifyStarted after the restart");
});

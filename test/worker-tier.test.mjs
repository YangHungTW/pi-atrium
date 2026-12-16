// worker_start's tier (lib/worker-tier.ts, extensions/dispatch.ts): fast starts `pi-worker --fast`, standard `pi-worker`;
// the board keeps the tier; left out, the last one stays; a fast worker goes back to standard after FAST_MAX_FAILS
// failed acceptance rounds; another tier than the running worker's ends it (hc kill) and starts it again with the
// handoff. Runs alone (node --test test/worker-tier.test.mjs): its own HOME and data, no inherited PI_ATRIUM_* or
// HC_*, and a fake hc (a real herdr is never reached).
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, beforeEach, test } from "node:test";
import { execReady } from "./exec-ready.mjs";

const T = realpathSync(mkdtempSync(join(tmpdir(), "worker-tier-")));
const TERMS = `${T}/terms`; // the fake herdr: one <name>.json per terminal
const LOG = `${T}/hc.log`;
const ROOT = `${T}/projects`;
const SHOP = `${ROOT}/shop`;
const DATA = `${T}/data`;
for (const k of Object.keys(process.env)) if (k.startsWith("PI_ATRIUM_") || k.startsWith("HC_")) delete process.env[k];
mkdirSync(`${T}/bin`, { recursive: true });
Object.assign(process.env, {
	HOME: `${T}/home`,
	PI_ATRIUM_HOME: `${T}/home/.pi/atrium`,
	PI_ATRIUM_DATA: DATA,
	PI_ATRIUM_PROJECTS_ROOT: ROOT,
	PI_ATRIUM_ROLE: "owner",
	HC_TERMINAL_ID: "t1",
	PATH: [`${T}/bin`, ...process.env.PATH.split(":").filter((d) => d && !existsSync(`${d}/hc`))].join(":"),
});

// As agent-restart.test.mjs's fake hc, plus kill: the terminal ends (finished, reason killed); killfail refuses it.
writeFileSync(
	`${T}/bin/hc`,
	`#!/usr/bin/env node
const fs = require("node:fs");
const [cmd, ...a] = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(LOG)}, JSON.stringify([cmd, ...a]) + "\\n");
const T = ${JSON.stringify(TERMS)};
const fail = (kind, message, code = 1) => { process.stderr.write(JSON.stringify({ error: { kind, message } }) + "\\n"); process.exit(code); };
const file = (n) => T + "/" + n + ".json";
const term = (n) => (fs.existsSync(file(n)) ? JSON.parse(fs.readFileSync(file(n), "utf8")) : undefined);
if (cmd === "get") {
	const t = term(a[0]);
	if (!t) fail("not_found", 'no terminal "' + a[0] + '"', 3);
	console.log(JSON.stringify({ name: a[0], cwd: t.cwd, state: t.state, reason: t.reason ?? null, exit_code: t.exit_code ?? null, signal: null }));
} else if (cmd === "send") {
	const t = term(a[0]);
	if (!t || t.state !== "live") fail("not_found", 'no live terminal "' + a[0] + '"', 3);
	t.sent = [...(t.sent ?? []), a[1]];
	fs.writeFileSync(file(a[0]), JSON.stringify(t));
} else if (cmd === "kill") {
	if (fs.existsSync(${JSON.stringify(`${T}/killfail`)})) fail("io", "cannot kill");
	const t = term(a[0]);
	if (!t) fail("not_found", "no terminal", 3);
	Object.assign(t, { state: "finished", reason: "killed", exit_code: null });
	fs.writeFileSync(file(a[0]), JSON.stringify(t));
} else if (cmd === "rm") {
	const t = term(a[0]);
	if (!t) fail("not_found", "no terminal", 3);
	if (t.state !== "finished") fail("invalid_params", "still running");
	fs.rmSync(file(a[0]));
} else if (cmd === "run") {
	const name = a[a.indexOf("--name") + 1];
	if (term(name)) fail("conflict", "name " + name + " is taken");
	const at = a.indexOf("--cwd") + 2;
	fs.writeFileSync(file(name), JSON.stringify({ cwd: a[a.indexOf("--cwd") + 1], state: "live", argv: a.slice(at, -1), message: a.at(-1) }));
}
`,
);
chmodSync(`${T}/bin/hc`, 0o755);
await execReady(`${T}/bin/hc`);

mkdirSync(SHOP, { recursive: true });
execFileSync("sh", ["-c", "git init -q -b main && git config user.email t@t && git config user.name t && echo a > a.txt && git add . && git commit -qm init"], { cwd: SHOP });
const ID = "20261216-docs";
const WT = `${T}/wt-docs`;
execFileSync("git", ["-C", SHOP, "worktree", "add", "-q", "-b", `req/${ID}`, WT]);

const { default: dispatchTools } = await import("../extensions/dispatch.ts");
const { readReq, writeReq } = await import("../extensions/lib/board-store.ts");
const { chooseTier, FAST_MAX_FAILS, workerLauncher } = await import("../extensions/lib/worker-tier.ts");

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
const call = (name, params) => tools[name].execute("call", params, undefined, undefined, { cwd: SHOP, hasUI: false });
const out = (r) => r.content.map((c) => c.text).join("\n");

const term = (name) => (existsSync(`${TERMS}/${name}.json`) ? JSON.parse(readFileSync(`${TERMS}/${name}.json`, "utf8")) : undefined);
const setTerm = (name, t) => writeFileSync(`${TERMS}/${name}.json`, JSON.stringify(t));
const calls = () => (existsSync(LOG) ? readFileSync(LOG, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const did = (cmd) => calls().filter((c) => c[0] === cmd);
const ledger = () =>
	existsSync(`${DATA}/ledger`) ? readdirSync(`${DATA}/ledger`).flatMap((f) => readFileSync(`${DATA}/ledger/${f}`, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l))) : [];
const now = new Date().toISOString();
const req = (extra = {}) =>
	writeReq({ id: ID, project: "shop", projectPath: SHOP, title: ID, status: "implementing", branch: `req/${ID}`, worktree: WT, owner: "t1", created: now, updated: now, prs: {}, verified: {}, history: [{ ts: now, status: "implementing", note: "", by: "owner" }], ...extra });
const W = `w-${ID}`;

beforeEach(() => {
	rmSync(TERMS, { recursive: true, force: true });
	mkdirSync(TERMS, { recursive: true });
	rmSync(LOG, { force: true });
	rmSync(DATA, { recursive: true, force: true });
	rmSync(`${T}/killfail`, { force: true });
});
after(() => rmSync(T, { recursive: true, force: true }));

test("chooseTier: asked, else the last, else standard; fast back to standard after FAST_MAX_FAILS; changed against the board", () => {
	assert.deepEqual(chooseTier(undefined, {}), { tier: "standard", escalated: false, changed: false });
	assert.deepEqual(chooseTier("fast", {}), { tier: "fast", escalated: false, changed: false });
	assert.deepEqual(chooseTier(undefined, { workerTier: "fast" }), { tier: "fast", escalated: false, changed: false });
	assert.deepEqual(chooseTier("standard", { workerTier: "fast" }), { tier: "standard", escalated: false, changed: true });
	assert.deepEqual(chooseTier("fast", { workerTier: "fast", acceptanceFails: FAST_MAX_FAILS - 1 }), { tier: "fast", escalated: false, changed: false });
	assert.deepEqual(chooseTier(undefined, { workerTier: "fast", acceptanceFails: FAST_MAX_FAILS }), { tier: "standard", escalated: true, changed: true });
	assert.deepEqual(chooseTier("standard", { workerTier: "standard", acceptanceFails: 5 }), { tier: "standard", escalated: false, changed: false });
	assert.deepEqual(workerLauncher("fast"), ["pi-worker", "--fast"]);
	assert.deepEqual(workerLauncher("standard"), ["pi-worker"]);
});

test("worker_start tier=fast: pi-worker --fast in the worktree, the tier on the board and in the ledger", async () => {
	req();
	const r = await call("worker_start", { id: ID, tier: "fast" });
	assert.match(out(r), /fast 模型/);
	const runs = did("run");
	assert.equal(runs.length, 1);
	assert.deepEqual(term(W).argv, ["pi-worker", "--fast"]);
	assert.equal(term(W).cwd, WT);
	assert.equal(readReq("shop", ID).workerTier, "fast");
	assert.equal(ledger().find((e) => e.type === "dispatch" && e.to === W)?.tier, "fast");
});

test("worker_start with no tier: standard the first time; the last tier after that; a running one only messaged", async () => {
	req();
	await call("worker_start", { id: ID });
	assert.deepEqual(term(W).argv, ["pi-worker"]);
	assert.equal(readReq("shop", ID).workerTier, "standard");

	rmSync(`${TERMS}/${W}.json`);
	req({ workerTier: "fast" });
	setTerm(W, { cwd: WT, state: "live" });
	const r = await call("worker_start", { id: ID, brief: "修第 2 條" });
	assert.match(out(r), /已把訊息送給它/);
	assert.deepEqual(term(W).sent, ["修第 2 條"]);
	assert.equal(did("kill").length, 0);
	assert.equal(did("run").length, 1); // only the first test's start
	assert.equal(readReq("shop", ID).workerTier, "fast");
});

test("a fast worker whose acceptance failed FAST_MAX_FAILS rounds: ended, started again as standard with the handoff", async () => {
	req({ workerTier: "fast", acceptanceFails: FAST_MAX_FAILS });
	setTerm(W, { cwd: WT, state: "live", argv: ["pi-worker", "--fast"] });
	const r = await call("worker_start", { id: ID, brief: "VERIFY.md 第 1 條" });
	const text = out(r);
	assert.match(text, /連續 2 輪沒過/);
	assert.match(text, /換模型重開/);
	assert.deepEqual(
		calls().map((c) => c[0]).filter((c) => c !== "get"),
		["kill", "rm", "run"],
	);
	const t = term(W);
	assert.equal(t.state, "live");
	assert.deepEqual(t.argv, ["pi-worker"]);
	assert.match(t.message, /【交接】/);
	assert.match(t.message, /VERIFY\.md 第 1 條/);
	assert.equal(readReq("shop", ID).workerTier, "standard");
	const sw = ledger().find((e) => e.type === "worker-tier-switch");
	assert.deepEqual([sw?.from, sw?.to, sw?.ok], ["fast", "standard", true]);
});

test("asked for another tier while one runs: switched; one already finished is just restarted on the new tier", async () => {
	req({ workerTier: "standard" });
	setTerm(W, { cwd: WT, state: "live" });
	await call("worker_start", { id: ID, tier: "fast" });
	assert.equal(did("kill").length, 1);
	assert.deepEqual(term(W).argv, ["pi-worker", "--fast"]);
	assert.equal(readReq("shop", ID).workerTier, "fast");

	rmSync(LOG, { force: true });
	setTerm(W, { cwd: WT, state: "finished", reason: "exited", exit_code: 0 });
	const r = await call("worker_start", { id: ID, tier: "standard" });
	assert.equal(did("kill").length, 0);
	assert.match(out(r), /之前已經結束/);
	assert.deepEqual(term(W).argv, ["pi-worker"]);
});

test("the running worker cannot be ended: an error naming hc kill, nothing started, the tier unchanged", async () => {
	req({ workerTier: "fast" });
	setTerm(W, { cwd: WT, state: "live" });
	writeFileSync(`${T}/killfail`, "");
	await assert.rejects(call("worker_start", { id: ID, tier: "standard" }), /hc kill/);
	assert.equal(did("run").length, 0);
	assert.equal(term(W).state, "live");
	assert.equal(readReq("shop", ID).workerTier, "fast");
	assert.equal(ledger().find((e) => e.type === "worker-tier-switch")?.ok, false);
});

test("reviewer_start and verifier_start: no tier, their own launchers", async () => {
	req({ workerTier: "fast", spec: { goal: "g", guardrails: [], done: ["有文件"], checks: [], constraints: [] } });
	await call("reviewer_start", { id: ID });
	await call("verifier_start", { id: ID });
	assert.deepEqual(term(`r-${ID}`).argv, ["pi-reviewer"]);
	assert.deepEqual(term(`v-${ID}`).argv, ["pi-verifier"]);
	assert.equal(did("kill").length, 0);
});

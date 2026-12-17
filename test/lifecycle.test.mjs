// Running agents kept up to date (extensions/lifecycle.ts, lib/lifecycle.ts, bin/pi-atrium-env.sh run_pi): an idle
// agent reloads once install.sh's stamp differs from the one it loaded; a hand-over writes the role's summary,
// tells the launcher and ends pi, and the launcher starts pi again in place with the hand-over as its message and
// atrium.env read again. A fake pi (a shell script) and a fake ctx: no model, no herdr.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import "./no-real-remote.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const T = realpathSync(mkdtempSync(join(process.env.PIKIT_TEST_TMP ?? tmpdir(), "lifecycle-")));
after(() => rmSync(T, { recursive: true, force: true }));
const DATA = `${T}/data`;
const STAMP = `${T}/.installed`;
const GO = `${T}/go/handover.go`;
for (const k of Object.keys(process.env)) if (k.startsWith("PI_ATRIUM_") || k.startsWith("HC_")) delete process.env[k];
Object.assign(process.env, { PI_ATRIUM_DATA: DATA, PI_ATRIUM_ROLE: "dispatcher", PI_ATRIUM_INSTALL_STAMP: STAMP, PI_ATRIUM_HANDOVER_GO: GO, PI_ATRIUM_LIFECYCLE_EVERY_MS: "0", HC_TERMINAL_ID: "t1j" });
writeFileSync(STAMP, "2026-12-17T01:00:00Z 1\n");

const lib = await import("../extensions/lib/lifecycle.ts");
const { default: lifecycle } = await import("../extensions/lifecycle.ts");
const HANDOVER = `${DATA}/atrium-state/handover`;
const ledger = () =>
	existsSync(`${DATA}/ledger`) ? readdirSync(`${DATA}/ledger`).flatMap((f) => readFileSync(`${DATA}/ledger/${f}`, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l))) : [];

/** The extension loaded as pi loads it; a new one stands for a reloaded or newly started agent. */
function load() {
	const on = {};
	const commands = {};
	const sent = [];
	lifecycle({ on: (e, fn) => (on[e] = fn), registerCommand: (name, c) => (commands[name] = c), sendUserMessage: async (text, o) => void sent.push([text, o]) });
	return { on, commands, sent, settle: (c, aborted = false) => on.agent_settled({ type: "agent_settled", aborted }, c) };
}
function ctx({ idle = true, pending = false } = {}) {
	const c = { compacts: [], notes: [], ended: 0, reloads: 0, hasUI: true, isIdle: () => idle, hasPendingMessages: () => pending };
	c.compact = (o) => c.compacts.push(o);
	c.shutdown = () => c.ended++;
	c.reload = async () => void c.reloads++;
	c.ui = { notify: (text, level) => void c.notes.push([level, text]) };
	return c;
}

beforeEach(() => {
	rmSync(DATA, { recursive: true, force: true });
	rmSync(`${T}/go`, { recursive: true, force: true });
	writeFileSync(STAMP, "2026-12-17T01:00:00Z 1\n");
	process.env.PI_ATRIUM_ROLE = "dispatcher";
});

test("the stamp: unchanged, nothing; changed, an idle agent reloads once; busy or with messages queued, not yet; no stamp, never", async () => {
	const a = load();
	const c = ctx();
	a.settle(c);
	assert.equal(a.sent.length, 0);
	writeFileSync(STAMP, "2026-12-17T02:00:00Z 2\n");
	for (const busy of [ctx({ idle: false }), ctx({ pending: true })]) a.settle(busy);
	a.settle(c, true); // an aborted run: the person is at it
	assert.equal(a.sent.length, 0);
	a.settle(c);
	a.settle(c);
	assert.deepEqual(a.sent, [["/atrium-reload", { expandPromptTemplates: true }]]);
	assert.deepEqual(ledger().filter((e) => e.type === "agent-reload").map((e) => [e.from, e.to]), [["2026-12-17T01:00:00Z 1", "2026-12-17T02:00:00Z 2"]]);
	await a.commands["atrium-reload"].handler("", c);
	assert.equal(c.reloads, 1);
	const b = load(); // loaded with the new stamp: up to date
	b.settle(c);
	assert.equal(b.sent.length, 0);
	rmSync(STAMP);
	b.settle(c);
	assert.equal(b.sent.length, 0, "a stamp that is gone (a checkout, an install half copied) asks for nothing");
	assert.equal(lib.installChanged("", ""), false);
	assert.equal(lib.installChanged("", "x"), true);
});

test("/handover: the role's summary instructions, then the hand-over file, the launcher's go file, the ledger and the end of pi", async () => {
	const a = load();
	const c = ctx();
	await a.commands.handover.handler("", c);
	assert.equal(c.compacts.length, 1);
	assert.equal(c.compacts[0].customInstructions, lib.handoffInstructions("dispatcher"));
	assert.match(c.compacts[0].customInstructions, /使用者交代過/);
	assert.equal(c.ended, 0, "not before the summary is written");
	await a.commands.handover.handler("", c);
	a.settle(c);
	assert.equal(c.compacts.length, 1, "one at a time");
	c.compacts[0].onComplete({ summary: "使用者要我追 shop 的優惠券需求，還沒回他上線時間。" });
	const file = `${HANDOVER}/t1j.md`;
	assert.equal(readFileSync(GO, "utf8"), `${file}\n`);
	const text = readFileSync(file, "utf8");
	assert.match(text, /^# 交接（dispatcher，/);
	assert.match(text, /使用者要我追 shop 的優惠券需求/);
	assert.match(text, /用 board 看現在的狀態/);
	assert.equal(c.ended, 1);
	assert.deepEqual(ledger().filter((e) => e.type === "agent-handover").map((e) => [e.ok, e.file]), [[true, file]]);
});

test("a hand-over whose summary fails: the session goes on and says so; a session too small to summarise hands over without one", async () => {
	const a = load();
	const c = ctx();
	await a.commands.handover.handler("", c);
	c.compacts[0].onError(new Error("model down"));
	assert.equal(c.ended, 0);
	assert.equal(existsSync(GO), false);
	assert.ok(c.notes.some(([level, text]) => level === "error" && text.includes("model down")));
	assert.equal(ledger().filter((e) => e.type === "agent-handover").at(-1).error, "model down");
	await a.commands.handover.handler("", c); // may be tried again
	c.compacts[1].onError(new Error("Nothing to compact (session too small)"));
	assert.equal(c.ended, 1);
	assert.match(readFileSync(`${HANDOVER}/t1j.md`, "utf8"), /沒有留下摘要/);
});

test("/handover all and /handover <terminal>: taken by each agent when idle; an agent started after the request is new already", async () => {
	const dispatcher = load();
	const d = ctx();
	process.env.HC_TERMINAL_ID = "t3p";
	process.env.PI_ATRIUM_ROLE = "worker";
	const worker = load();
	const w = ctx({ idle: false });
	process.env.HC_TERMINAL_ID = "t1j";
	process.env.PI_ATRIUM_ROLE = "dispatcher";

	await dispatcher.commands.handover.handler("t3p", d);
	assert.equal(d.compacts.length, 0, "not the one who asked");
	worker.settle(w);
	assert.equal(w.compacts.length, 0, "busy: not yet");
	const idle = ctx();
	process.env.PI_ATRIUM_ROLE = "worker";
	worker.settle(idle);
	assert.equal(idle.compacts.length, 1);
	assert.equal(idle.compacts[0].customInstructions, lib.handoffInstructions("worker"));
	assert.match(lib.handoffInstructions("worker"), /做到哪裡/);
	idle.compacts[0].onComplete({ summary: "做到一半" });
	assert.equal(existsSync(`${HANDOVER}/request-t3p`), false, "the request is taken");
	assert.match(readFileSync(`${HANDOVER}/t3p.md`, "utf8"), /^# 交接（worker，/);
	process.env.PI_ATRIUM_ROLE = "dispatcher";

	await new Promise((r) => setTimeout(r, 5));
	await dispatcher.commands.handover.handler("all", d);
	assert.equal(d.compacts.length, 1, "all includes the one who asked");
	assert.ok(d.notes.some(([, text]) => text.includes("所有執行中的 agent")));
	await new Promise((r) => setTimeout(r, 5));
	const later = load(); // started after the request
	const l = ctx();
	later.settle(l);
	assert.equal(l.compacts.length, 0);

	await dispatcher.commands.handover.handler("../x", d);
	assert.ok(d.notes.some(([level, text]) => level === "error" && text.includes("不是終端編號")));
	assert.deepEqual(readdirSync(HANDOVER).filter((f) => f.startsWith("request-")).sort(), ["request-all"]);
});

test("without the launcher's go file (engine mode, pi started by hand): /handover says it cannot, and no request is acted on", async () => {
	delete process.env.PI_ATRIUM_HANDOVER_GO;
	const a = load();
	process.env.PI_ATRIUM_HANDOVER_GO = GO;
	const c = ctx();
	await a.commands.handover.handler("", c);
	assert.equal(c.compacts.length, 0);
	assert.ok(c.notes.some(([level, text]) => level === "error" && text.includes("沒辦法原地換人")));
	lib.requestHandover("t1j");
	a.settle(c);
	assert.equal(c.compacts.length, 0);
});

// ---- the launcher: a fake pi that hands over on its first run ---------------------------------------------
const HOME = `${T}/home`;
const LOG = `${T}/pi.log`;
const FAKE = `${T}/fake-pi`;
mkdirSync(`${HOME}/.pi`, { recursive: true });
writeFileSync(
	FAKE,
	`#!/bin/bash
n=$(( $(cat "${T}/runs" 2>/dev/null || echo 0) + 1 )); echo "$n" > "${T}/runs"
{ echo "run $n go=\${PI_ATRIUM_HANDOVER_GO:+set} from=\${PI_ATRIUM_HANDOVER_FROM:-none}"; for a in "$@"; do echo "arg: $a"; done; } >> "${LOG}"
if [ "$n" = 1 ] && [ -n "\${FAKE_HANDS_OVER:-}" ]; then
  echo 'PI_WORKER_MODEL=new-model' > "${HOME}/.pi/atrium.env"; echo 'PI_FAST_MODEL=new-fast' >> "${HOME}/.pi/atrium.env"
  echo "${T}/handoff.md" > "$PI_ATRIUM_HANDOVER_GO"
  exit 0
fi
exit \${FAKE_EXIT:-0}
`,
);
chmodSync(FAKE, 0o755);
function launch(args, env = {}) {
	rmSync(`${T}/runs`, { force: true });
	rmSync(LOG, { force: true });
	writeFileSync(`${HOME}/.pi/atrium.env`, "PI_WORKER_MODEL=old-model\nPI_FAST_MODEL=old-fast\n");
	const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("PI_") && !k.startsWith("HC_")));
	const r = spawnSync("bash", [`${ROOT}/bin/pi-worker`, ...args], { encoding: "utf8", env: { ...clean, HOME, TMPDIR: `${T}/`, PI_ATRIUM_HOME: ROOT, PI_ATRIUM_PI_BIN: FAKE, HC_TERMINAL_ID: "t3p", ...env } });
	return { code: r.status, err: r.stderr, runs: existsSync(LOG) ? readFileSync(LOG, "utf8").trim().split(/\n(?=run )/) : [] };
}

test("the launcher: pi ends without a hand-over, the launcher ends with pi's exit code and pi got its arguments as always", () => {
	const r = launch(["do the task"], { FAKE_EXIT: "7" });
	assert.equal(r.code, 7, r.err);
	assert.deepEqual(r.runs, ["run 1 go=set from=none\narg: --model\narg: old-model\narg: do the task"]);
	assert.deepEqual(readdirSync(T).filter((f) => f.endsWith(".go")), [], "the go file is not left behind");
});

test("the launcher: a hand-over starts pi again in place, with only the hand-over as its message and atrium.env read again", () => {
	const r = launch(["do the task"], { FAKE_HANDS_OVER: "1" });
	assert.equal(r.code, 0, r.err);
	assert.equal(r.runs.length, 2, r.runs.join("\n---\n"));
	const second = r.runs[1].split("\n");
	assert.equal(second[0], "run 2 go=set from=none", "the hand-over's path is in the message, not left in the environment");
	assert.deepEqual(second.slice(1, 3), ["arg: --model", "arg: new-model"]);
	assert.equal(second.length, 4);
	assert.match(second[3], new RegExp(`^arg: \\[交接\\] .*先讀交接檔 ${T}/handoff\\.md`));
	assert.ok(!r.runs[1].includes("do the task"));
});

test("the launcher: a fast worker is started again on the fast tier; PI_ATRIUM_NO_HANDOVER and engine mode run pi as before", () => {
	const fast = launch(["--fast", "do it"], { FAKE_HANDS_OVER: "1" });
	assert.deepEqual(fast.runs.map((run) => run.split("\n")[2]), ["arg: old-fast", "arg: new-fast"]);
	const off = launch(["do it"], { FAKE_HANDS_OVER: "1", PI_ATRIUM_NO_HANDOVER: "1" });
	assert.deepEqual(off.runs.map((run) => run.split("\n")[0]), ["run 1 go= from=none"]);
});

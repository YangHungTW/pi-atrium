// What an agent's commands leave running ends with the agent (extensions/lib/procs.ts, extensions/procs.ts).
// The commands of a worker, reviewer, verifier, researcher or assistant carry the pi's tag; when that pi quits
// its tagged processes get SIGTERM, and what a pi that is no longer running left gets SIGTERM, then SIGKILL
// 10 seconds later. A pid is only signalled while the tag is still on it. The dispatcher, an owner, the admin
// and a solo pi are not tagged. First with a made-up process list, then with real processes.
import "./no-real-remote.mjs"; // first: git and pi sessions kept to the test folders and local remotes
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const TMP = process.env.PIKIT_TEST_TMP ?? mkdtempSync(join(tmpdir(), "pi-atrium-procs-"));
const T = `${TMP}/procs`;
rmSync(T, { recursive: true, force: true });
mkdirSync(T, { recursive: true });
for (const k of Object.keys(process.env)) if (k.startsWith("PI_ATRIUM_") || k === "HC_TERMINAL_ID") delete process.env[k];
const DATA = `${T}/data`;
Object.assign(process.env, { PI_ATRIUM_DATA: DATA, PI_ATRIUM_CONFIG: `${T}/atrium.json`, PI_ATRIUM_ROLE: "worker", HC_TERMINAL_ID: "w1:p7" });

let failures = 0;
const check = (name, cond, extra = "") => {
	console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : `  ${extra}`}`);
	if (!cond) failures++;
};
const show = (x) => JSON.stringify(x);
const ledger = () =>
	existsSync(`${DATA}/ledger`) ? readdirSync(`${DATA}/ledger`).flatMap((f) => readFileSync(`${DATA}/ledger/${f}`, "utf8").split("\n")).filter(Boolean).map((l) => JSON.parse(l)) : [];

const P = await import("../extensions/lib/procs.ts");
const { PROC_TAG_ENV, KILL_AFTER_MS, reapEnabled, ownTag, tagged, register, entries, reapOwn, reapDead, look } = P;

// 1. who is tagged -----------------------------------------------------------------------------------------------
check("tagged roles: worker, reviewer, verifier, researcher, assistant", ["worker", "reviewer", "verifier", "researcher", "assistant"].every((r) => reapEnabled(r)));
check("never tagged: dispatcher, owner, admin, solo (what the person or an owner starts stays)", ["dispatcher", "owner", "admin", "solo"].every((r) => !reapEnabled(r)));
process.env.PI_ATRIUM_REAP = "0";
check("PI_ATRIUM_REAP=0 turns it off", !reapEnabled("worker"));
delete process.env.PI_ATRIUM_REAP;
const TAG = ownTag();
check("the tag: this pi's pid and a time, the same each time it is asked", /^[a-z0-9]+-[a-z0-9]+$/.test(TAG) && TAG.startsWith(`${process.pid.toString(36)}-`) && ownTag() === TAG, TAG);

// 2. a made-up process list ---------------------------------------------------------------------------------------
const DIR = `${T}/reg`;
const env = (tag) => `/usr/bin/node server.js HOME=/h ${PROC_TAG_ENV}=${tag} TERM=x`;
let procs = new Map([
	[process.pid, { started: "S0", env: "pi" }],
	[process.ppid, { started: "S0", env: env(TAG) }],
	[101, { started: "S1", env: env(TAG) }],
	[102, { started: "S1", env: `${PROC_TAG_ENV}=${TAG}` }],
	[103, { started: "S1", env: env(`${TAG}x`) }],
	[104, { started: "S1", env: `node X${PROC_TAG_ENV}=${TAG}` }],
	[105, { started: "S1", env: "node other" }],
]);
const lookFake = () => procs;
const sent = [];
const signal = (pid, s) => {
	if (!procs.has(pid)) throw new Error("ESRCH");
	sent.push([pid, s]);
};
check("tagged: only the processes with exactly this tag in their environment, never this process or its parent", show(tagged(TAG, procs)) === show([101, 102]), show(tagged(TAG, procs)));
check("tagged: a tag that is not one of ours matches nothing", tagged("a.*", procs).length === 0 && tagged("", procs).length === 0);
const me = register("/wt/add-cart", { dir: DIR, look: lookFake });
check("register: this pi on file under its tag, with its pid, when it started, its role, folder and terminal", show(entries(DIR)) === show([{ tag: TAG, pid: process.pid, started: "S0", role: "worker", cwd: "/wt/add-cart", terminal: "w1:p7" }]) && me.tag === TAG, show(entries(DIR)));
check("reapDead while the pi runs: nothing is signalled, the entry stays", reapDead({ dir: DIR, look: lookFake, signal }).length === 0 && sent.length === 0 && entries(DIR).length === 1);

// the agent quits: SIGTERM, once
const own = reapOwn({ dir: DIR, look: lookFake, signal });
check("reapOwn (the agent quits): SIGTERM to its tagged processes and nothing else", show(own) === show([101, 102]) && show(sent) === show([[101, "SIGTERM"], [102, "SIGTERM"]]), show(sent));
check("reapOwn: the entry says when, and the ledger has it", typeof entries(DIR)[0].termed === "string" && ledger().some((e) => e.type === "proc-reap" && e.signal === "SIGTERM" && e.why === "quit" && show(e.pids) === show([101, 102])), show(entries(DIR)));

// the pi is gone; one process ignored SIGTERM
procs = new Map([[101, { started: "S1", env: env(TAG) }], [105, { started: "S1", env: "node other" }]]);
sent.length = 0;
const t0 = Date.parse(entries(DIR)[0].termed);
check("reapDead before the grace is over: what got SIGTERM is given time", reapDead({ dir: DIR, look: lookFake, signal, now: t0 + KILL_AFTER_MS - 1 }).length === 0 && sent.length === 0);
const killed = reapDead({ dir: DIR, look: lookFake, signal, now: t0 + KILL_AFTER_MS });
check("reapDead after it: SIGKILL to what is still there, in the ledger", show(killed) === show([{ tag: TAG, signal: "SIGKILL", pids: [101] }]) && show(sent) === show([[101, "SIGKILL"]]) && ledger().some((e) => e.type === "proc-reap" && e.signal === "SIGKILL" && e.why === "ended"), show(killed));
procs = new Map([[105, { started: "S1", env: "node other" }]]);
check("reapDead once nothing tagged is left: the entry goes, nothing is signalled", reapDead({ dir: DIR, look: lookFake, signal, now: t0 + KILL_AFTER_MS * 2 }).length === 0 && entries(DIR).length === 0 && sent.length === 1);

// a pi ended from outside (hc kill, a crash): never said it quit
register("/wt/b", { dir: DIR, look: () => new Map([[process.pid, { started: "S0", env: "pi" }]]) });
procs = new Map([[process.pid, { started: "S9", env: "another program with the same pid" }], [201, { started: "S1", env: env(TAG) }], [202, { started: "S1", env: env("zz-other1") }]]);
sent.length = 0;
const first = reapDead({ dir: DIR, look: lookFake, signal, now: 1_000_000 });
check("a pid that now belongs to another program does not count as the pi still running: SIGTERM to what it left", show(first) === show([{ tag: TAG, signal: "SIGTERM", pids: [201] }]) && show(sent) === show([[201, "SIGTERM"]]), show(first));
const second = reapDead({ dir: DIR, look: lookFake, signal, now: 1_000_000 + KILL_AFTER_MS });
check("then SIGKILL after the grace; another agent's processes are never touched", show(second) === show([{ tag: TAG, signal: "SIGKILL", pids: [201] }]) && !sent.some(([pid]) => pid === 202), show(sent));
procs = new Map();
reapDead({ dir: DIR, look: lookFake, signal });
check("no entries: reapDead does not even look", reapDead({ dir: DIR, look: () => { throw new Error("looked"); }, signal }).length === 0 && !ledger().some((e) => e.type === "proc-reap-error"));
register("/wt/c", { dir: DIR, look: () => new Map([[process.pid, { started: "S0", env: "pi" }]]) });
check("the system cannot be asked: nothing throws, the ledger says so, the entry stays for the next round", reapDead({ dir: DIR, look: () => { throw new Error("ps failed"); }, signal }).length === 0 && entries(DIR).length === 1 && ledger().some((e) => e.type === "proc-reap-error" && e.error === "ps failed"));
rmSync(DIR, { recursive: true, force: true });
check("reapOwn with nothing left running: no signal, no entry kept", (register("/wt/d", { dir: DIR, look: () => new Map([[process.pid, { started: "S0", env: "pi" }]]) }), reapOwn({ dir: DIR, look: () => new Map(), signal }).length === 0 && entries(DIR).length === 0));

// 3. real processes ---------------------------------------------------------------------------------------------
// a background process as an agent's command leaves one: node (not one of the system's own programs, so macOS shows its environment)
const start = (tag, code) => spawn(process.execPath, ["-e", code], { env: { PATH: process.env.PATH, [PROC_TAG_ENV]: tag }, detached: true, stdio: "ignore" });
const alive = (pid) => {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
};
const until = async (cond, ms = 8000) => {
	for (const end = Date.now() + ms; Date.now() < end; ) {
		if (cond()) return true;
		await new Promise((r) => setTimeout(r, 100));
	}
	return cond();
};
const polite = start(TAG, "setTimeout(() => {}, 120000)");
const stubborn = start(TAG, "process.on('SIGTERM', () => {}); setTimeout(() => {}, 120000)");
const other = start("zz-other1", "setTimeout(() => {}, 120000)");
const exited = new Set();
for (const c of [polite, stubborn, other]) c.on("exit", () => exited.add(c.pid));
try {
	check("look: this process and the started ones are in the list, with when they started", await until(() => { const l = look(); return [process.pid, polite.pid, stubborn.pid, other.pid].every((p) => l.get(p)?.started); }), show([...look().keys()].length));
	check("look: the tag is found on the real processes that carry it, and only those", await until(() => show(tagged(TAG, look()).sort()) === show([polite.pid, stubborn.pid].sort())), show(tagged(TAG, look())));
	const REAL = `${T}/real`;
	register(T, { dir: REAL });
	check("register with the real list: this pi's own start time is on file", entries(REAL)[0]?.started === look().get(process.pid).started, show(entries(REAL)));
	await new Promise((r) => setTimeout(r, 300)); // the stubborn one's handler is in place
	const pids = reapOwn({ dir: REAL });
	check("reapOwn: both get SIGTERM", show(pids.sort()) === show([polite.pid, stubborn.pid].sort()), show(pids));
	check("the one that honours SIGTERM ends; the one that ignores it and the other agent's go on", (await until(() => exited.has(polite.pid))) && !exited.has(stubborn.pid) && !exited.has(other.pid) && alive(stubborn.pid));
	// the pi is gone (its entry names a pid that is not this one), the grace is over
	const e = entries(REAL)[0];
	const gone = () => { const l = look(); l.delete(e.pid); return l; };
	const k = reapDead({ dir: REAL, look: gone, now: Date.parse(e.termed) + KILL_AFTER_MS });
	check("reapDead after the grace: SIGKILL ends the one that ignored SIGTERM", show(k) === show([{ tag: TAG, signal: "SIGKILL", pids: [stubborn.pid] }]) && (await until(() => exited.has(stubborn.pid))), show(k));
	check("another agent's process is still running", !exited.has(other.pid) && alive(other.pid));
	await until(() => tagged(TAG, look()).length === 0);
	reapDead({ dir: REAL, look: gone });
	check("with nothing left the entry is gone", entries(REAL).length === 0, show(entries(REAL)));
} finally {
	for (const c of [polite, stubborn, other]) if (!exited.has(c.pid)) try { process.kill(c.pid, "SIGKILL"); } catch {}
}

// 4. the extension and the bash tool's environment ----------------------------------------------------------------
function load(role) {
	process.env.PI_ATRIUM_ROLE = role;
	const on = {};
	return { on, api: { on: (e, fn) => (on[e] = fn) } };
}
const ext = (await import("../extensions/procs.ts")).default;
const w = load("worker");
ext(w.api);
w.on.session_start({}, { cwd: T });
const mine = entries().find((e) => e.tag === TAG);
check("a worker's session start puts it on file (in the state folder)", mine?.role === "worker" && mine.cwd === T && mine.pid === process.pid, show(entries()));
const left = start(TAG, "setTimeout(() => {}, 120000)");
let leftExited = false;
left.on("exit", () => (leftExited = true));
try {
	await until(() => tagged(TAG, look()).includes(left.pid));
	w.on.session_shutdown({ reason: "reload" });
	await new Promise((r) => setTimeout(r, 300));
	check("a reload (the same pi goes on) ends nothing", !leftExited && alive(left.pid));
	w.on.session_shutdown({ reason: "quit" });
	check("quitting ends what the worker's commands left running", await until(() => leftExited));
} finally {
	if (!leftExited) try { process.kill(left.pid, "SIGKILL"); } catch {}
}
rmSync(`${DATA}/atrium-state/procs`, { recursive: true, force: true });
const o = load("owner");
ext(o.api);
o.on.session_start({}, { cwd: T });
o.on.session_shutdown({ reason: "quit" });
check("an owner is not put on file", entries().length === 0, show(entries()));
process.env.PI_ATRIUM_REAP = "0";
const offExt = load("worker");
ext(offExt.api);
check("PI_ATRIUM_REAP=0: the extension does nothing", Object.keys(offExt.on).length === 0);
delete process.env.PI_ATRIUM_REAP;

// the bash tool's environment (extensions/shell-env.ts): the tag for an agent, none for the person's own panes
const src = readFileSync(new URL("../extensions/shell-env.ts", import.meta.url), "utf8");
check("shell-env: the bash tool's spawn hook adds the tag after the allowed environment; the person's ! commands do not get it", /env: \{ \.\.\.allowed\(c\.env\), \.\.\.tag\(\) \}/.test(src) && /reapEnabled\(\) \? \{ \[PROC_TAG_ENV\]: ownTag\(\) \} : \{\}/.test(src) && /env: allowed\(piShellEnv\(\)\) \}\)/.test(src));

process.exit(failures ? 1 : 0);

// The host's side of provenflow: the file store (extensions/lib/flow-store.ts) and confirmVia
// (extensions/lib/ask-bridge.ts), checked as pieces here; board.ts's confirms through them: test/confirm-sites.test.mjs.
import "./no-real-remote.mjs";
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, chmodSync, existsSync, linkSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { run } from "node:test";
import { fileURLToPath } from "node:url";

const HOME = process.env.PIKIT_TEST_HOME;
const TMP = process.env.PIKIT_TEST_TMP;
const T = `${TMP}/flow-store`;
const DATA = `${T}/data`;

rmSync(T, { recursive: true, force: true });
mkdirSync(T, { recursive: true });
for (const k of Object.keys(process.env)) if (k.startsWith("PI_ATRIUM_") && k !== "PI_ATRIUM_CONFIG") delete process.env[k];
Object.assign(process.env, { HOME, PI_ATRIUM_DATA: DATA });

const { FileStore, flowDir } = await import("../extensions/lib/flow-store.ts");
const { APPROVE, confirmVia, DENY, pendingAsks } = await import("../extensions/lib/ask-bridge.ts");
const { awaitingCount } = await import("../packages/provenflow/src/step.ts");

let failures = 0;
function check(name, cond, extra = "") {
	if (!cond) failures++;
	console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : `  ${extra}`}`);
}
const show = (x) => JSON.stringify(x);
const STORE_TS = fileURLToPath(new URL("../extensions/lib/flow-store.ts", import.meta.url));
const BRIDGE_TS = fileURLToPath(new URL("../extensions/lib/ask-bridge.ts", import.meta.url));
let n = 0;
const fresh = () => new FileStore(`${T}/s${++n}`);
const types = async (store) => (await store.readEvents(0)).map((e) => e.type);
const ledger = () =>
	readdirSync(`${DATA}/ledger`)
		.flatMap((f) => readFileSync(`${DATA}/ledger/${f}`, "utf8").split("\n").filter(Boolean))
		.map((l) => JSON.parse(l));

// ---- where it lives --------------------------------------------------------------------------------
check(
	"flowDir: PI_ATRIUM_FLOW, else <PI_ATRIUM_DATA>/flow, else flow/ in the state directory",
	flowDir({ PI_ATRIUM_FLOW: "/x/f", PI_ATRIUM_DATA: "/d" }) === "/x/f" &&
		flowDir({ PI_ATRIUM_DATA: "/d" }) === "/d/flow" &&
		flowDir({ PI_ATRIUM_STATE: "/s" }) === "/s/flow" &&
		flowDir({}) === `${HOME}/.pi/atrium-state/flow`,
	show([flowDir({ PI_ATRIUM_DATA: "/d" }), flowDir({ PI_ATRIUM_STATE: "/s" }), flowDir({})]),
);
check("the default store is under PI_ATRIUM_DATA", new FileStore().dir === `${DATA}/flow`, new FileStore().dir);

// ---- provenflow's storeConformance, as it is -------------------------------------------------------
const conf = { pass: [], fail: [] };
process.env.FLOW_STORE_DIR = `${T}/conformance`; // the test process run() starts inherits it
for await (const ev of run({ files: [fileURLToPath(new URL("./flow-store.conformance.mjs", import.meta.url))] })) {
	if ((ev.type === "test:pass" || ev.type === "test:fail") && ev.data.details?.type === "test") {
		const ok = ev.type === "test:pass";
		(ok ? conf.pass : conf.fail).push(ev.data.name);
		check(`storeConformance (FileStore): ${ev.data.name}`, ok, ev.data.details?.error?.message ?? "");
	}
}
check("storeConformance ran all ten of its tests", conf.pass.length + conf.fail.length === 10, show(conf));

// ---- several pi processes at once --------------------------------------------------------------------
{
	const dir = `${T}/procs`;
	const worker = `
const { FileStore } = await import(${show(STORE_TS)});
const s = new FileStore(${show(dir)});
for (let i = 0; i < 10; i++) {
	for (;;) {
		const { state, rev } = await s.load();
		const r = await s.commit({ state: { n: (state?.n ?? 0) + 1 }, events: [{ type: "inc", pid: process.pid }], at: new Date().toISOString(), expectRev: rev });
		if (r.ok) break;
	}
}`;
	const runs = Array.from({ length: 4 }, () => spawn(process.execPath, ["--input-type=module", "-e", worker], { stdio: "inherit" }));
	const codes = await Promise.all(runs.map((p) => new Promise((r) => p.on("exit", r))));
	const s = new FileStore(dir);
	const all = await s.readEvents(0);
	check(
		"four processes, ten increments each, on expectRev: none lost, seq 1..40 with no gap",
		codes.every((c) => c === 0) && (await s.load()).state.n === 40 && (await s.load()).rev === 40 && show(all.map((e) => e.seq)) === show(Array.from({ length: 40 }, (_, i) => i + 1)) && new Set(all.map((e) => e.pid)).size === 4,
		show({ codes, load: await s.load(), seqs: all.map((e) => e.seq) }),
	);
}

// ---- crashes -------------------------------------------------------------------------------------------
{
	const s = fresh();
	await s.commit({ state: { v: 1 }, events: [{ type: "a" }], at: "2026-12-08T09:00:00.000Z" });
	// a commit that died after writing its events, before state.json: its events are not there
	appendFileSync(`${s.dir}/events.jsonl`, `${show({ seq: 2, ts: "x", type: "dead" })}\n{"seq":3,`);
	const before = [await types(s), await s.lastSeq()];
	await s.commit({ state: { v: 2 }, events: [{ type: "b" }], at: "2026-12-08T09:00:01.000Z" });
	check(
		"events of a commit that died are never read, and the next commit writes over them",
		show(before) === show([["a"], 1]) && show(await types(s)) === show(["a", "b"]) && readFileSync(`${s.dir}/events.jsonl`, "utf8").split("\n").filter(Boolean).length === 2,
		show({ before, after: await types(s) }),
	);
	writeFileSync(`${s.dir}/state.json`, "{ not json");
	check("a state.json that cannot be read is an error, never an empty store", await s.load().then(() => false, () => true));
}
{
	const s = fresh();
	mkdirSync(s.dir, { recursive: true });
	writeFileSync(`${s.dir}/.lock`, "");
	const { utimesSync } = await import("node:fs");
	utimesSync(`${s.dir}/.lock`, new Date(Date.now() - 60_000), new Date(Date.now() - 60_000));
	const r = await s.commit({ state: {}, events: [{ type: "x" }], at: "2026-12-08T09:00:00.000Z" });
	check("a lock left by a process that died is taken over", r.ok && !existsSync(`${s.dir}/.lock`), show(r));
}

// ---- a lock holder that is killed, taking over its lock, leftovers ----------------------------------
/** A pi process that takes the lock and keeps it `ms` milliseconds (forever when omitted); resolves once it holds it. */
function holder(dir, ms) {
	const code = `
const { mkdirSync } = await import("node:fs");
const { FileStore } = await import(${show(STORE_TS)});
mkdirSync(${show(dir)}, { recursive: true });
await new FileStore(${show(dir)}).withLock(() => {
	process.stdout.write("held\\n");
	Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0${ms === undefined ? "" : `, ${ms}`});
});`;
	const p = spawn(process.execPath, ["--input-type=module", "-e", code], { stdio: ["ignore", "pipe", "inherit"] });
	const exited = new Promise((r) => p.on("exit", (c, sig) => r(sig ?? c)));
	const held = new Promise((r) => p.stdout.on("data", (d) => String(d).includes("held") && r()));
	return { p, held, exited };
}
/** The pid of a process that has exited. */
const deadPid = () => spawnSync(process.execPath, ["-e", ""]).pid;

{
	const dir = `${T}/killed`;
	const h = holder(dir);
	await h.held;
	h.p.kill("SIGKILL");
	const sig = await h.exited;
	const lockBefore = JSON.parse(readFileSync(`${dir}/.lock`, "utf8"));
	const t0 = performance.now();
	const r = await new FileStore(dir).commit({ state: { v: 1 }, events: [{ type: "after" }], at: "2026-12-09T09:00:00.000Z" });
	const ms = performance.now() - t0;
	check(
		"the lock holder is killed (SIGKILL): the next commit takes its lock over in under a second",
		sig === "SIGKILL" && lockBefore.pid === h.p.pid && r.ok && ms < 1000 && !existsSync(`${dir}/.lock`) && !existsSync(`${dir}/.lock.break`),
		show({ sig, lockBefore, r, ms }),
	);
}
{
	// another process holds the lock for 300 ms: waiting for it does not stop this process's event loop
	const dir = `${T}/busy`;
	const h = holder(dir, 300);
	await h.held;
	let ticks = 0;
	const tick = setInterval(() => ticks++, 10);
	const t0 = performance.now();
	const r = await new FileStore(dir).commit({ state: {}, events: [], at: "2026-12-09T09:00:00.000Z" });
	const ms = performance.now() - t0;
	clearInterval(tick);
	await h.exited;
	check("waiting for a live holder: the commit waits for it, and timers keep running meanwhile", r.ok && ms >= 150 && ticks >= 10, show({ r, ms, ticks }));
}
{
	// several processes find the same dead owner's lock at once: one takes it over, and no two commit together.
	// beforeBreak widens the moment between finding the dead lock and removing it.
	const rounds = [];
	for (let round = 0; round < 3; round++) {
		const dir = `${T}/takeover-${round}`;
		const h = holder(dir);
		await h.held;
		h.p.kill("SIGKILL");
		await h.exited;
		const startAt = Date.now() + 400;
		const worker = `
const { FileStore } = await import(${show(STORE_TS)});
const s = new FileStore(${show(dir)}, { beforeBreak: () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30) });
while (Date.now() < ${startAt}) {}
for (let i = 0; i < 5; i++) await s.commit({ state: { last: process.pid }, events: [{ type: "w", pid: process.pid }], at: new Date().toISOString() });`;
		const runs = Array.from({ length: 6 }, () => spawn(process.execPath, ["--input-type=module", "-e", worker], { stdio: "inherit" }));
		const codes = await Promise.all(runs.map((p) => new Promise((r) => p.on("exit", r))));
		const s = new FileStore(dir);
		const seqs = (await s.readEvents(0)).map((e) => e.seq);
		const perPid = Object.values(Object.groupBy(await s.readEvents(0), (e) => e.pid)).map((l) => l.length);
		rounds.push({ codes, seqs, perPid, rev: (await s.load()).rev, last: await s.lastSeq(), left: readdirSync(dir).filter((f) => f.startsWith(".lock")) });
	}
	check(
		"six processes take over a dead owner's lock at once, three times: 30 commits each time, seq 1..30, none lost or doubled",
		rounds.every(
			(x) =>
				x.codes.every((c) => c === 0) &&
				show(x.seqs) === show(Array.from({ length: 30 }, (_, i) => i + 1)) &&
				x.perPid.length === 6 &&
				x.perPid.every((n) => n === 5) &&
				x.rev === 30 &&
				x.last === 30 &&
				x.left.length === 0,
		),
		show(rounds),
	);
}
{
	// an empty .lock: only an older version leaves one (killed between creating it and writing its owner)
	const s = fresh();
	mkdirSync(s.dir, { recursive: true });
	writeFileSync(`${s.dir}/.lock`, "");
	const t0 = performance.now();
	const r = await s.commit({ state: {}, events: [{ type: "x" }], at: "2026-12-10T09:00:00.000Z" });
	const ms = performance.now() - t0;
	check("an empty .lock, just made: the next commit takes it over in under a second", r.ok && ms < 1000 && !existsSync(`${s.dir}/.lock`), show({ r, ms }));
}
{
	// a lock file is written whole, then linked into place: a process killed before the link leaves only its
	// .lock.<pid>.tmp, which neither blocks nor stays
	const s = fresh();
	mkdirSync(s.dir, { recursive: true });
	const dead = deadPid();
	writeFileSync(`${s.dir}/.lock.${dead}.tmp`, JSON.stringify({ pid: dead, host: "h", token: "t" }));
	writeFileSync(`${s.dir}/.lock.break.${dead}.tmp`, JSON.stringify({ pid: dead, host: "h", token: "t" }));
	const t0 = performance.now();
	const r = await s.commit({ state: {}, events: [{ type: "x" }], at: "2026-12-10T09:00:00.000Z" });
	const ms = performance.now() - t0;
	const left = readdirSync(s.dir).filter((f) => f.startsWith(".lock"));
	check("a lock's tmp file left by a dead process: the commit does not wait, and removes it", r.ok && ms < 1000 && left.length === 0, show({ r, ms, left }));
}
{
	// while four processes commit 150 times each, the .lock this process reads is never empty
	const dir = `${T}/never-empty`;
	mkdirSync(dir, { recursive: true });
	const worker = `
const { FileStore } = await import(${show(STORE_TS)});
const s = new FileStore(${show(dir)});
for (let i = 0; i < 150; i++) await s.commit({ state: {}, events: [{ type: "w" }], at: "2026-12-10T09:00:00.000Z" });`;
	const runs = Array.from({ length: 4 }, () => spawn(process.execPath, ["--input-type=module", "-e", worker], { stdio: "inherit" }));
	let done = 0;
	const codes = runs.map(
		(p) =>
			new Promise((r) =>
				p.on("exit", (c) => {
					done++;
					r(c);
				}),
			),
	);
	const seen = { reads: 0, empty: 0 };
	while (done < runs.length) {
		try {
			if (readFileSync(`${dir}/.lock`, "utf8") === "") seen.empty++;
			seen.reads++;
		} catch {
			// no lock right now
		}
		await new Promise((r) => setImmediate(r));
	}
	const c = await Promise.all(codes);
	check("four processes commit 600 times: the .lock is never seen empty", c.every((x) => x === 0) && seen.reads > 0 && seen.empty === 0, show({ c, seen }));
}
{
	// .lock.break: two processes find the same dead owner's lock. Both are held in beforeBreak, the moment
	// just before removing it, for up to 500 ms, waiting for the other; the later one waits until the
	// earlier one holds the new lock. With .lock.break only one of them ever gets there, so nobody waits for
	// it and no two hold the lock at once. Without it both get there and the later one removes the new lock.
	const rounds = [];
	for (let round = 0; round < 3; round++) {
		const dir = `${T}/break-${round}`;
		const sync = `${dir}-sync`;
		mkdirSync(sync, { recursive: true });
		const h = holder(dir);
		await h.held;
		h.p.kill("SIGKILL");
		await h.exited;
		const startAt = Date.now() + 400;
		const worker = `
const { openSync, closeSync, readdirSync, readFileSync, unlinkSync, writeFileSync } = await import("node:fs");
const { FileStore } = await import(${show(STORE_TS)});
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const dead = ${h.p.pid};
const beforeBreak = () => {
	writeFileSync(${show(sync)} + "/at-" + process.pid, "");
	const end = Date.now() + 500;
	let other;
	while (!other && Date.now() < end) {
		other = readdirSync(${show(sync)}).map((f) => Number(f.slice(3))).find((p) => p !== process.pid);
		if (!other) pause(2);
	}
	if (other && process.pid > other) {
		// the later one: wait until the earlier one holds the lock again
		while (Date.now() < end) {
			try {
				if (JSON.parse(readFileSync(${show(dir)} + "/.lock", "utf8")).pid !== dead) break;
			} catch {}
			pause(2);
		}
	}
};
const s = new FileStore(${show(dir)}, { beforeBreak });
while (Date.now() < ${startAt}) {}
await s.withLock(() => {
	try {
		closeSync(openSync(${show(sync)} + "/held", "wx"));
	} catch {
		process.stdout.write("both\\n");
		return;
	}
	pause(150);
	unlinkSync(${show(sync)} + "/held");
});`;
		const runs = Array.from({ length: 2 }, () => spawn(process.execPath, ["--input-type=module", "-e", worker], { stdio: ["ignore", "pipe", "inherit"] }));
		let out = "";
		for (const p of runs) p.stdout.on("data", (d) => (out += d));
		const codes = await Promise.all(runs.map((p) => new Promise((r) => p.on("exit", r))));
		rounds.push({ codes, both: out.includes("both"), arrived: readdirSync(sync).filter((f) => f.startsWith("at-")).length });
	}
	check(
		".lock.break: two processes held at the moment of removing the same dead lock, three times: only one ever gets there, never both hold it",
		rounds.every((x) => x.codes.every((c) => c === 0) && !x.both && x.arrived === 1),
		show(rounds),
	);
}
{
	// state.json.<pid>.tmp left by commits that were killed
	const s = fresh();
	await s.commit({ state: { v: 1 }, events: [], at: "2026-12-09T09:00:00.000Z" });
	const dead = deadPid();
	const alive = holder(`${T}/alive-${n}`);
	await alive.held;
	const tmp = (pid) => `${s.dir}/state.json.${pid}.tmp`;
	for (const pid of [dead, process.pid, alive.p.pid]) writeFileSync(tmp(pid), "{ half");
	await s.load();
	const afterLoad = [dead, process.pid, alive.p.pid].map((pid) => existsSync(tmp(pid)));
	writeFileSync(tmp(dead), "{ half");
	await s.commit({ state: { v: 2 }, events: [], at: "2026-12-09T09:00:01.000Z" });
	const afterCommit = readdirSync(s.dir).filter((f) => f.endsWith(".tmp"));
	alive.p.kill("SIGKILL");
	await alive.exited;
	check(
		"leftover .tmp files: load removes those of dead processes (not of one that is alive), commit removes them all",
		show(afterLoad) === show([false, false, true]) && afterCommit.length === 0 && (await s.load()).state.v === 2,
		show({ afterLoad, afterCommit }),
	);
}

// ---- readEvents a chunk at a time -------------------------------------------------------------------------
{
	const small = new FileStore(`${T}/chunks`, { chunkBytes: 16 });
	const lines = [];
	for (let i = 1; i <= 60; i++) {
		const r = await small.commit({ state: { i }, events: [{ type: "e", text: "字".repeat(i % 7) + "x".repeat((i * 13) % 50) }], at: "2026-12-09T09:00:00.000Z" });
		lines.push(JSON.stringify(r.events[0]));
	}
	const longest = Math.max(...lines.map((l) => Buffer.byteLength(l) + 1));
	const whole = readFileSync(`${small.dir}/events.jsonl`, "utf8");
	const all = await small.readEvents(0);
	const held = small.readStats.held;
	check(
		"readEvents with 16-byte chunks: the same events, lines split across chunks put back together, never more than a line and a chunk held",
		show(all) === show(whole.split("\n").filter(Boolean).map((l) => JSON.parse(l))) && all.length === 60 && held <= longest + 16 && held < whole.length / 10,
		show({ held, longest, size: whole.length }),
	);
	const firstTen = await small.readEvents(0, 10);
	const nextTen = await small.readEvents(10, 10);
	const read = small.readStats.bytes;
	const tenBytes = lines.slice(10, 20).reduce((a, l) => a + Buffer.byteLength(l) + 1, 0);
	check(
		"readEvents goes on from where the last call stopped: the next ten read only their own bytes",
		show(firstTen.map((e) => e.seq)) === show([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]) && show(nextTen.map((e) => e.seq)) === show([11, 12, 13, 14, 15, 16, 17, 18, 19, 20]) && read >= tenBytes && read < tenBytes + 16,
		show({ read, tenBytes }),
	);
	await small.readEvents(0);
	await small.commit({ state: {}, events: [{ type: "new1" }, { type: "new2" }], at: "2026-12-09T09:00:01.000Z" });
	const fresh2 = await small.readEvents(60);
	check(
		"after new commits, readEvents(last seen) reads only the new events",
		show(fresh2.map((e) => e.type)) === show(["new1", "new2"]) && small.readStats.bytes === Buffer.byteLength(readFileSync(`${small.dir}/events.jsonl`, "utf8")) - Buffer.byteLength(whole),
		show({ bytes: small.readStats.bytes }),
	);
	const other = new FileStore(small.dir);
	check(
		"another store on the same files (no cursor yet) reads the same, and an earlier seq starts over",
		show((await other.readEvents(58)).map((e) => e.seq)) === show([59, 60, 61, 62]) && show((await small.readEvents(3, 2)).map((e) => e.seq)) === show([4, 5]),
	);
}
{
	// a 40 MB events.jsonl: read with the default chunk size, never held whole
	const dir = `${T}/big`;
	mkdirSync(dir, { recursive: true });
	const pad = "p".repeat(1000);
	const count = 40_000;
	const parts = [];
	for (let i = 1; i <= count; i++) parts.push(`${JSON.stringify({ seq: i, ts: "2026-12-09T09:00:00.000Z", type: "big", pad })}\n`);
	const text = parts.join("");
	writeFileSync(`${dir}/events.jsonl`, text);
	writeFileSync(`${dir}/state.json`, JSON.stringify({ rev: 1, seq: count, bytes: Buffer.byteLength(text), state: {} }));
	const big = new FileStore(dir);
	const tail = await big.readEvents(count - 2);
	const held = big.readStats.held;
	const read = big.readStats.bytes;
	const allCount = (await big.readEvents(0)).length;
	check(
		"a 40 MB event file: readEvents reads it in 64 KiB chunks, holding at most a chunk and a line",
		show(tail.map((e) => e.seq)) === show([count - 1, count]) && read === Buffer.byteLength(text) && held <= 64 * 1024 + 1100 && big.readStats.held <= 64 * 1024 + 1100 && allCount === count,
		show({ held, read, allCount }),
	);
}

// ---- confirmVia ----------------------------------------------------------------------------------------
/** A pi ctx whose confirm answers `answer` and remembers what it showed (and the open asks at that moment). */
function fakeCtx(answer, store, hasUI = true) {
	const shown = [];
	return {
		shown,
		hasUI,
		ui: {
			confirm: async (title, message, opts) => {
				shown.push({ title, message, opts, open: store ? (await pendingAsks({ store })).map((a) => a.title) : [] });
				return answer;
			},
		},
	};
}
const answered = async (store) => (await store.readEvents(0)).filter((e) => e.type === "confirm.answered");

{
	const store = fresh();
	const ctx = fakeCtx(true, store);
	const r = await confirmVia(ctx, "開 staging PR", "shop add-cart", { kind: "approve_gate_cmds", subject: { project: "shop", req: "add-cart" }, dialog: { blockedKind: "permission" }, store });
	const ans = await answered(store);
	check(
		"confirmVia, the person agrees: the ask is recorded before it is shown, then answered by the person",
		r.ok === true && r.shown === true && typeof r.askId === "string" && ctx.shown.length === 1 && show(ctx.shown[0].open) === show(["開 staging PR"]) &&
			ctx.shown[0].title === "開 staging PR" && ctx.shown[0].message === "shop add-cart" && show(ctx.shown[0].opts) === show({ blockedKind: "permission" }) &&
			ans.length === 1 && ans[0].id === r.askId && ans[0].choice === APPROVE && show(ans[0].by) === show({ kind: "person" }),
		show({ r, shown: ctx.shown, ans }),
	);
	const asked = (await store.readEvents(0)).find((e) => e.type === "confirm.asked");
	check(
		"the recorded ask: its kind, subject and the two choices",
		asked?.kind === "approve_gate_cmds" && show(asked.subject) === show({ project: "shop", req: "add-cart" }) && show(asked.choices.map((c) => c.id)) === show([APPROVE, DENY]),
		show(asked),
	);
	check("an answered ask is no longer pending, and waits for no one", (await pendingAsks({ store })).length === 0 && awaitingCount((await store.load()).state) === 0);
}
{
	const store = fresh();
	const ctx = fakeCtx(false, store);
	const r = await confirmVia(ctx, "殺掉需求", "shop old", { kind: "kill", store });
	const ans = await answered(store);
	check(
		"confirmVia, the person refuses: ok false, answered deny by the person",
		r.ok === false && r.shown === true && ctx.shown.length === 1 && ans.length === 1 && ans[0].choice === DENY && ans[0].by.kind === "person" && (await pendingAsks({ store })).length === 0,
		show({ r, ans }),
	);
}

const WAIT_DIR = `${T}/waiting`;
{
	const store = new FileStore(WAIT_DIR);
	process.env.PI_ATRIUM_TEST_CLOCK = "2026-12-08T09:00:00.000Z";
	const ctx = fakeCtx(true, store, false);
	const r = await confirmVia(ctx, "核准閘門指令", "$ npm test", { store });
	const evs = await store.readEvents(0);
	check(
		"confirmVia without a UI: nothing shown, nothing decided, the ask stays open",
		r.ok === false && r.shown === false && typeof r.askId === "string" && ctx.shown.length === 0 && show((await pendingAsks({ store })).map((a) => a.id)) === show([r.askId]),
		show({ r, evs }),
	);
	check(
		"the waiting ask counts as waiting (awaiting.changed, counted for the reminder)",
		awaitingCount((await store.load()).state) === 1 && evs.some((e) => e.type === "awaiting.changed" && e.count === 1),
		show(evs),
	);
	// a month later, another confirm: the first ask is still there, never expired or refused
	process.env.PI_ATRIUM_TEST_CLOCK = "2027-01-08T09:00:00.000Z";
	await confirmVia(fakeCtx(true, store), "另一個確認", "", { store });
	const later = await store.readEvents(0);
	check(
		"it waits with no deadline: a month on it is still open, and nothing withdrew or answered it",
		(await pendingAsks({ store })).some((a) => a.id === r.askId) && !later.some((e) => (e.type === "confirm.withdrawn" || e.type === "confirm.answered") && e.id === r.askId),
		show(later.map((e) => e.type)),
	);
	delete process.env.PI_ATRIUM_TEST_CLOCK;
}
{
	// a new pi process (after a restart) lists what is still open, oldest first, with what to show again
	const out = spawnSync(
		process.execPath,
		[
			"--input-type=module",
			"-e",
			`const { FileStore } = await import(${show(STORE_TS)}); const { pendingAsks } = await import(${show(BRIDGE_TS)});
console.log(JSON.stringify((await pendingAsks({ store: new FileStore(${show(WAIT_DIR)}) })).map((a) => [a.title, a.detail, a.choices.map((c) => c.id)])));`,
		],
		{ encoding: "utf8" },
	);
	check(
		"after a restart: the unanswered ask is listed with its title, detail and choices",
		out.status === 0 && out.stdout.trim() === show([["核准閘門指令", "$ npm test", [APPROVE, DENY]]]),
		`${out.status} ${out.stdout} ${out.stderr}`,
	);
}

{
	// the store cannot be written (its directory is a file): the confirm is shown and decides as before
	const blocked = `${T}/not-a-dir`;
	writeFileSync(blocked, "");
	const ctx = fakeCtx(true);
	const r = await confirmVia(ctx, "開 prod PR", "x", { store: new FileStore(blocked) });
	const errs = ledger().filter((l) => l.type === "flow-ask-error");
	check(
		"the store fails: the confirm is still shown, its answer still counts, the failure is in the ledger",
		r.ok === true && r.shown === true && r.askId === undefined && ctx.shown.length === 1 && errs.length >= 1 && errs[0].command === "ask.open",
		show({ r, errs }),
	);
	const throwing = { load: async () => ({ state: undefined, rev: 0 }), commit: async () => { throw new Error("disk full"); }, readEvents: async () => [], lastSeq: async () => 0 };
	const ctx2 = fakeCtx(true, undefined, false);
	const r2 = await confirmVia(ctx2, "x", "y", { store: throwing });
	const ctx3 = fakeCtx(false);
	const r3 = await confirmVia(ctx3, "x", "y", { store: throwing });
	check(
		"a commit that throws: no UI still waits, a refusal still refuses, and the error says why",
		r2.shown === false && r3.ok === false && r3.shown === true && ctx3.shown.length === 1 && ledger().some((l) => l.type === "flow-ask-error" && l.error === "disk full"),
		show({ r2, r3 }),
	);
}
{
	// without a store given: the one under PI_ATRIUM_DATA
	const r = await confirmVia(fakeCtx(true), "預設位置", "", {});
	const s = new FileStore(`${DATA}/flow`);
	check("confirmVia's own store is <PI_ATRIUM_DATA>/flow", r.ok && existsSync(`${DATA}/flow/state.json`) && (await answered(s)).some((e) => e.id === r.askId), show(r));
}

// ---- engine mode: the wait for the store's answer, its source, one ask per thing, orphans (S4b b4) ---------
{
	const { askOwnersDir, ENGINE_DECISION, withdrawOrphanAsks } = await import("../extensions/lib/ask-bridge.ts");
	const { initialState, step } = await import("../packages/provenflow/src/step.ts");
	/** Another process (atrium through the engine interface, or a forger) answers in the store. */
	const answerIn = async (store, id, choice, by = { kind: "person" }) => {
		const { state, rev } = await store.load();
		const now = new Date().toISOString();
		const out = step(state ?? initialState(), { type: "ask.answer", at: now, by, cmdId: `c-${Math.random()}`, payload: { id, choice } }, { now, newId: (p) => `${p}-x` });
		return out.reply.ok && (await store.commit({ state: out.state, events: out.events, at: now, expectRev: rev })).ok;
	};
	const { recordDecision } = await import("../extensions/lib/engine-decisions.ts");
	/** atrium's answer through the engine interface leaves its source in <DATA>/engine-decisions. */
	const decided = (askId, choice) => recordDecision({ askId, choice, fingerprint: "00000000" });
	/** A record in the ledger only, as an agent in the sandbox can write it: not a source. */
	const ledgered = (askId, choice) => appendFileSync(`${DATA}/ledger/${new Date().toISOString().slice(0, 7)}.jsonl`, `${show({ ts: new Date().toISOString(), type: ENGINE_DECISION, source: "atrium", askId, choice })}\n`);
	const tick = (ms = 120) => new Promise((r) => setTimeout(r, ms));
	/** A wait that never ends is a failure, not a stuck test: { timeout: true } after 5 s. */
	const within = (p, ms = 5000) => Promise.race([p, tick(ms).then(() => ({ timeout: true }))]);
	const settled = (p) => Promise.race([p.then(() => true), tick(0).then(() => false)]);
	const openOf = async (store) => (await pendingAsks({ store })).map((a) => a.id);
	const events = async (store, type) => (await store.readEvents(0)).filter((e) => e.type === type);
	const owners = () => (existsSync(askOwnersDir()) ? readdirSync(askOwnersDir()) : []);
	const OPTS = { kind: "kill", subject: { project: "shop", req: "r1" }, pollMs: 20 };
	// without engine mode nothing reads or writes the engine's sources: the dialog decides, as before
	{
		const store = fresh();
		const r = await confirmVia(fakeCtx(true, store), "非引擎模式", "dialog", { store });
		check(
			"not engine mode: the dialog's answer is taken (ask-dialog in the ledger), the store is not waited on, engine-decisions never written",
			r.ok === true && r.shown === true && r.via === undefined && ledger().some((e) => e.type === "ask-dialog" && e.askId === r.askId) && !existsSync(`${DATA}/engine-decisions`),
			show(r),
		);
	}
	process.env.PI_ATRIUM_ENGINE = "1";

	// 1. no UI: it waits until the answer is in the store, with its source
	{
		const store = fresh();
		const p = confirmVia(fakeCtx(true, store, false), "停掉 r1", "shop r1", { ...OPTS, store });
		await tick();
		const [id] = await openOf(store);
		const waiting = !(await settled(p)) && owners().includes(`${id}.${process.pid}`);
		decided(id, APPROVE);
		await answerIn(store, id, APPROVE);
		const r = await within(p);
		check(
			"engine mode, no UI: confirmVia waits (no return, its owner file) until the store has the answer, then passes it",
			waiting && r.ok === true && r.via === "store" && r.askId === id && !owners().some((f) => f.startsWith(id)),
			show({ waiting, r, owners: owners() }),
		);
		const p2 = confirmVia(fakeCtx(true, store, false), "停掉 r1", "shop r1 again", { ...OPTS, store });
		await tick();
		const [id2] = await openOf(store);
		decided(id2, APPROVE); // a source that says approve, an answer that says deny: not the same decision
		await answerIn(store, id2, DENY);
		const r2 = await within(p2);
		check("engine mode: a source for another choice is no source (the store's deny is not taken as anything)", r2.ok === false && r2.via === undefined && r2.ended === "unverified", show(r2));
		const p3 = confirmVia(fakeCtx(true, store, false), "停掉 r1", "shop r1 third", { ...OPTS, store });
		await tick();
		const [id3] = await openOf(store);
		decided(id3, DENY);
		await answerIn(store, id3, DENY);
		const r3 = await within(p3);
		check("engine mode: a deny with its source is a deny", r3.ok === false && r3.via === "store" && r3.ended === undefined, show(r3));
	}

	// 2. a forged answer by the person, with no source: not passed, unverified-answer in the ledger
	{
		const store = fresh();
		const p = confirmVia(fakeCtx(true, store, false), "停掉 r2", "shop r2", { ...OPTS, store });
		await tick();
		const [id] = await openOf(store);
		await answerIn(store, id, APPROVE);
		const r = await within(p);
		const l = ledger().filter((e) => e.type === "unverified-answer" && e.askId === id);
		check(
			"engine mode: a person's approve in the store with no source (no dialog here, no engine-decision) is not passed; ledger unverified-answer",
			r.ok === false && r.ended === "unverified" && l.length === 1 && l[0].choice === APPROVE && show(l[0].by) === show({ kind: "person" }),
			show({ r, l }),
		);
	}

	// 2b. forged with what the sandbox lets an agent write: an engine-decision in the ledger, a host's answer under a policy
	{
		const store = fresh();
		const p = confirmVia(fakeCtx(true, store, false), "停掉 r2b", "shop r2b", { ...OPTS, store });
		await tick();
		const [id] = await openOf(store);
		ledgered(id, APPROVE);
		await answerIn(store, id, APPROVE);
		const r = await within(p);
		check(
			"engine mode: an approve in the store whose source is in the ledger only (engine-decision, not engine-decisions) is not passed; unverified-answer",
			r.ok === false && r.ended === "unverified" && ledger().some((e) => e.type === "unverified-answer" && e.askId === id),
			show(r),
		);
		const p2 = confirmVia(fakeCtx(true, store, false), "開 staging PR", "shop r2b pr", { kind: "open_pr", subject: { project: "shop", req: "r2b" }, autoPolicies: ["auto-staging-pr"], pollMs: 20, store });
		await tick();
		const [id2] = await openOf(store);
		const { state, rev } = await store.load();
		const now = new Date().toISOString();
		const out = step(state, { type: "ask.autoAnswer", at: now, by: { kind: "host", name: "pi-atrium" }, cmdId: "c-forged-policy", payload: { id: id2, choice: APPROVE, policy: "auto-staging-pr" } }, { now, newId: (x) => `${x}-x` });
		const committed = out.reply.ok && (await store.commit({ state: out.state, events: out.events, at: now, expectRev: rev })).ok;
		const r2 = await within(p2);
		check(
			"engine mode: a host's approve under a policy in the store, when this call did not say the policy holds, is not passed; unverified-answer",
			committed && r2.ok === false && r2.ended === "unverified" && ledger().some((e) => e.type === "unverified-answer" && e.askId === id2),
			show({ committed, r2 }),
		);
		const decisions = `${DATA}/engine-decisions`;
		const mode = (f) => (statSync(f).mode & 0o777).toString(8);
		check("engine-decisions: the folder 0700, decisions.jsonl 0600, one line per source", mode(decisions) === "700" && mode(`${decisions}/decisions.jsonl`) === "600" && readFileSync(`${decisions}/decisions.jsonl`, "utf8").trim().split("\n").length === 3);
		// kept as the token's hash is (engine-auth's P4): not so, nothing is written and nothing counts
		const { decisionsProblem, sources } = await import("../extensions/lib/engine-decisions.ts");
		const file = `${decisions}/decisions.jsonl`;
		const before = readFileSync(file, "utf8");
		const tries = [];
		const attempt = (name, spoil, undo) => {
			spoil();
			let threw = false;
			try {
				recordDecision({ askId: "p4", choice: APPROVE, fingerprint: "00000000" });
			} catch {
				threw = true;
			}
			tries.push({ name, problem: decisionsProblem(), threw, none: sources().size === 0 });
			undo();
		};
		attempt("file 0644", () => chmodSync(file, 0o644), () => chmodSync(file, 0o600));
		attempt("folder 0755", () => chmodSync(decisions, 0o755), () => chmodSync(decisions, 0o700));
		attempt("a second link", () => linkSync(file, `${T}/second`), () => rmSync(`${T}/second`));
		attempt("the file a symlink", () => { renameSync(file, `${T}/real.jsonl`); symlinkSync(`${T}/real.jsonl`, file); }, () => { rmSync(file); renameSync(`${T}/real.jsonl`, file); });
		attempt("the folder a symlink", () => { renameSync(decisions, `${T}/real-dir`); symlinkSync(`${T}/real-dir`, decisions); }, () => { unlinkSync(decisions); renameSync(`${T}/real-dir`, decisions); });
		check(
			"engine-decisions not as kept (0644, 0755, a second link, a symlinked file or folder): nothing written, no source counts, the reason given; as before once restored",
			tries.every((t) => t.problem && t.threw && t.none) && readFileSync(file, "utf8") === before && decisionsProblem() === undefined && sources().size > 0,
			show(tries),
		);
	}

	// 3. the tool's signal: the ask is withdrawn (cancelled)
	{
		const store = fresh();
		const ac = new AbortController();
		const p = confirmVia(fakeCtx(true, store, false), "停掉 r3", "shop r3", { ...OPTS, store, signal: ac.signal });
		await tick();
		const [id] = await openOf(store);
		ac.abort();
		const r = await within(p);
		const w = await events(store, "confirm.withdrawn");
		check(
			"engine mode: the signal aborts, the ask is withdrawn as cancelled, nothing passed, the owner file gone",
			r.ok === false && r.ended === "cancelled" && w.length === 1 && w[0].id === id && w[0].reason === "cancelled" && !(await openOf(store)).length && !owners().some((f) => f.startsWith(id)),
			show({ r, w }),
		);
		const ctxSignal = new AbortController();
		const p2 = confirmVia({ ...fakeCtx(true, store, false), signal: ctxSignal.signal }, "停掉 r3", "shop r3", { ...OPTS, store });
		await tick();
		ctxSignal.abort();
		const r2 = await within(p2);
		check("engine mode: with no signal given, ctx.signal (the tool's) is the one", r2.ended === "cancelled" && (await events(store, "confirm.withdrawn")).length === 2, show(r2));
	}

	// 4. with a UI: the dialog and the store at once
	{
		const store = fresh();
		let dismissed = false;
		const waitingDialog = {
			hasUI: true,
			ui: { confirm: (_t, _m, o) => new Promise((done) => o.signal.addEventListener("abort", () => ((dismissed = true), done(false)))) },
		};
		const p = confirmVia(waitingDialog, "停掉 r4", "shop r4", { ...OPTS, store });
		await tick();
		const [id] = await openOf(store);
		decided(id, APPROVE);
		await answerIn(store, id, APPROVE);
		const r = await within(p);
		check(
			"engine mode with a UI: the store answers first, the dialog is dismissed (its signal), its false is not taken, one answer only",
			r.ok === true && r.via === "store" && dismissed && (await answered(store)).length === 1,
			show({ r, dismissed }),
		);
		const ctx = fakeCtx(true, store);
		const r2 = await confirmVia(ctx, "停掉 r4", "shop r4 again", { ...OPTS, store });
		const ans = (await answered(store)).filter((e) => e.id === r2.askId);
		check(
			"engine mode with a UI: the dialog answers first, recorded as the person's as before",
			r2.ok === true && r2.shown === true && r2.via === "dialog" && ctx.shown.length === 1 && ans.length === 1 && show(ans[0].by) === show({ kind: "person" }),
			show({ r2, ans }),
		);
	}

	// 5. one ask per thing: the same again waits on the same ask; another detail supersedes it
	{
		const store = fresh();
		const ac = new AbortController();
		const p1 = confirmVia(fakeCtx(true, store, false), "停掉 r5", "shop r5", { ...OPTS, store, signal: ac.signal });
		const p2 = (await tick(), confirmVia(fakeCtx(true, store, false), "停掉 r5", "shop r5", { ...OPTS, store, signal: ac.signal }));
		await tick();
		const asked = await events(store, "confirm.asked");
		const [id] = await openOf(store);
		decided(id, APPROVE);
		await answerIn(store, id, APPROVE);
		const [r1, r2] = await within(Promise.all([p1, p2]), 5000).then((r) => (Array.isArray(r) ? r : [r, r]));
		check(
			"the same kind, subject, title and detail while one is open: one ask, both calls wait on it and take its answer",
			asked.length === 1 && r1.askId === id && r2.askId === id && r1.ok && r2.ok,
			show({ asked: asked.length, r1, r2 }),
		);
		const q1 = confirmVia(fakeCtx(true, store, false), "停掉 r5", "shop r5 v1", { ...OPTS, store });
		await tick();
		const [old] = await openOf(store);
		const q2 = confirmVia(fakeCtx(true, store, false), "停掉 r5", "shop r5 v2", { ...OPTS, store });
		await tick();
		const w = (await events(store, "confirm.withdrawn")).filter((e) => e.id === old);
		const now = await openOf(store);
		const rq1 = await within(q1);
		check(
			"only the detail differs: the old ask is withdrawn as superseded (its waiter ends), a new one opened",
			w.length === 1 && w[0].reason === "superseded" && now.length === 1 && now[0] !== old && rq1.ok === false && rq1.ended === "withdrawn",
			show({ w, now, rq1 }),
		);
		decided(now[0], DENY);
		await answerIn(store, now[0], DENY);
		const rq2 = await within(q2);
		check("...and the new ask takes its answer", rq2.ok === false && rq2.via === "store" && rq2.askId === now[0], show(rq2));
		const other = await confirmVia(fakeCtx(true, store, false), "停掉 r6", "shop r5 v2", { ...OPTS, subject: { project: "shop", req: "r6" }, store, signal: AbortSignal.abort() });
		check("another subject is another ask (not reused, nothing superseded)", other.askId !== now[0] && (await events(store, "confirm.withdrawn")).every((e) => e.id !== now[0]), show(other));
	}

	// 6. after a restart: open asks whose every waiter is gone are withdrawn (cancelled)
	{
		const store = fresh();
		const dead = spawnSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"], { encoding: "utf8" });
		const deadPid = Number(dead.stdout);
		const p = (await import("node:path")).join;
		const left = [];
		for (const t of ["孤兒", "還有人等", "沒登記"]) {
			const ac = new AbortController();
			const pr = confirmVia(fakeCtx(true, store, false), t, t, { ...OPTS, store, signal: ac.signal });
			await tick();
			left.push((await openOf(store)).find((id) => !left.includes(id)));
			// leave the ask open as a killed pi would: no withdraw, only its owner file
			const s = await store.load();
			ac.abort();
			await within(pr);
			await store.commit({ state: s.state, events: [], at: new Date().toISOString(), expectRev: (await store.load()).rev });
		}
		const [orphan, live, none] = left;
		mkdirSync(askOwnersDir(), { recursive: true });
		writeFileSync(p(askOwnersDir(), `${orphan}.${deadPid}`), "x\n");
		writeFileSync(p(askOwnersDir(), `${live}.${deadPid}`), "x\n");
		writeFileSync(p(askOwnersDir(), `${live}.${process.pid}`), "x\n");
		const before = await openOf(store);
		const seq = await store.lastSeq();
		const done = await withdrawOrphanAsks({ store });
		const w = (await store.readEvents(seq)).filter((e) => e.type === "confirm.withdrawn");
		check(
			"withdrawOrphanAsks: an open ask whose owner process is gone is withdrawn (cancelled), its file removed; one a live process waits on, or with no owner file, stays",
			before.length === 3 && show(done) === show([orphan]) && w.length === 1 && w[0].reason === "cancelled" && show((await openOf(store)).sort()) === show([live, none].sort()) &&
				!owners().includes(`${orphan}.${deadPid}`) && owners().includes(`${live}.${process.pid}`) && ledger().some((e) => e.type === "orphan-asks" && show(e.withdrawn) === show([orphan])),
			show({ before, done, open: await openOf(store), owners: owners() }),
		);
		rmSync(askOwnersDir(), { recursive: true, force: true });
	}
	delete process.env.PI_ATRIUM_ENGINE;

	// 7. without engine mode: no UI returns at once as before, and the same ask is not opened twice
	{
		const store = fresh();
		const a = await confirmVia(fakeCtx(true, store, false), "停掉 r7", "shop r7", { ...OPTS, store });
		const b = await confirmVia(fakeCtx(true, store, false), "停掉 r7", "shop r7", { ...OPTS, store });
		check(
			"not engine mode, no UI: returns at once (shown false), the second call reuses the open ask, no owner file",
			a.shown === false && a.ok === false && b.askId === a.askId && (await events(store, "confirm.asked")).length === 1 && !owners().length,
			show({ a, b }),
		);
	}
}

process.exit(failures ? 1 : 0);

// The host's side of provenflow: the file store (extensions/lib/flow-store.ts) and confirmVia
// (extensions/lib/ask-bridge.ts). No confirm in pi-atrium uses them yet: this checks the pieces alone.
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

process.exit(failures ? 1 : 0);

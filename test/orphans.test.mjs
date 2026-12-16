// test/run.sh leaves nothing behind (no orphans): a small run.sh (PIKIT_RUN_LANES, two lanes that each leave a
// child, a shell ignoring TERM and a sleep behind, test/fixtures/orphan-lane.test.mjs), once those run:
//   1. sent TERM: the lanes' processes are gone within 3 s, and then nothing of it is left at all, in its own
//      process group or the lanes';
//   2. the one that started it killed (as `perl -e 'alarm …'` kills npm): the same.
// Waited for as events (looked at every 100 ms), not a fixed time: run.sh ends the groups first, then removes
// its work folder, which on a busy Mac can take longer than any fixed wait.
// Only the processes this test started are looked at and signalled: run.sh in a group of its own (detached).
import "./no-real-remote.mjs";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const T = `${process.env.PIKIT_TEST_TMP}/orphans`;
rmSync(T, { recursive: true, force: true });

let failures = 0;
const check = (name, cond, extra = "") => {
	console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : `  ${extra}`}`);
	if (!cond) failures++;
};
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
/** Every process: pid, parent, group. */
function table() {
	const out = spawnSync("ps", ["-A", "-o", "pid=,ppid=,pgid=,command="], { encoding: "utf8" }).stdout;
	return out
		.split("\n")
		.filter((l) => l.trim())
		.map((l) => {
			const [pid, ppid, pgid, ...cmd] = l.trim().split(/\s+/);
			return { pid: Number(pid), ppid: Number(ppid), pgid: Number(pgid), cmd: cmd.join(" ") };
		});
}
/** `root` and everything under it, and the groups they are in. */
function tree(root) {
	const all = table();
	const pids = new Set([root]);
	for (let grew = true; grew; ) {
		grew = false;
		for (const p of all) if (pids.has(p.ppid) && !pids.has(p.pid)) (pids.add(p.pid), (grew = true));
	}
	const procs = all.filter((p) => pids.has(p.pid));
	return { pids, pgids: new Set(procs.map((p) => p.pgid)), procs };
}
/** Start the small run.sh (under `wrap`, if given) in a group of its own; resolves once both lanes' processes run. */
async function start(name, wrap) {
	const ready = `${T}/${name}`;
	mkdirSync(ready, { recursive: true });
	const env = { ...process.env, PIKIT_RUN_LANES: "fixtures/orphan-lane;fixtures/orphan-lane2", PIKIT_ORPHAN_READY: ready };
	const cmd = wrap ? ["/bin/sh", ["-c", "bash test/run.sh; echo after"]] : ["bash", ["test/run.sh"]];
	const p = spawn(cmd[0], cmd[1], { cwd: ROOT, env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
	let out = "";
	p.stdout.on("data", (d) => (out += d));
	p.stderr.on("data", (d) => (out += d));
	const exited = new Promise((ok) => p.on("exit", (code, signal) => ok({ code, signal })));
	// the event: both lanes say their processes run (a file each), or run.sh ends early
	let ended = false;
	exited.then(() => (ended = true));
	const files = () => (existsSync(ready) ? readdirSync(ready).filter((f) => !f.endsWith(".part")) : []);
	while (!ended && files().length < 2) await sleep(50);
	// the work folder this run.sh made: each lane names the PIKIT_TEST_TMP it got ($WORK/tmp)
	const works = new Set(files().map((f) => dirname(readFileSync(`${ready}/${f}`, "utf8"))));
	return { p, exited, out: () => out, ended, works };
}
function stillThere(before) {
	return table().filter((p) => before.pids.has(p.pid) || before.pgids.has(p.pgid));
}
/** Look every 100 ms until `left()` is empty or `ms` have passed; how long it took (or undefined) and what is left. */
async function gone(left, ms) {
	const t0 = Date.now();
	for (;;) {
		const now = left();
		if (now.length === 0) return { ms: Date.now() - t0, left: now };
		if (Date.now() - t0 > ms) return { ms: undefined, left: now };
		await sleep(100);
	}
}
/** The lanes' processes (their groups, not run.sh's own): the children, the shells ignoring TERM, the sleeps. */
const laneProcs = (before, runPgid) => () => stillThere(before).filter((p) => p.pgid !== runPgid);

// 1. TERM to run.sh
// Its work folder is the one its lanes name, not "any new .test-work-* in the checkout": a test in another lane
// (env-isolation) runs a run.sh of its own in the same checkout, whose folder may come and go meanwhile.
{
	const r = await start("term");
	const [work] = r.works;
	const workThere = r.works.size === 1 && existsSync(work) && realpathSync(dirname(work)) === realpathSync(ROOT) && basename(work).startsWith(".test-work-");
	const before = tree(r.p.pid);
	const lanes = [...before.pgids].filter((g) => g !== r.p.pid);
	const ignoring = before.procs.filter((p) => p.cmd.startsWith("/bin/sh -c trap '' TERM"));
	process.kill(r.p.pid, "SIGTERM");
	const lanesGone = await gone(laneProcs(before, r.p.pid), 3000);
	const all = await gone(() => stillThere(before), 30_000);
	const how = await r.exited;
	check(
		"TERM to run.sh: the lanes' processes (children, shells that ignore TERM, sleeps) are gone within 3 s",
		!r.ended && lanes.length >= 2 && ignoring.length === 2 && before.pids.size >= 8 && lanesGone.ms !== undefined,
		JSON.stringify({ lanes, ignoring: ignoring.length, size: before.pids.size, lanesGone, out: r.out().slice(-500) }),
	);
	check("TERM to run.sh: then nothing of it is left at all, its own group included", all.ms !== undefined, JSON.stringify({ all, out: r.out().slice(-500) }));
	check("TERM to run.sh: it exits 143, its work folder removed", how.code === 143 && workThere && !existsSync(work), JSON.stringify({ how, works: [...r.works], workThere }));
}

// 2. the one that started it killed (no signal reaches run.sh: it has to notice)
{
	const r = await start("abandoned", true);
	const before = tree(r.p.pid);
	process.kill(r.p.pid, "SIGKILL");
	await r.exited;
	const lanesGone = await gone(laneProcs(before, r.p.pid), 3000);
	const all = await gone(() => stillThere(before), 30_000);
	check(
		"the parent killed (like alarm killing npm): the lanes' processes are gone within 3 s",
		!r.ended && before.pids.size >= 9 && lanesGone.ms !== undefined,
		JSON.stringify({ size: before.pids.size, lanesGone, out: r.out().slice(-500) }),
	);
	check("the parent killed: then run.sh and everything under it are gone", all.ms !== undefined, JSON.stringify({ all, out: r.out().slice(-500) }));
}

process.exit(failures ? 1 : 0);

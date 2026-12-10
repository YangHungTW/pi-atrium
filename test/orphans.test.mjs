// test/run.sh leaves nothing behind (no orphans): a small run.sh (PIKIT_RUN_LANES, two lanes that each leave a
// child, a shell ignoring TERM and a sleep behind, test/fixtures/orphan-lane.test.mjs), once those run:
//   1. sent TERM: 2 s later none of its processes is left, in its own process group or the lanes';
//   2. the one that started it killed (as `perl -e 'alarm …'` kills npm): 2 s later none left either.
// Only the processes this test started are looked at and signalled: run.sh in a group of its own (detached).
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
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
	while (!ended && (!existsSync(ready) || readdirSync(ready).length < 2)) await sleep(50);
	return { p, exited, out: () => out, ended };
}
function stillThere(before) {
	return table().filter((p) => before.pids.has(p.pid) || before.pgids.has(p.pgid));
}

/** run.sh's work folders (.test-work-*) in the checkout: the outer run's own is there too. */
const works = () => new Set(readdirSync(ROOT).filter((f) => f.startsWith(".test-work-")));

// 1. TERM to run.sh
{
	const had = works();
	const r = await start("term");
	const before = tree(r.p.pid);
	const lanes = [...before.pgids].filter((g) => g !== r.p.pid);
	const ignoring = before.procs.filter((p) => p.cmd.startsWith("/bin/sh -c trap '' TERM"));
	process.kill(r.p.pid, "SIGTERM");
	const how = await r.exited;
	await sleep(2000);
	const left = stillThere(before);
	check(
		"TERM to run.sh: 2 s later nothing of it is left, in its group or its lanes' groups (shells that ignore TERM too)",
		!r.ended && lanes.length >= 2 && ignoring.length === 2 && before.pids.size >= 8 && left.length === 0,
		JSON.stringify({ lanes, ignoring: ignoring.length, size: before.pids.size, left, out: r.out().slice(-500) }),
	);
	const newWork = [...works()].filter((f) => !had.has(f));
	check("TERM to run.sh: it exits 143, its work folder removed", how.code === 143 && newWork.length === 0, JSON.stringify({ how, newWork }));
}

// 2. the one that started it killed (no signal reaches run.sh: it has to notice)
{
	const r = await start("abandoned", true);
	const before = tree(r.p.pid);
	process.kill(r.p.pid, "SIGKILL");
	await r.exited;
	await sleep(2000);
	const left = stillThere(before);
	check(
		"the parent killed (like alarm killing npm): 2 s later run.sh and everything under it are gone",
		!r.ended && before.pids.size >= 9 && left.length === 0,
		JSON.stringify({ size: before.pids.size, left, out: r.out().slice(-500) }),
	);
}

process.exit(failures ? 1 : 0);

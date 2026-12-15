// The first time a program runs a newly written executable itself (not `sh file`), macOS (syspolicyd) checks
// it first. On a busy machine that holds the run for up to about 8.5 s, sometimes the second run too; after
// that it starts at once. A fresh checkout, the test HOME and the fake hc, gh and pi the tests write are all
// new: every stall adds 8 s to the run, and a test that gives a fake a few seconds (`pi --version` in
// engine info has 5) fails at random. These run each file until it starts at once, all files together (the
// stalls end together), before anything is timed.
// Every test that imports this also gets the guard against a real remote and a real checkout (they all run git
// or pi sessions; test/no-real-remote.test.mjs checks it).
import "./no-real-remote.mjs";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const QUICK_MS = 150;
const run = (file, env) =>
	new Promise((ok) => {
		const t = Date.now();
		const c = spawn(file, [], { stdio: "ignore", env });
		c.on("error", () => ok(0));
		c.on("close", () => ok(Date.now() - t));
	});
/** Runs `file` until two runs in a row start at once (at most 8 runs). */
async function untilQuick(file, env) {
	for (let i = 0, quick = 0; i < 8 && quick < 2; i++) quick = (await run(file, env)) < QUICK_MS ? quick + 1 : 0;
}

/** Fakes a test has just written: each is a no-op while it runs here, then gets its content back. */
export async function execReady(...files) {
	if (process.platform !== "darwin") return;
	await Promise.all(
		files.map(async (f) => {
			const body = readFileSync(f);
			writeFileSync(f, "#!/bin/sh\nexit 0\n");
			try {
				await untilQuick(f, process.env);
			} finally {
				writeFileSync(f, body);
			}
		}),
	);
}

/**
 * Executables that must stay as they are (the checkout's bin/, the installed copies, node_modules/.bin/pi):
 * run as they are, but bash and node stop before the file's first line (BASH_ENV and --import run first).
 */
export async function execReadyAsIs(...files) {
	if (process.platform !== "darwin") return;
	const dir = mkdtempSync(join(tmpdir(), "exec-ready-"));
	try {
		writeFileSync(join(dir, "exit.sh"), "exit 0\n");
		writeFileSync(join(dir, "exit.mjs"), "process.exit(0);\n");
		const env = { PATH: process.env.PATH, HOME: process.env.HOME, BASH_ENV: join(dir, "exit.sh"), NODE_OPTIONS: `--import=${join(dir, "exit.mjs")}` };
		const runnable = files.filter((f) => /^#!\/usr\/bin\/env (bash|node)$/.test(readFileSync(f, "utf8").split("\n", 1)[0]));
		await Promise.all(runnable.map((f) => untilQuick(f, env)));
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

// test/run.sh: node test/exec-ready.mjs FILE…
if (process.argv[1] === fileURLToPath(import.meta.url)) await execReadyAsIs(...process.argv.slice(2));

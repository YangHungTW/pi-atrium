// The tests' guard against a real remote and a real checkout. On 2026-12-15 a test run with plain node (not
// test/run.sh) had no permission gate (the test HOME had no install), its folder was no repo (req_worktree had
// failed), and the `git push origin HEAD` it scripts found the checkout above it and pushed to GitHub.
//
// Loaded by every test file (imported first thing, or through exec-ready.mjs) and by
// every node process test/run.sh starts (NODE_OPTIONS), so one test file run with plain node is guarded too:
// - git uses local paths and file:// (GIT_ALLOW_PROTOCOL; for a process that gets no environment from here,
//   protocol.allow in the test HOME's .gitconfig): https and the rest fail before any connection. ssh (also
//   git@host:…) runs test/no-real-remote-ssh, which only hands on to a test's own fake ssh in PIKIT_TEST_TMP
//   (sandbox.test.mjs's GIT_SSH attack). A push to a bare repo a test made goes through.
// - git looks for a repo no higher than the folders holding PIKIT_TEST_TMP and PIKIT_TEST_HOME
//   (GIT_CEILING_DIRECTORIES), so a test folder that is no repo never finds the checkout around it.
// - every child process gets both, also one started with an environment of its own (GIT_DIR / GIT_WORK_TREE
//   taken out of it): the bash tool hands on only the variables on its list (extensions/lib/shell-env.ts), so
//   child_process is wrapped here.
// - a test file stops before it starts when PIKIT_TEST_HOME / PIKIT_TEST_TMP are missing, relative or hold the
//   real home; when it makes a pi session (itself or in a helper), also when pi-atrium is not installed in the
//   test HOME or the session's folder is missing or outside PIKIT_TEST_TMP. Both are checked again for each
//   command a session's shell runs, there and in a pi CLI a test starts.
// test/no-real-remote.test.mjs tests all of it.
import childProcess from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { userInfo } from "node:os";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const SELF = fileURLToPath(import.meta.url);
const env = process.env;

const stop = (why) => {
	process.stderr.write(`test/no-real-remote.mjs：${why}，測試停止\n`);
	process.exit(1);
};
const real = (p) => {
	try {
		return realpathSync(p);
	} catch {
		return resolve(p);
	}
};
const inside = (p, dir) => p === dir || p.startsWith(dir.endsWith(sep) ? dir : dir + sep);

/** Why PIKIT_TEST_HOME / PIKIT_TEST_TMP cannot be used, or undefined. */
export function areaProblem(e = env) {
	for (const name of ["PIKIT_TEST_HOME", "PIKIT_TEST_TMP"]) {
		if (!e[name]) return `${name} 沒有設定`;
		if (!isAbsolute(e[name])) return `${name}=${e[name]} 不是絕對路徑`;
		if (inside(real(userInfo().homedir), real(e[name]))) return `${name}=${e[name]} 是真正的家目錄或在它之上`;
	}
	return undefined;
}

/** Why pi-atrium is not installed in the test HOME (settings.json lists no package named pi-atrium), or undefined. */
export function installProblem(home) {
	const agent = join(home, ".pi/agent");
	let packages = [];
	try {
		packages = JSON.parse(readFileSync(join(agent, "settings.json"), "utf8")).packages ?? [];
	} catch {}
	const isAtrium = (p) => {
		try {
			return JSON.parse(readFileSync(join(resolve(agent, typeof p === "string" ? p : p.source), "package.json"), "utf8")).name === "pi-atrium";
		} catch {
			return false;
		}
	};
	return packages.some(isAtrium) ? undefined : `測試 HOME（${home}）沒有安裝 pi-atrium（先跑 install.sh，或用 bash test/run.sh）`;
}

/** Why a pi session may not work in `cwd`, or undefined. */
export function cwdProblem(cwd, e = env) {
	if (!e.PIKIT_TEST_TMP || !isAbsolute(e.PIKIT_TEST_TMP)) return `pi session 在 ${cwd}，但 PIKIT_TEST_TMP 沒有設定`;
	if (!existsSync(cwd)) return `pi session 的資料夾 ${cwd} 不存在`;
	if (!inside(real(cwd), real(e.PIKIT_TEST_TMP))) return `pi session 的資料夾 ${cwd} 不在測試暫存區 ${e.PIKIT_TEST_TMP} 裡`;
	return undefined;
}

const CEILINGS = areaProblem() ? [] : [env.PIKIT_TEST_TMP, env.PIKIT_TEST_HOME].map((d) => real(dirname(d)));
// ssh goes through no-real-remote-ssh, which runs only a test's own fake ssh (a GIT_SSH program in PIKIT_TEST_TMP)
const SSH = { GIT_SSH_COMMAND: join(dirname(SELF), "no-real-remote-ssh"), ...(areaProblem() ? {} : { PIKIT_TEST_SSH_DIR: real(env.PIKIT_TEST_TMP) }) };
/** `e` with git kept to local remotes and below the test folders. */
export function guarded({ GIT_DIR: _dir, GIT_WORK_TREE: _tree, ...e }) {
	const have = (e.GIT_CEILING_DIRECTORIES ?? "").split(":").filter(Boolean);
	const ceilings = [...have, ...CEILINGS.filter((c) => !have.includes(c))];
	return { ...e, GIT_ALLOW_PROTOCOL: "file:ssh", ...SSH, ...(ceilings.length ? { GIT_CEILING_DIRECTORIES: ceilings.join(":") } : {}) };
}

/**
 * Whether a spawn is a pi session's shell command (the bash tool, and a person's `!` command, which bash-executor
 * hands to the same shell). Two ways, either is enough, so one failing never lets a command through unchecked:
 * - its shape: pi's shell (core/tools/bash.js) is the only async spawn with detached and windowsHide;
 * - the caller, from the stack: pi's bash tool, in dist or (under --enable-source-maps) src, the stack deep enough
 *   whatever --stack-trace-limit says.
 * find and grep (read-only; fd and rg may get no cwd) are not checked.
 */
export function isSessionShell(name, opts) {
	if (name === "spawn" && opts?.detached === true && opts.windowsHide === true) return true;
	const limit = Error.stackTraceLimit;
	Error.stackTraceLimit = 20;
	const stack = new Error().stack ?? "";
	Error.stackTraceLimit = limit;
	return /pi-coding-agent[\\/](dist|src)[\\/]core[\\/]tools[\\/]bash\.(js|ts)/.test(stack);
}

// a test file, or a pi CLI (run by a test): a session here needs pi-atrium in the test HOME (its permission gate)
const entry = process.argv[1] ?? "";
/** The pi CLI's files (package.json's bin, e.g. dist/bundle/cli.js, and dist/cli.js), as path endings; undefined when not known. */
function piCliEnds() {
	try {
		for (let dir = dirname(fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent"))); dir !== dirname(dir); dir = dirname(dir)) {
			if (!existsSync(join(dir, "package.json"))) continue;
			const { name, bin } = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
			const files = typeof bin === "string" ? [bin] : Object.values(bin ?? {});
			if (name !== "@earendil-works/pi-coding-agent" || !files.length) return undefined;
			return [...files, "dist/cli.js", "src/cli.ts"].map((f) => join("pi-coding-agent", f));
		}
	} catch {}
	return undefined;
}
const CLI_ENDS = piCliEnds();
// not known which file is pi's CLI: every process is checked
const checked = entry.endsWith(".test.mjs") || !CLI_ENDS || CLI_ENDS.some((end) => real(entry).endsWith(sep + end));
/** Why a pi session may not work in `cwd` in this process, or undefined. */
function sessionProblem(cwd) {
	if (checked) {
		const why = areaProblem() ?? installProblem(env.PIKIT_TEST_HOME);
		if (why) return why;
	}
	return cwdProblem(cwd);
}

if (!childProcess.__noRealRemote) {
	// inherited from a git hook, they would make git skip the ceiling
	delete env.GIT_DIR;
	delete env.GIT_WORK_TREE;
	Object.assign(env, guarded(env));
	// node processes started from here load this too, also when a test is run with plain node
	if (!(env.NODE_OPTIONS ?? "").includes(SELF)) env.NODE_OPTIONS = `${env.NODE_OPTIONS ? `${env.NODE_OPTIONS} ` : ""}--import=${SELF}`;
	// an environment given to a child process gets the same; a pi session's shell command runs inside PIKIT_TEST_TMP
	for (const name of ["spawn", "spawnSync", "exec", "execSync", "execFile", "execFileSync", "fork"]) {
		const fn = childProcess[name];
		childProcess[name] = function (...args) {
			const i = args.findIndex((a, n) => n > 0 && a && typeof a === "object" && !Array.isArray(a));
			if (i > 0 && args[i].env) args[i] = { ...args[i], env: guarded(args[i].env) };
			if (isSessionShell(name, i > 0 ? args[i] : undefined)) {
				const why = sessionProblem(String((i > 0 && args[i].cwd) || process.cwd()));
				if (why) stop(why);
			}
			return fn.apply(this, args);
		};
	}
	childProcess.__noRealRemote = true;
	syncBuiltinESMExports();
}

// a test file run on its own: stop before it starts when the test folders are not right
if (entry.endsWith(".test.mjs")) {
	const why = areaProblem();
	if (why) stop(why);
	// for a process that gets no environment from here (its HOME the test HOME)
	const gitconfig = join(env.PIKIT_TEST_HOME, ".gitconfig");
	mkdirSync(env.PIKIT_TEST_HOME, { recursive: true });
	if (!existsSync(gitconfig) || !readFileSync(gitconfig, "utf8").includes("allow = never")) {
		appendFileSync(gitconfig, '[protocol]\n\tallow = never\n[protocol "file"]\n\tallow = always\n');
	}
	// a session is checked when it is made, wherever the call is written (pi makes its settings for its folder first)
	const { SettingsManager } = await import("@earendil-works/pi-coding-agent");
	const create = SettingsManager.create;
	SettingsManager.create = function (cwd, ...rest) {
		const bad = sessionProblem(resolve(cwd ?? process.cwd()));
		if (bad) stop(bad);
		return create.call(this, cwd, ...rest);
	};
}

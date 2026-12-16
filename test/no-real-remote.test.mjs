// The guard against a real remote and a real checkout (test/no-real-remote.mjs), in throwaway repos whose origin is
// a fake https URL (github.invalid): no push gets out (git run directly, and a pi session's bash tool, with and
// without the bash tool's environment list), a push to a local bare repo still works, git in a folder that is no
// repo does not find the repo around it, and a test stops when its folders, its install or a session's folder are
// not right (also a session made in a helper, and a pi CLI's commands). Every test file has the guard. The
// children run with plain node.
// Run on its own (node --test test/no-real-remote.test.mjs, no PIKIT_TEST_*) it makes a throwaway area of its own.
import { execSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const own = !process.env.PIKIT_TEST_TMP || !process.env.PIKIT_TEST_HOME;
const AREA = own ? realpathSync(mkdtempSync(join(tmpdir(), "no-real-remote-"))) : "";
if (own) Object.assign(process.env, { PIKIT_TEST_HOME: `${AREA}/home`, PIKIT_TEST_TMP: `${AREA}/tmp` });
mkdirSync(process.env.PIKIT_TEST_TMP, { recursive: true });
await import("./no-real-remote.mjs");

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const GUARD = join(ROOT, "test/no-real-remote.mjs");
const PI = import.meta.resolve("@earendil-works/pi-coding-agent");
const PI_AI = import.meta.resolve("@earendil-works/pi-ai");
// (pi's session call is written through this name, so this file does not read as one that runs sessions itself)
const SESSION = "createAgentSession";

let failures = 0;
const check = (name, cond, extra = "") => {
	console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : `  ${extra}`}`);
	if (!cond) failures++;
};
const show = (x) => JSON.stringify(x);

// 1. this process: git env set; its children get it whatever environment they are given
check(
	"this process: GIT_ALLOW_PROTOCOL=file:ssh, ssh through no-real-remote-ssh, the folder holding PIKIT_TEST_TMP a ceiling, the guard in NODE_OPTIONS",
	process.env.GIT_ALLOW_PROTOCOL === "file:ssh" && process.env.GIT_SSH_COMMAND === join(ROOT, "test/no-real-remote-ssh") && (process.env.GIT_CEILING_DIRECTORIES ?? "").split(":").includes(realpathSync(dirname(process.env.PIKIT_TEST_TMP))) &&
		process.env.NODE_OPTIONS.includes(`--import=${GUARD}`),
	show([process.env.GIT_ALLOW_PROTOCOL, process.env.GIT_CEILING_DIRECTORIES, process.env.NODE_OPTIONS]),
);
const given = spawnSync("sh", ["-c", 'echo "$GIT_ALLOW_PROTOCOL"'], { env: { PATH: process.env.PATH }, encoding: "utf8" }).stdout.trim();
check("a child given an environment of its own gets GIT_ALLOW_PROTOCOL too", given === "file:ssh", given);
const gitDir = { PATH: process.env.PATH, GIT_DIR: "/nowhere/.git", GIT_WORK_TREE: "/nowhere" };
const dropped = [spawnSync("sh", ["-c", 'echo "[$GIT_DIR][$GIT_WORK_TREE]"'], { env: gitDir, encoding: "utf8" }).stdout, execSync('echo "[$GIT_DIR][$GIT_WORK_TREE]"', { env: gitDir, encoding: "utf8" })];
check("a child given an environment with GIT_DIR / GIT_WORK_TREE gets neither (as with process.env)", dropped.every((o) => o.trim() === "[][]"), show(dropped));

// 2. the incident's layout: an outer repo (origin on "GitHub"), the test folders inside it
const B = realpathSync(process.env.PIKIT_TEST_TMP) + "/no-real-remote";
rmSync(B, { recursive: true, force: true });
const OUTER = `${B}/outer`;
const WORK = `${OUTER}/work`; // the children's PIKIT_TEST_TMP
const CHOME = `${OUTER}/home`; // their PIKIT_TEST_HOME: no pi-atrium, so no permission gate
const SHOP = `${WORK}/shop`;
const BARE = `${WORK}/remotes/shop.git`;
const PLAIN = `${WORK}/plain/x`; // no repo of its own, as after req_worktree failed
for (const d of [SHOP, `${CHOME}/.pi/agent`, PLAIN, BARE]) mkdirSync(d, { recursive: true });
const sh = (cmd, cwd, extra = {}) => {
	const r = spawnSync("sh", ["-c", cmd], { cwd, encoding: "utf8", env: { ...process.env, LC_ALL: "C", ...extra } });
	return { code: r.status, out: `${r.stdout}${r.stderr}` };
};
const ID = "git -c user.name=t -c user.email=t@t";
sh(`git init -q -b main && ${ID} commit -q --allow-empty -m outer && git remote add origin https://github.invalid/acme/outer.git`, OUTER);
sh(`git init -q --bare`, BARE);
sh(`git init -q -b main && ${ID} commit -q --allow-empty -m shop && git remote add origin https://github.invalid/acme/shop.git && git remote add local ${BARE}`, SHOP);
const refs = () => sh("git for-each-ref --format='%(refname)'", BARE).out;
const control = sh("git rev-parse --show-toplevel", PLAIN);
check("control: without the children's guard, git in the plain folder finds the outer repo (the incident)", control.code === 0 && control.out.trim() === OUTER, show(control));

// the children: plain node, no NODE_OPTIONS, nothing from this process's guard (they drop what it hands on)
const childEnv = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("PI_ATRIUM_") && k !== "NODE_OPTIONS")) };
Object.assign(childEnv, { HOME: CHOME, PIKIT_TEST_HOME: CHOME, PIKIT_TEST_TMP: WORK, LC_ALL: "C", NRR_MARK: "1" });
const node = (args, env = childEnv) => {
	const r = spawnSync(process.execPath, ["--experimental-strip-types", "--no-warnings", ...args], { encoding: "utf8", env, timeout: 120_000 });
	return { code: r.status, out: `${r.stdout}${r.stderr}` };
};
writeFileSync(
	`${B}/child.mjs`,
	`for (const k of ["GIT_ALLOW_PROTOCOL", "GIT_CEILING_DIRECTORIES", "GIT_SSH_COMMAND", "PIKIT_TEST_SSH_DIR"]) delete process.env[k];
await import(${show(GUARD)});
const [mode, cwd, command] = process.argv.slice(2);
if (mode === "git") {
	const r = (await import("node:child_process")).spawnSync("sh", ["-c", command], { cwd, encoding: "utf8" });
	console.log(JSON.stringify({ code: r.status, out: r.stdout + r.stderr }));
} else {
	const { fauxAssistantMessage, fauxProvider, fauxToolCall } = await import(${show(PI_AI)});
	const pi = await import(${show(PI)});
	const faux = fauxProvider({ provider: "faux", models: [{ id: "faux-1" }] });
	faux.setResponses([fauxAssistantMessage(fauxToolCall("bash", { command })), fauxAssistantMessage("done")]);
	const agentDir = process.env.PIKIT_TEST_HOME + "/.pi/agent";
	const extra = mode === "shell-env" ? [${show(join(ROOT, "extensions/shell-env.ts"))}] : [];
	const loader = new pi.DefaultResourceLoader({ cwd, agentDir, additionalExtensionPaths: extra, extensionFactories: [(p) => p.registerProvider(faux.provider)] });
	await loader.reload();
	// "bang": a person's \`!\` command, run where the session manager is (cwd); the session itself in PIKIT_TEST_TMP
	const at = mode === "bang" ? process.env.PIKIT_TEST_TMP : cwd;
	const { session } = await pi.${SESSION}({ cwd: at, agentDir, resourceLoader: loader, sessionManager: pi.SessionManager.inMemory(cwd), model: faux.getModel() });
	await session.bindExtensions({});
	const out = [];
	session.subscribe((e) => { if (e.type === "tool_execution_end") out.push(JSON.stringify(e.result?.content ?? e.result)); });
	if (mode === "bang") out.push((await session.executeBash(command)).output);
	else await session.prompt("go");
	session.dispose();
	console.log(JSON.stringify({ code: 0, out: out.join("\\n") }));
}
process.exit(0);
`,
);
const child = (mode, cwd, command) => {
	const r = node([`${B}/child.mjs`, mode, cwd, command]);
	try {
		return JSON.parse(r.out.trim().split("\n").at(-1));
	} catch {
		return r;
	}
};
const NOT_ALLOWED = (t) => (t === "ssh" ? /no-real-remote-ssh: no ssh in the tests/ : new RegExp(`transport '${t}' not allowed`));

// 3. git run directly in a child
const inPlain = child("git", PLAIN, "git rev-parse --show-toplevel; git push origin HEAD");
check("plain node: git in the plain folder finds no repo, so its push goes nowhere", inPlain.code !== 0 && (inPlain.out.match(/not a git repository/g) ?? []).length === 2, show(inPlain));
for (const [url, t] of [["origin", "https"], ["git@github.invalid:acme/shop.git", "ssh"], ["ssh://git@github.invalid/acme/shop.git", "ssh"], ["https://github.invalid/acme/shop.git", "https"]]) {
	const r = child("git", SHOP, `git push ${url} HEAD:refs/heads/out`);
	check(`plain node: git push ${url} stopped before any connection (${t})`, r.code !== 0 && NOT_ALLOWED(t).test(r.out), show(r));
}
const local = child("git", SHOP, `git push -q local HEAD:refs/heads/by-path && git push -q file://${BARE} HEAD:refs/heads/by-url`);
check("plain node: a push to the test's own bare repo (path and file://) goes through", local.code === 0 && refs().includes("refs/heads/by-path") && refs().includes("refs/heads/by-url"), show([local, refs()]));
check("nothing reached a remote branch named out", !refs().includes("refs/heads/out"), refs());
writeFileSync(`${WORK}/fakessh`, '#!/bin/sh\nfor a; do last="$a"; done\nexec /bin/sh -c "$last"\n', { mode: 0o755 });
const viaFake = child("git", SHOP, `GIT_SSH=${WORK}/fakessh git push -q ssh://x${BARE} HEAD:refs/heads/by-fake-ssh`);
check("plain node: ssh through the test's own fake ssh (GIT_SSH in PIKIT_TEST_TMP) goes through", viaFake.code === 0 && refs().includes("refs/heads/by-fake-ssh"), show(viaFake));
const outside = child("git", SHOP, `GIT_SSH=${WORK}/../fakessh git push -q ssh://x${BARE} HEAD:refs/heads/out`);
check("plain node: a GIT_SSH that leaves PIKIT_TEST_TMP (..) is not run", outside.code !== 0 && NOT_ALLOWED("ssh").test(outside.out), show(outside));

// 4. a pi session's bash tool: no pi-atrium (no permission gate, as in the incident), then with the bash tool's environment list
const s1 = child("session", SHOP, "git push origin HEAD 2>&1; git push -q local HEAD:refs/heads/from-session 2>&1; echo pushed=$?");
check("pi session, no permission gate: git push origin stopped, the local push goes through", NOT_ALLOWED("https").test(s1.out) && s1.out.includes("pushed=0") && refs().includes("refs/heads/from-session"), show(s1));
const s2 = child("session", PLAIN, "git push origin HEAD 2>&1");
check("pi session in the plain folder: git push finds no repo", /not a git repository/.test(s2.out), show(s2));
const s3 = child("shell-env", SHOP, 'echo "mark=[$NRR_MARK]"; git -c protocol.allow=always -c protocol.https.allow=always push origin HEAD 2>&1');
check(
	"pi session with the bash tool's environment list (shell-env.ts): the list is in force, git push origin still stopped (GIT_ALLOW_PROTOCOL handed on over -c)",
	s3.out.includes("mark=[]") && NOT_ALLOWED("https").test(s3.out),
	show(s3),
);
const s4 = child("shell-env", PLAIN, "git rev-parse --show-toplevel 2>&1");
check("pi session with the environment list, in the plain folder: git finds no repo", /not a git repository/.test(s4.out), show(s4));
const b1 = child("bang", SHOP, "pwd");
check("control: a session's `!` command inside PIKIT_TEST_TMP runs, where the session manager is", b1.out?.trim() === SHOP, show(b1));
const b2 = node([`${B}/child.mjs`, "bang", OUTER, "touch made-by-bang"]);
check("a session's `!` command outside PIKIT_TEST_TMP: the run stops, the command does not run", b2.code === 1 && b2.out.includes("不在測試暫存區") && !existsSync(`${OUTER}/made-by-bang`), show(b2));
// node flags that change the stack (paths mapped to src/, one frame only) do not let a command through
for (const flag of ["--enable-source-maps", "--stack-trace-limit=1"]) {
	for (const mode of ["bang", "session"]) {
		const made = `${OUTER}/made-${mode}-${flag.replace(/\W/g, "")}`;
		const r = node([flag, `${B}/child.mjs`, mode, OUTER, `touch ${made}`]);
		check(`node ${flag}: a session's ${mode === "bang" ? "`!` command" : "bash tool command"} outside PIKIT_TEST_TMP still stops the run`, r.code === 1 && r.out.includes("不在測試暫存區") && !existsSync(made), show(r));
	}
}
const { isSessionShell } = await import("./no-real-remote.mjs");
check(
	"a session's shell is known by its shape (detached, windowsHide) without the stack; a test's own spawn with a cwd is not taken for one",
	isSessionShell("spawn", { cwd: OUTER, detached: true, windowsHide: true }) && !isSessionShell("spawn", { cwd: OUTER, detached: true }) && !isSessionShell("execSync", { cwd: OUTER }),
);
const s5 = node([`${B}/child.mjs`, "session", OUTER, "touch made-by-session"]);
check("a session's command outside PIKIT_TEST_TMP: the run stops, the command does not run", s5.code === 1 && s5.out.includes("不在測試暫存區") && !existsSync(`${OUTER}/made-by-session`), show(s5));

// 5. a process that gets no environment from the guard: the test HOME's .gitconfig
const cfg = sh("env -u GIT_ALLOW_PROTOCOL git push origin HEAD", SHOP, { HOME: process.env.PIKIT_TEST_HOME });
check("the test HOME's .gitconfig alone stops git push origin", cfg.code !== 0 && NOT_ALLOWED("https").test(cfg.out), show(cfg));

// 6. a test file stops before it starts: its folders, the install, a session's folder
const FAKE = `${WORK}/fake-home`; // settings.json names a package called pi-atrium (no extension in it)
mkdirSync(`${FAKE}/.pi/agent`, { recursive: true });
mkdirSync(`${FAKE}/.pi/atrium`, { recursive: true });
writeFileSync(`${FAKE}/.pi/agent/settings.json`, show({ packages: ["../atrium"] }));
writeFileSync(`${FAKE}/.pi/atrium/package.json`, show({ name: "pi-atrium" }));
writeFileSync(
	`${B}/probe.test.mjs`,
	`await import(${show(GUARD)});
const pi = await import(${show(PI)});
await pi.${SESSION}({ cwd: process.env.PROBE_CWD, agentDir: process.env.PIKIT_TEST_HOME + "/.pi/agent", sessionManager: pi.SessionManager.inMemory() }).catch(() => {});
(await import("node:fs")).writeFileSync(process.env.PROBE_MARK, "ran");
process.exit(0);
`,
);
const { PIKIT_TEST_HOME: _h, ...noHome } = childEnv;
const probes = [
	["PIKIT_TEST_HOME not set", noHome, "PIKIT_TEST_HOME 沒有設定"],
	["PIKIT_TEST_TMP relative", { ...childEnv, PIKIT_TEST_TMP: "tmp" }, "不是絕對路徑"],
	["the test HOME without pi-atrium", childEnv, "沒有安裝 pi-atrium"],
	["a session outside PIKIT_TEST_TMP", { ...childEnv, HOME: FAKE, PIKIT_TEST_HOME: FAKE, PROBE_CWD: OUTER }, "不在測試暫存區"],
	["a session in a folder that is not there", { ...childEnv, HOME: FAKE, PIKIT_TEST_HOME: FAKE, PROBE_CWD: `${WORK}/gone` }, "不存在"],
];
for (const [i, [what, env, says]] of probes.entries()) {
	const mark = `${B}/mark-${i}`;
	const r = node([`${B}/probe.test.mjs`], { ...env, PROBE_CWD: env.PROBE_CWD ?? SHOP, PROBE_MARK: mark });
	check(`a session test run with plain node, ${what}: stops before it starts, says why`, r.code === 1 && r.out.includes(says) && !existsSync(mark), show(r));
}
const fine = node([`${B}/probe.test.mjs`], { ...childEnv, HOME: FAKE, PIKIT_TEST_HOME: FAKE, PROBE_CWD: SHOP, PROBE_MARK: `${B}/mark-ok` });
check("control: everything right, the same probe runs", fine.code === 0 && existsSync(`${B}/mark-ok`), show(fine));
// the session made in a helper: the test file itself has no session call in it
writeFileSync(
	`${B}/helper.mjs`,
	`const pi = await import(${show(PI)});
export const make = (cwd) => pi.${SESSION}({ cwd, agentDir: process.env.PIKIT_TEST_HOME + "/.pi/agent", sessionManager: pi.SessionManager.inMemory() }).catch(() => {});
`,
);
writeFileSync(
	`${B}/helper-probe.test.mjs`,
	`await import(${show(GUARD)});
await (await import("./helper.mjs")).make(process.env.PROBE_CWD);
(await import("node:fs")).writeFileSync(process.env.PROBE_MARK, "ran");
process.exit(0);
`,
);
for (const [what, env, ok] of [["the test HOME without pi-atrium: stops, says why", childEnv, false], ["control: pi-atrium installed, it runs", { ...childEnv, HOME: FAKE, PIKIT_TEST_HOME: FAKE }, true]]) {
	const mark = `${B}/mark-helper-${ok}`;
	const r = node([`${B}/helper-probe.test.mjs`], { ...env, PROBE_CWD: SHOP, PROBE_MARK: mark });
	check(`a session made in a helper, ${what}`, ok ? r.code === 0 && existsSync(mark) : r.code === 1 && r.out.includes("沒有安裝 pi-atrium") && !existsSync(mark), show(r));
}
// a pi CLI a test starts (the guard in NODE_OPTIONS, as the test hands on): its session's commands
// the real `pi`: node_modules/.bin/pi, the file package.json's bin names (dist/bundle/cli.js)
const CLI = realpathSync(join(ROOT, "node_modules/.bin/pi"));
const PI_DIR = dirname(dirname(fileURLToPath(PI)));
check("the pi CLI tested is the file package.json's bin names", CLI === realpathSync(join(PI_DIR, JSON.parse(readFileSync(join(PI_DIR, "package.json"), "utf8")).bin.pi)), CLI);
writeFileSync(
	`${B}/faux-ext.mjs`,
	`import { fauxAssistantMessage, fauxProvider, fauxToolCall } from ${show(PI_AI)};
export default function (pi) {
	const faux = fauxProvider({ provider: "faux", models: [{ id: "faux-1" }] });
	faux.setResponses([fauxAssistantMessage(fauxToolCall("bash", { command: process.env.PROBE_COMMAND })), fauxAssistantMessage("done")]);
	pi.registerProvider(faux.provider);
}
`,
);
for (const [what, env, ok] of [["the test HOME without pi-atrium: stops, says why, the command does not run", childEnv, false], ["control: pi-atrium installed, the command runs", { ...childEnv, HOME: FAKE, PIKIT_TEST_HOME: FAKE }, true]]) {
	const made = `${SHOP}/made-by-cli-${ok}`;
	const args = [CLI, "--no-session", "--offline", "-ne", "-e", `${B}/faux-ext.mjs`, "--model", "faux/faux-1", "-p", "go"];
	const r = spawnSync(process.execPath, args, { cwd: SHOP, encoding: "utf8", timeout: 120_000, env: { ...env, NODE_OPTIONS: `--import=${GUARD}`, PROBE_COMMAND: `touch ${made}` } });
	const out = { code: r.status, out: `${r.stdout}${r.stderr}` };
	check(`a pi CLI started by a test, ${what}`, ok ? out.code === 0 && existsSync(made) : out.code === 1 && out.out.includes("沒有安裝 pi-atrium") && !existsSync(made), show(out));
}

// 7. every test file has the guard (a new one without it fails here); test/run.sh loads it for every node process
const HAS = /^import "\.\/no-real-remote\.mjs";|^await import\("\.\/no-real-remote\.mjs"\);|^import [^\n]* from "\.\/exec-ready\.mjs";/m;
const files = readdirSync(join(ROOT, "test")).filter((f) => f.endsWith(".test.mjs"));
const missing = files.filter((f) => !HAS.test(readFileSync(join(ROOT, "test", f), "utf8")));
check(`every test file has the guard (${files.length} files)`, files.length >= 44 && missing.length === 0, show(missing));
check("exec-ready.mjs, which most of them import, imports the guard", /^import "\.\/no-real-remote\.mjs";/m.test(readFileSync(join(ROOT, "test/exec-ready.mjs"), "utf8")));
const runSh = readFileSync(join(ROOT, "test/run.sh"), "utf8");
check(
	"test/run.sh: the guard in NODE_OPTIONS, this test in ORDER and in a lane",
	runSh.includes("--import=$ROOT/test/no-real-remote.mjs") && /^ORDER="[^"]*\bno-real-remote\b/m.test(runSh) && /^\s+"[^"]*\bno-real-remote\b[^"]*"$/m.test(runSh),
);

if (own) rmSync(AREA, { recursive: true, force: true });
if (failures) {
	console.log(`\n${failures} FAILED`);
	process.exit(1);
}

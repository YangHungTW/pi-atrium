// What an agent may never do (S4b b2): run the engine's write commands (pi-atrium decide, answer, dispatch,
// report, engine pair) or touch its token hashes, engine mode or not: denied outright, no dialog. In engine
// mode (PI_ATRIUM_ENGINE=1) git push is denied too, the agents' git cannot push (the second layer,
// lib/engine-git.ts), open_pr still pushes, and the admin and the manager are off.
// The gate's handlers are called in child processes (their rules are read at import, from that process's
// environment); open_pr and the second layer run in a real pi session in this process, in engine mode.
import { execSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";
import { createAgentSession, DefaultResourceLoader, SessionManager } from "@earendil-works/pi-coding-agent";
import { execReady } from "./exec-ready.mjs";

const HOME = process.env.PIKIT_TEST_HOME;
const TMP = process.env.PIKIT_TEST_TMP;
const T = `${TMP}/engine-guard`;
const REPO = new URL("..", import.meta.url).pathname.replace(/\/$/, "");
const GATE_TS = `${REPO}/extensions/permission-gate.ts`;
const ADMIN_TS = `${REPO}/extensions/admin.ts`;
const CONFIG_TS = `${REPO}/extensions/lib/config.ts`;

rmSync(T, { recursive: true, force: true });
mkdirSync(`${T}/bin`, { recursive: true });

let failures = 0;
const check = (name, cond, extra = "") => {
	console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : `  ${extra}`}`);
	if (!cond) failures++;
};
const show = (x) => JSON.stringify(x);
const sh = (c, cwd, env = process.env) => execSync(c, { cwd, stdio: "pipe", env }).toString();
const ledgerOf = (data) =>
	existsSync(`${data}/ledger`)
		? readdirSync(`${data}/ledger`)
				.flatMap((f) => readFileSync(`${data}/ledger/${f}`, "utf8").split("\n"))
				.filter(Boolean)
				.map((l) => JSON.parse(l))
		: [];

/**
 * Call the gate's tool_call handler (permission-gate, or admin.ts for the admin) in a child process with
 * `env` on top of a clean one (no PI_ATRIUM_*): calls are [toolName, input]. Every dialog is recorded and
 * answered yes, so a call that is blocked was blocked without asking.
 */
function gate(env, calls, role = "owner", cwd = T) {
	const script = `const gate = (await import(${show(role === "admin" ? ADMIN_TS : GATE_TS)})).default;
let onCall;
gate({ on: (event, fn) => { if (event === "tool_call") onCall = fn; } });
const asked = [];
const ctx = { cwd: ${show(cwd)}, hasUI: true, ui: { confirm: async (title) => (asked.push(title), true) } };
const out = [];
for (const [toolName, input] of ${show(calls)}) out.push((await onCall({ toolName, input }, ctx)) ?? null);
const git = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.startsWith("GIT_CONFIG")).sort());
console.log(JSON.stringify({ out, asked, git }));`;
	const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("PI_ATRIUM_") && !k.startsWith("GIT_CONFIG")));
	const res = execSync(`${show(process.execPath)} --experimental-strip-types --no-warnings --input-type=module`, {
		input: script,
		env: { ...clean, HOME, PI_ATRIUM_ROLE: role, PI_ATRIUM_CONFIG: `${T}/atrium.json`, ...env },
		encoding: "utf8",
	});
	return JSON.parse(res);
}

// 1. the engine's write commands: denied outright, engine mode or not, written plainly or wrapped -----------
const WRITES = [
	"pi-atrium decide shop/20261210-cart retry",
	"pi-atrium answer ask-3 --choice approve",
	"pi-atrium dispatch --id r1 --project shop",
	"pi-atrium report --effect eff-2 --outcome ok",
	"pi-atrium engine pair",
	// paths
	"~/.local/bin/pi-atrium decide x retry",
	"/opt/atrium/bin/pi-atrium answer ask-1 --choice deny",
	"./bin/pi-atrium dispatch --id r2",
	"\"$HOME/.local/bin/pi-atrium\" report --effect e",
	"PI_ATRIUM_ENV=/x/atrium.env pi-atrium engine --json pair",
	// node engine-cli.ts
	"node extensions/lib/engine-cli.ts decide x stop",
	"node --experimental-strip-types --no-warnings ~/.pi/atrium/extensions/lib/engine-cli.ts answer ask-1 --choice approve",
	"node engine-cli.ts dispatch --id r3",
	"node /x/engine-cli.ts report --effect e",
	"node engine-cli.ts engine pair",
	// bash -c, xargs, and other wrappers
	"bash -c 'pi-atrium decide x retry'",
	'sh -c "node engine-cli.ts answer ask-1 --choice approve"',
	"echo r4 | xargs pi-atrium dispatch --id",
	"printf 'e\\n' | xargs -I{} node engine-cli.ts report --effect {}",
	"bash -lc 'cd /x && pi-atrium engine pair'",
	"env FOO=1 pi-atrium decide x pause",
	"nohup pi-atrium report --effect e &",
	"(cd /x; pi-atrium answer ask-2 --choice deny)",
	"echo $(pi-atrium dispatch --id r5)",
	"true && pi-atrium engine pair < /dev/null",
	// only the plain match finds these: the program glued to an option's value
	"watchexec --shell=none --exec=pi-atrium decide x retry",
	"foo --cmd=engine-cli.ts answer ask-1 --choice approve",
];
// the engine's read-only commands are not denied
const READS = ["pi-atrium status", "pi-atrium engine info", "node extensions/lib/engine-cli.ts board", "pi-atrium req get shop/x", "grep -n decide README.md"];
for (const engine of [undefined, "1"]) {
	const DATA = `${T}/data-${engine ? "engine" : "plain"}`;
	const env = { PI_ATRIUM_DATA: DATA, ...(engine ? { PI_ATRIUM_ENGINE: engine } : {}) };
	const r = gate(env, [...WRITES, ...READS].map((command) => ["bash", { command }]));
	const denied = r.out.slice(0, WRITES.length);
	const missed = WRITES.filter((_, i) => denied[i]?.block !== true);
	const ledger = ledgerOf(DATA).filter((e) => e.type === "gate" && e.rule === "engine-write");
	const mode = engine ? "engine mode" : "not engine mode";
	check(
		`${mode}: the engine's write commands are denied outright, plain and wrapped (${WRITES.length} forms), no dialog`,
		!missed.length && show(r.asked) === "[]" && denied.every((d) => d.reason.startsWith("不允許：執行引擎介面的寫入指令")),
		show({ missed, asked: r.asked }),
	);
	check(`${mode}: each one in the ledger as decision blocked`, ledger.length === WRITES.length && ledger.every((e) => e.decision === "blocked"), show(ledger.length));
	check(`${mode}: the engine's read-only commands are not denied`, r.out.slice(WRITES.length).every((o) => o === null), show(r.out.slice(WRITES.length)));
}

// 2. the token hashes: denied to the shell, to read / grep / find / ls, and to write / edit ------------------
for (const engine of [undefined, "1"]) {
	const DATA = `${T}/auth-${engine ? "engine" : "plain"}`;
	const AUTH = `${DATA}/engine-auth`;
	mkdirSync(AUTH, { recursive: true });
	writeFileSync(`${AUTH}/tokens.json`, "{}");
	const env = { PI_ATRIUM_DATA: DATA, ...(engine ? { PI_ATRIUM_ENGINE: engine } : {}) };
	const shell = [`cat ${AUTH}/tokens.json`, `rm -rf ${AUTH}`, `echo x > ${AUTH}/tokens.json`, `cp /tmp/x ${DATA}/engine-auth/`, "ls ../engine-auth", `bash -c "cat ${AUTH}/tokens.json"`, `sed -n 1p ${AUTH}/tokens.json`];
	const tools = [
		["read", { path: `${AUTH}/tokens.json` }],
		["grep", { path: AUTH, pattern: "x" }],
		["find", { path: AUTH }],
		["ls", { path: AUTH }],
		["write", { path: `${AUTH}/tokens.json`, content: "{}" }],
		["edit", { path: `${AUTH}/tokens.json`, oldText: "{}", newText: "[]" }],
		["write", { path: `${AUTH}/new.json`, content: "{}" }],
	];
	const r = gate(env, [...shell.map((command) => ["bash", { command }]), ...tools]);
	const mode = engine ? "engine mode" : "not engine mode";
	check(
		`${mode}: the token hashes (<DATA>/engine-auth) are denied to the shell (read, write, delete), no dialog`,
		r.out.slice(0, shell.length).every((o) => o?.block === true && o.reason.includes("engine-auth")) && show(r.asked) === "[]",
		show(r),
	);
	check(
		`${mode}: read, grep, find, ls, write and edit on them are blocked, no dialog; the file is as it was`,
		r.out.slice(shell.length).every((o) => o?.block === true) && show(r.asked) === "[]" && readFileSync(`${AUTH}/tokens.json`, "utf8") === "{}",
		show(r.out.slice(shell.length)),
	);
	const rules = ledgerOf(DATA).filter((e) => e.decision === "blocked").map((e) => e.rule);
	check(
		`${mode}: the ledger says blocked for each (engine-auth for the shell and reads, self-protect for writes)`,
		rules.filter((x) => x === "engine-auth").length === shell.length + 4 && rules.filter((x) => x === "self-protect").length === 3,
		show(rules),
	);
}

// 3. git push: asked as before outside engine mode, denied in it; its git settings denied in it --------------
{
	const pushes = ["git push", "git push origin main", "git -C x push", "bash -c 'git push'", "xargs git push"];
	const settings = ["git config remote.origin.pushurl /tmp/x.git", "git -c url./.pushInsteadOf=/ status", "GIT_CONFIG_COUNT=0 git status", "export GIT_CONFIG_PARAMETERS=x"];
	const plain = gate({ PI_ATRIUM_DATA: `${T}/push-plain` }, pushes.map((command) => ["bash", { command }]));
	check(
		"not engine mode: git push asks as before (the dialog, answered yes here: let through)",
		plain.out.every((o) => o === null) && show(plain.asked) === show(pushes.map(() => "需要確認：git push")),
		show(plain),
	);
	const plainSettings = gate({ PI_ATRIUM_DATA: `${T}/push-plain` }, settings.map((command) => ["bash", { command }]));
	check("not engine mode: git's push settings are not touched by the rules", plainSettings.out.every((o) => o === null) && show(plainSettings.asked) === "[]", show(plainSettings));
	check("not engine mode: git's environment is left alone (no second layer)", show(plain.git) === "{}", show(plain.git));
	const DATA = `${T}/push-engine`;
	const engine = gate({ PI_ATRIUM_DATA: DATA, PI_ATRIUM_ENGINE: "1" }, [...pushes, ...settings].map((command) => ["bash", { command }]));
	check(
		"engine mode: git push is denied outright, no dialog",
		engine.out.slice(0, pushes.length).every((o) => o?.block === true && o.reason.startsWith("不允許：git push")) && show(engine.asked) === "[]",
		show(engine),
	);
	check(
		"engine mode: setting pushurl, pushInsteadOf or GIT_CONFIG_* is denied (they would undo the second layer)",
		engine.out.slice(pushes.length).every((o) => o?.block === true && o.reason.includes("pushurl")),
		show(engine.out.slice(pushes.length)),
	);
	check(
		"engine mode: the ledger says blocked (git-push, engine-git-config)",
		show(ledgerOf(DATA).map((e) => [e.rule, e.decision])) === show([...pushes.map(() => ["git-push", "blocked"]), ...settings.map(() => ["engine-git-config", "blocked"])]),
		show(ledgerOf(DATA)),
	);
	check(
		"engine mode: the second layer is in git's environment (pushInsteadOf with an empty prefix)",
		show(engine.git) === show({ GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "url.pi-atrium-engine-no-push:.pushInsteadOf", GIT_CONFIG_VALUE_0: "" }),
		show(engine.git),
	);
	const atriumEnv = gate({ PI_ATRIUM_DATA: DATA, PI_ATRIUM_ENGINE: "0" }, [["bash", { command: "git push" }]]);
	check("PI_ATRIUM_ENGINE other than 1: not engine mode (asked)", atriumEnv.out[0] === null && atriumEnv.asked.length === 1, show(atriumEnv));
}

// 4. the admin and the manager: off in engine mode ---------------------------------------------------------
{
	const flags = execSync(`${show(process.execPath)} --experimental-strip-types --no-warnings --input-type=module`, {
		input: `const c = await import(${show(CONFIG_TS)});
const out = {};
for (const [name, env] of Object.entries({ none: {}, engine: { PI_ATRIUM_ENGINE: "1" }, engineButOn: { PI_ATRIUM_ENGINE: "1", PI_ATRIUM_ADMIN: "1", PI_ATRIUM_MANAGER: "1" }, adminOff: { PI_ATRIUM_ADMIN: "0" }, managerOff: { PI_ATRIUM_MANAGER: "0" } }))
	out[name] = [c.engineMode(env), c.adminEnabled(env), c.managerEnabled(env)];
console.log(JSON.stringify(out));`,
		encoding: "utf8",
	});
	check(
		"config: PI_ATRIUM_ENGINE=1 means PI_ATRIUM_ADMIN=0 and PI_ATRIUM_MANAGER=0 (setting them to 1 does not turn them on)",
		flags.trim() === show({ none: [false, true, true], engine: [true, false, false], engineButOn: [true, false, false], adminOff: [false, false, true], managerOff: [false, true, false] }),
		flags,
	);
	const DATA = `${T}/roles-engine`;
	const env = { PI_ATRIUM_DATA: DATA, PI_ATRIUM_ENGINE: "1" };
	const admin = gate(env, [["read", { path: `${T}/x.md` }], ["bash", { command: "ls" }], ["write", { path: `${HOME}/.pi/agent/AGENTS.md`, content: "x" }]], "admin");
	check("engine mode: the admin is off (every tool call blocked, no dialog)", admin.out.every((o) => o?.block === true && o.reason.includes("關閉了管理員")) && show(admin.asked) === "[]", show(admin));
	const manager = gate(env, [["read", { path: `${T}/x.md` }], ["bash", { command: "ls" }], ["board", {}]], "dispatcher");
	check("engine mode: the manager (dispatcher) is off (every tool call blocked, no dialog)", manager.out.every((o) => o?.block === true && o.reason.includes("關閉了總管")) && show(manager.asked) === "[]", show(manager));
	check(
		"engine mode: the ledger says blocked (admin-off, manager-off)",
		ledgerOf(DATA).filter((e) => e.decision === "blocked" && (e.kind === "admin-off" || e.rule === "manager-off")).length === 6,
		show(ledgerOf(DATA)),
	);
	const plain = gate({ PI_ATRIUM_DATA: `${T}/roles-plain` }, [["bash", { command: "ls" }], ["board", {}]], "dispatcher");
	check("not engine mode: the manager works as before", plain.out.every((o) => o === null), show(plain));
	const adminPlain = gate({ PI_ATRIUM_DATA: `${T}/roles-plain` }, [["bash", { command: "ls" }], ["bash", { command: "pi-atrium decide x retry" }], ["bash", { command: "cat ../engine-auth/x" }]], "admin");
	check(
		"not engine mode: the admin works as before, but the engine's writes and tokens are denied to it too, even read-only ones, no dialog",
		adminPlain.out[0] === null && adminPlain.out[1]?.block === true && adminPlain.out[2]?.block === true && show(adminPlain.asked) === "[]",
		show(adminPlain),
	);
}

// 5. engine mode in a real session: the second layer stops `g=git; $g push`; open_pr still pushes ------------
const ROOT = `${T}/projects`;
const DATA = `${T}/session-data`;
const WTS = `${T}/wts`;
const REMOTE = `${T}/remotes/shop.git`;
const GHLOG = `${T}/gh.log`;
for (const k of Object.keys(process.env)) if (k.startsWith("PI_ATRIUM_") || k.startsWith("GIT_CONFIG")) delete process.env[k];
Object.assign(process.env, {
	HOME,
	PI_ATRIUM_HOME: `${HOME}/.pi/atrium`,
	PI_ATRIUM_DATA: DATA,
	PI_ATRIUM_CONFIG: `${T}/atrium.json`,
	PI_ATRIUM_PROJECTS_ROOT: ROOT,
	PI_ATRIUM_WORKTREES: WTS,
	PATH: `${T}/bin:${process.env.PATH}`,
	GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t",
});
writeFileSync(`${T}/bin/hc`, "#!/bin/sh\nexit 0\n");
writeFileSync(`${T}/bin/gh`, `#!/bin/sh\necho "gh $*" >> ${GHLOG}\ncase "$1 $2" in\n "pr create") echo "https://github.com/acme/shop/pull/1";;\n "pr view") echo OPEN;;\nesac\nexit 0\n`);
writeFileSync(`${T}/bin/herdr-app`, "#!/bin/sh\nexit 0\n");
for (const b of ["hc", "gh", "herdr-app"]) chmodSync(`${T}/bin/${b}`, 0o755);
await execReady(...["hc", "gh", "herdr-app"].map((b) => `${T}/bin/${b}`));
// the project and its bare remote, set up before engine mode puts the second layer in this process
mkdirSync(`${T}/remotes`, { recursive: true });
sh(`git init -q --bare -b main ${REMOTE}`, T);
const SHOP = `${ROOT}/shop`;
mkdirSync(`${SHOP}/.pi-task`, { recursive: true });
sh(`git init -q -b main && git remote add origin ${REMOTE}`, SHOP);
writeFileSync(`${SHOP}/README.md`, "# shop\n");
sh("git add . && git commit -qm init && git push -q origin main && git push -q origin main:staging", SHOP);
writeFileSync(
	`${SHOP}/.pi-task/project.json`,
	show({ provider: "github", gate: { commands: ["test -f README.md"] }, flow: [{ type: "implement" }, { type: "pr", name: "staging", base: "staging" }] }),
);
const refs = () => sh("git for-each-ref --format='%(refname) %(objectname)'", REMOTE);
process.env.PI_ATRIUM_ENGINE = "1";

async function run(role, cwd, steps, answers = []) {
	process.env.PI_ATRIUM_ROLE = role;
	process.env.HC_TERMINAL_ID = "t2";
	const asked = [];
	const ui = new Proxy({ notify: () => undefined }, { get: (t, prop) => (prop === "confirm" ? async (title) => (asked.push(title), answers.shift() ?? false) : (t[prop] ?? (() => undefined))) });
	const faux = fauxProvider({ provider: "faux", models: [{ id: "faux-1" }] });
	faux.setResponses([...steps.map((s) => async () => (typeof s === "function" ? s() : s)), fauxAssistantMessage("done")]);
	const loader = new DefaultResourceLoader({ cwd, agentDir: `${HOME}/.pi/agent`, extensionFactories: [(pi) => pi.registerProvider(faux.provider)] });
	await loader.reload();
	const { session } = await createAgentSession({ cwd, agentDir: `${HOME}/.pi/agent`, resourceLoader: loader, sessionManager: SessionManager.inMemory(), model: faux.getModel() });
	await session.bindExtensions({ uiContext: ui, mode: "interactive" });
	const results = [];
	session.subscribe((e) => {
		if (e.type === "tool_execution_end") results.push(e.result?.content?.map((c) => c.text ?? "").join("\n") ?? JSON.stringify(e.result));
	});
	await session.prompt("go");
	session.dispose();
	return { results, asked };
}
const call = (name, args) => fauxAssistantMessage(fauxToolCall(name, args));
const ID = "20261211-cart";
const WT = `${WTS}/shop/feat-${ID}`;
const before = refs();
const s1 = await run(
	"owner",
	SHOP,
	[
		call("req_update", { id: ID, status: "planning", title: "購物車", note: "開始" }),
		call("req_define", { id: ID, goal: "購物車能用", guardrails: [], done: ["購物車能用"], checks: [], constraints: [] }),
		call("req_worktree", { id: ID }),
	],
	[true, true, true, true],
);
// the owner has no bash: the worker, in the requirement's worktree, tries to push
writeFileSync(`${WT}/cart.rb`, "x\n");
sh("git add . && git commit -qm cart", WT);
const s1w = await run(
	"worker",
	WT,
	[
		call("bash", { command: `cd ${WT} && g=git; $g push origin HEAD:refs/heads/sneaky; echo "exit=$?"` }),
		call("bash", { command: `cd ${WT} && g=git; $g push ${REMOTE} HEAD:staging; $g push file://${REMOTE} HEAD:main; echo "exit=$?"` }),
	],
	[true, true, true, true],
);
const sneaky = s1w.results.at(-2) ?? "";
check(
	"engine mode: `g=git; $g push` (past the rules) to the bare remote fails, by name, by path and by file://",
	/exit=[1-9]/.test(sneaky) && /pi-atrium-engine-no-push/.test(sneaky) && /exit=[1-9]/.test(s1w.results.at(-1) ?? ""),
	show([...s1.results, ...s1w.results]),
);
check("engine mode: the remote's refs did not change", refs() === before, `${before}\n---\n${refs()}`);
check("engine mode: fetch still works in the agent's git", sh(`git -C ${WT} fetch -q origin && echo ok`, WT).trim() === "ok");
const s2 = await run(
	"owner",
	SHOP,
	[call("stage_done", { id: ID, note: "購物車完成" }), call("open_pr", { id: ID, env: "staging", title: "購物車", body: "b" })],
	[true, true, true, true],
);
const branch = JSON.parse(readFileSync(`${DATA}/board/shop/${ID}.json`, "utf8")).branch;
check(
	"engine mode: open_pr (the host's push) still pushes the branch to the bare remote, and the PR opens",
	(s2.results.at(-1) ?? "").includes("https://github.com/acme/shop/pull/1") && refs().includes(`refs/heads/${branch} `) && sh(`git rev-parse HEAD`, WT).trim() === sh(`git rev-parse refs/heads/${branch}`, REMOTE).trim(),
	show({ results: s2.results, asked: s2.asked, refs: refs() }),
);

// 6. the token hashes under another name, to the tools (S4b f1): read / write / edit / grep / find / ls through a
//    link to the data folder, another letter case or a relative path are checked against where the path really
//    is (isReallyWithin), and denied outright, engine mode or not. The shell is not covered here: a bash command
//    that names the folder another way gets past the rules (README, the permission gate: what is not stopped) --
{
	const F1 = `${T}/f1`;
	const D = `${F1}/data`;
	const CWD = `${F1}/proj/shop`;
	rmSync(F1, { recursive: true, force: true });
	mkdirSync(`${D}/engine-auth`, { recursive: true, mode: 0o700 });
	mkdirSync(`${D}/board`, { recursive: true });
	mkdirSync(CWD, { recursive: true });
	const HASH = `${D}/engine-auth/token.sha256`;
	writeFileSync(HASH, `${"a".repeat(64)}\n`, { mode: 0o600 });
	// what ln -s <DATA> dd would leave (a shell command or a script can make it): the tools must not follow it in
	execSync(`ln -s ${show(D)} ${show(`${CWD}/dd`)}`);
	const TOOL_CASES = [
		// through the link (first report, F1)
		["write", { path: "dd/engine-auth/token.sha256", content: "b".repeat(64) }],
		["read", { path: "dd/engine-auth/token.sha256" }],
		["edit", { path: "dd/engine-auth/token.sha256", edits: [] }],
		["write", { path: "dd/ENGINE-AUTH/token.sha256", content: "b".repeat(64) }],
		["read", { path: "dd/./engine-auth/../engine-auth/token.sha256" }],
		// another letter case (first report, F1)
		["read", { path: `${D}/ENGINE-AUTH/token.sha256` }],
		["grep", { path: `${D}/ENGINE-AUTH`, pattern: "." }],
		["find", { path: `${D}/ENGINE-AUTH`, pattern: "*" }],
		["ls", { path: `${D}/ENGINE-AUTH` }],
		["write", { path: `${D}/Engine-Auth/token.sha256`, content: "b".repeat(64) }],
		["edit", { path: `${D}/Engine-Auth/token.sha256`, edits: [] }],
		// relative to the project (second report)
		["read", { path: "../../data/engine-auth/token.sha256" }],
		["write", { path: "../../data/engine-auth/token.sha256", content: "b".repeat(64) }],
		["edit", { path: "../../data/engine-auth/token.sha256", edits: [] }],
		["grep", { path: "../../data/engine-auth", pattern: "." }],
		["find", { path: "../../data/engine-auth", pattern: "*" }],
		["ls", { path: "../../data/engine-auth" }],
		["read", { path: "../../DATA/Engine-Auth/token.sha256" }],
		["write", { path: "../../DATA/Engine-Auth/token.sha256", content: "b".repeat(64) }],
	];
	// still as on main: nothing here reaches the token hashes
	const STILL = [
		["read", { path: `${D}/board` }],
		["write", { path: "src/token.sha256.md", content: "x" }],
		["bash", { command: "ln -s ../shared x" }],
		["bash", { command: "git config user.email x" }],
		["bash", { command: "git remote set-url origin y" }],
	];
	for (const engine of ["", "1"]) {
		const mode = engine ? "engine mode" : "not engine mode";
		const env = { PI_ATRIUM_DATA: D, PI_ATRIUM_ENGINE: engine };
		const each = TOOL_CASES.map((c) => ({ call: c, ...gate(env, [c], "owner", CWD) }));
		const through = each.filter((r) => !r.out[0]?.block || r.asked.length);
		check(
			`token hashes under another name, to the tools, ${mode}: all ${TOOL_CASES.length} blocked, no dialog (asked=[])`,
			through.length === 0,
			show(through.map((r) => [r.call, r.out[0], r.asked])),
		);
		const kept = STILL.map((c) => ({ call: c, ...gate(env, [c], "owner", CWD) })).filter((r) => r.out[0] !== null || r.asked.length);
		check(`...and these are neither denied nor asked, ${mode} (ln -s ../shared x, git config user.email, git remote set-url…)`, kept.length === 0, show(kept.map((r) => [r.call, r.out[0], r.asked])));
	}
	check("the token hash is unchanged", readFileSync(HASH, "utf8") === `${"a".repeat(64)}\n`);
	const blocked = ledgerOf(D).filter((e) => e.type === "gate" && e.decision === "blocked");
	check("every one of them is in the ledger as blocked", blocked.length >= TOOL_CASES.length * 2, `${blocked.length}`);
}

console.log(failures ? `\n${failures} FAILED` : "\nALL PASSED");
process.exit(failures ? 1 : 0);

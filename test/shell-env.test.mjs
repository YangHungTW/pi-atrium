// What a command gets from pi's environment (extensions/shell-env.ts, lib/shell-env.ts): the bash tool and the
// person's `!` commands run with only the listed variables, engine mode or not. Fake secrets in this process's
// environment (AWS_SECRET_ACCESS_KEY, ANTHROPIC_API_KEY, GH_TOKEN, SSH_AUTH_SOCK...) must not show up in `env`,
// `printenv`, node's process.env or `sh -c env`; the listed ones and the ones the person adds still go through.
// In engine mode the second layer against git push (GIT_CONFIG_*) still goes through: a real push to a bare
// repo is stopped. Outside engine mode git push still asks the person.
// Real pi sessions with a scripted model, in this process (as engine-guard.test.mjs).
import { execSync } from "node:child_process";
import { chmodSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";
import { createAgentSession, DefaultResourceLoader, SessionManager } from "@earendil-works/pi-coding-agent";
import { execReady } from "./exec-ready.mjs";

const HOME = process.env.PIKIT_TEST_HOME;
const TMP = process.env.PIKIT_TEST_TMP;
const T = `${TMP}/shell-env`;
const REPO = new URL("..", import.meta.url).pathname.replace(/\/$/, "");
const { allowedEnv, refusedName, DEFAULT_NAMES } = await import(`${REPO}/extensions/lib/shell-env.ts`);
const { loadConfig } = await import(`${REPO}/extensions/lib/config.ts`);
const { BASH_RULES } = await import(`${REPO}/extensions/lib/rules.ts`);

rmSync(T, { recursive: true, force: true });
mkdirSync(`${T}/bin`, { recursive: true });

let failures = 0;
const check = (name, cond, extra = "") => {
	console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : `  ${extra}`}`);
	if (!cond) failures++;
};
const show = (x) => JSON.stringify(x);
const sh = (c, cwd, env = process.env) => execSync(c, { cwd, stdio: "pipe", env }).toString();

// the fake secrets: none of these values may reach a command
const SECRETS = {
	AWS_SECRET_ACCESS_KEY: "fake-aws-secret-4f1a",
	AWS_ACCESS_KEY_ID: "AKIAFAKE00000000",
	AWS_PROFILE: "fake-profile-77",
	ANTHROPIC_API_KEY: "sk-ant-fake-9b2c",
	OPENAI_API_KEY: "sk-fake-openai-31",
	GH_TOKEN: "ghp_fake_gh_token_8d",
	GITHUB_TOKEN: "ghp_fake_github_token_5e",
	SSH_AUTH_SOCK: "/tmp/fake-ssh-agent-6a.sock",
	PI_ATRIUM_ENGINE_TOKEN: "f".repeat(64),
	MY_PASSWORD: "fake-password-11",
	DB_CREDENTIALS: "fake-creds-22",
	SESSION_AUTH: "fake-auth-33",
};
const LEAKS = Object.values(SECRETS);

// 1. the list itself --------------------------------------------------------------------------------------
{
	const env = {
		...SECRETS,
		HOME: "/h", PATH: "/usr/bin:/bin", USER: "u", LANG: "zh_TW.UTF-8", LC_ALL: "C", TZ: "Asia/Taipei", TMPDIR: "/t",
		PI_ATRIUM_DATA: "/d", PI_ATRIUM_ROLE: "owner", HC_TERMINAL_ID: "t9", PI_SESSION_ID: "s1",
		RANDOM_PLAIN: "not-listed", NODE_OPTIONS: "--x", HTTPS_PROXY: "http://u:p@proxy",
		MY_VAR: "mine", MY_PFX_A: "a", MY_PFX_B: "b", MY_PFX_TOKEN: "fake-pfx-token-44",
	};
	const out = allowedEnv(env);
	check(
		"defaults: HOME, PATH, USER, LANG, LC_*, TZ, TMPDIR, PI_ATRIUM_*, HC_*, PI_SESSION_ID go through as they are",
		show(Object.keys(out).sort()) === show(["HC_TERMINAL_ID", "HOME", "LANG", "LC_ALL", "PATH", "PI_ATRIUM_DATA", "PI_ATRIUM_ROLE", "PI_SESSION_ID", "TMPDIR", "TZ", "USER"]) &&
			Object.entries(out).every(([k, v]) => env[k] === v),
		show(out),
	);
	const added = allowedEnv(env, ["MY_VAR", "MY_PFX_*", "GH_TOKEN", "AWS_*", "SSH_AUTH_SOCK", "ANTHROPIC_API_KEY"]);
	check(
		"added names and prefixes go through; a secret name never does, even when added (GH_TOKEN, AWS_*, SSH_AUTH_SOCK, *_API_KEY, MY_PFX_TOKEN)",
		added.MY_VAR === "mine" && added.MY_PFX_A === "a" && added.MY_PFX_B === "b" && !("MY_PFX_TOKEN" in added) && !LEAKS.some((v) => Object.values(added).includes(v)),
		show(added),
	);
	check("not listed, not added: left out (RANDOM_PLAIN, NODE_OPTIONS, HTTPS_PROXY)", !("RANDOM_PLAIN" in out) && !("NODE_OPTIONS" in out) && !("HTTPS_PROXY" in out), show(out));
	check(
		"no default name has a secret word in it (KEY, TOKEN, SECRET, PASSWORD, CREDENTIAL, AUTH)",
		DEFAULT_NAMES.every((n) => !/KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL|AUTH/i.test(n)),
		show(DEFAULT_NAMES),
	);
	// the one name with KEY that goes through: GIT_CONFIG_KEY_<n>, checked entry by entry
	const git = allowedEnv({
		GIT_CONFIG_COUNT: "4",
		GIT_CONFIG_KEY_0: "core.abbrev", GIT_CONFIG_VALUE_0: "12",
		GIT_CONFIG_KEY_1: "http.https://example.com/.extraheader", GIT_CONFIG_VALUE_1: "AUTHORIZATION: bearer fake-header-55",
		GIT_CONFIG_KEY_2: "url.https://x:fake-url-pass-66@example.com/.insteadOf", GIT_CONFIG_VALUE_2: "https://example.com/",
		GIT_CONFIG_KEY_3: "url.pi-atrium-engine-no-push:.pushInsteadOf", GIT_CONFIG_VALUE_3: "",
		PI_ATRIUM_GIT_CONFIG_BASE: "3",
	});
	check(
		"GIT_CONFIG_KEY_<n> is the exception to KEY: the entries go through, minus one with a credential (extraHeader, user:pass@), renumbered; the no-push entry stays last and the base moves with it",
		show(git) === show({ PI_ATRIUM_GIT_CONFIG_BASE: "1", GIT_CONFIG_KEY_0: "core.abbrev", GIT_CONFIG_VALUE_0: "12", GIT_CONFIG_KEY_1: "url.pi-atrium-engine-no-push:.pushInsteadOf", GIT_CONFIG_VALUE_1: "", GIT_CONFIG_COUNT: "2" }),
		show(git),
	);
	check("other names with KEY are still left out (MY_KEY_1, GIT_CONFIG_KEYS)", show(allowedEnv({ MY_KEY_1: "x", GIT_CONFIG_KEYS: "y" }, ["MY_*", "GIT_*"])) === "{}");
	check(
		"refusedName: secret words in any letter case, AWS_* and A*, AW*, AWS* are refused; plain names are not",
		["GH_TOKEN", "my_api_key", "Db_Password", "X_SECRET", "GOOGLE_APPLICATION_CREDENTIALS", "SSH_AUTH_SOCK", "AWS_REGION", "AWS_*", "A*", "AW*", "aws*"].every((n) => refusedName(n)) &&
			["MY_VAR", "HTTPS_PROXY", "NODE_OPTIONS", "A", "MY_*"].every((n) => !refusedName(n)),
		show(["GH_TOKEN", "AWS_REGION", "A*", "MY_VAR", "A"].map((n) => [n, refusedName(n)])),
	);
}

// 2. the setting: atrium.json shellEnv.allow and PI_ATRIUM_SHELL_ENV_ALLOW ---------------------------------
{
	const file = (j) => {
		const f = `${T}/cfg-${Math.random().toString(36).slice(2)}.json`;
		writeFileSync(f, JSON.stringify(j));
		return { PI_ATRIUM_CONFIG: f };
	};
	const none = loadConfig({ PI_ATRIUM_CONFIG: `${T}/none.json` });
	check("no setting: shellEnv.allow is empty", show(none.config.shellEnv) === show({ allow: [] }) && none.error === undefined, show(none));
	const ok = loadConfig(file({ shellEnv: { allow: ["MY_VAR", "MY_PFX_*"] }, confirm: { autoStagingPr: false } }));
	check("atrium.json shellEnv.allow: names and prefixes taken", ok.error === undefined && show(ok.config.shellEnv.allow) === show(["MY_VAR", "MY_PFX_*"]), show(ok));
	for (const bad of ["GH_TOKEN", "OPENAI_API_KEY", "AWS_PROFILE", "SSH_AUTH_SOCK", "MY_SECRET_*", "A*"]) {
		const r = loadConfig(file({ shellEnv: { allow: ["MY_VAR", bad] }, confirm: { autoStagingPr: false } }));
		check(
			`atrium.json shellEnv.allow with ${bad}: refused, named in the error, the whole file left out (as any wrong field)`,
			r.error?.includes("shellEnv.allow") && r.error.includes(bad) && show(r.config.shellEnv.allow) === "[]" && r.config.confirm.autoStagingPr === true,
			show(r),
		);
	}
	const wrong = [{ allow: "MY_VAR" }, { allow: ["1X"] }, { allow: ["MY VAR"] }, { allow: ["*"] }, { allowed: [] }, []];
	check(
		"atrium.json shellEnv: not a list, not a name, a bare * or an unknown field is refused",
		wrong.every((w) => loadConfig(file({ shellEnv: w })).error?.includes("shellEnv")),
		show(wrong.map((w) => loadConfig(file({ shellEnv: w })).error)),
	);
	const env = loadConfig({ PI_ATRIUM_CONFIG: `${T}/none.json`, PI_ATRIUM_SHELL_ENV_ALLOW: "MY_VAR:MY_PFX_*, OTHER" });
	check("PI_ATRIUM_SHELL_ENV_ALLOW: names split by :, comma or space", env.error === undefined && show(env.config.shellEnv.allow) === show(["MY_VAR", "MY_PFX_*", "OTHER"]), show(env));
	const over = loadConfig({ ...file({ shellEnv: { allow: ["FROM_FILE"] } }), PI_ATRIUM_SHELL_ENV_ALLOW: "FROM_ENV" });
	check("the variable comes before the file (as every setting)", show(over.config.shellEnv.allow) === show(["FROM_ENV"]), show(over));
	const badEnv = loadConfig({ ...file({ shellEnv: { allow: ["FROM_FILE"] } }), PI_ATRIUM_SHELL_ENV_ALLOW: "MY_VAR:GITHUB_TOKEN" });
	check(
		"PI_ATRIUM_SHELL_ENV_ALLOW with GITHUB_TOKEN: refused and named, that variable left out (the file's list applies)",
		badEnv.error?.includes("PI_ATRIUM_SHELL_ENV_ALLOW") && badEnv.error.includes("GITHUB_TOKEN") && show(badEnv.config.shellEnv.allow) === show(["FROM_FILE"]),
		show(badEnv),
	);
}

// 3. real sessions: the bash tool and `!` commands ----------------------------------------------------------
const ROOT = `${T}/projects`;
const DATA = `${T}/data`;
const REMOTE = `${T}/remotes/shop.git`;
// (PI_ATRIUM_SHELL_ENV_ALLOW from run.sh goes too: the list here is the file's)
for (const k of Object.keys(process.env)) if (k.startsWith("PI_ATRIUM_") || k.startsWith("GIT_CONFIG")) delete process.env[k];
writeFileSync(`${T}/atrium.json`, show({ shellEnv: { allow: ["MY_VAR", "MY_PFX_*"] } }));
Object.assign(process.env, {
	HOME,
	PI_ATRIUM_HOME: `${HOME}/.pi/atrium`,
	PI_ATRIUM_DATA: DATA,
	PI_ATRIUM_CONFIG: `${T}/atrium.json`,
	PI_ATRIUM_PROJECTS_ROOT: ROOT,
	PATH: `${T}/bin:${process.env.PATH}`,
	GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t",
	LANG: "zh_TW.UTF-8",
	MY_VAR: "my-var-value-1",
	MY_PFX_ONE: "my-pfx-value-2",
	NOT_LISTED: "not-listed-value-3",
	...SECRETS,
	// a git setting of the person's own with a credential in it: it must not reach a command either
	GIT_CONFIG_COUNT: "2",
	GIT_CONFIG_KEY_0: "core.abbrev", GIT_CONFIG_VALUE_0: "12",
	GIT_CONFIG_KEY_1: "http.https://example.com/.extraheader", GIT_CONFIG_VALUE_1: "AUTHORIZATION: bearer fake-header-77",
});
LEAKS.push("fake-header-77");
writeFileSync(`${T}/bin/hc`, "#!/bin/sh\nexit 0\n");
chmodSync(`${T}/bin/hc`, 0o755);
await execReady(`${T}/bin/hc`);
mkdirSync(`${T}/remotes`, { recursive: true });
sh(`git init -q --bare -b main ${REMOTE}`, T);
const SHOP = `${ROOT}/shop`;
mkdirSync(SHOP, { recursive: true });
sh(`git init -q -b main && git remote add origin ${REMOTE}`, SHOP);
writeFileSync(`${SHOP}/README.md`, "# shop\n");
sh("git add . && git commit -qm init && git push -q origin main", SHOP);
// the sessions run as a worker in a requirement's worktree (as the board records it): the owner has no bash
const WT = `${T}/wt`;
sh(`git worktree add -q ${WT} -b req/t1`, SHOP);
mkdirSync(`${DATA}/board/shop`, { recursive: true });
writeFileSync(`${DATA}/board/shop/t1.json`, show({ project: "shop", id: "t1", title: "t1", status: "implementing", branch: "req/t1", worktree: WT, projectPath: SHOP, created: "2026-12-10T00:00:00Z", updated: "2026-12-10T00:00:00Z", history: [] }));
const refs = () => sh("git for-each-ref --format='%(refname) %(objectname)'", REMOTE);

/** A session in `cwd`: the model calls the bash tool with each of `commands`, then each of `bangs` runs as a `!` command. */
async function run(commands, bangs = [], answers = []) {
	process.env.PI_ATRIUM_ROLE = "worker";
	const asked = [];
	const ui = new Proxy({ notify: () => undefined }, { get: (t, prop) => (prop === "confirm" ? async (title) => (asked.push(title), answers.shift() ?? false) : (t[prop] ?? (() => undefined))) });
	const faux = fauxProvider({ provider: "faux", models: [{ id: "faux-1" }] });
	faux.setResponses([...commands.map((command) => fauxAssistantMessage(fauxToolCall("bash", { command }))), fauxAssistantMessage("done")]);
	const loader = new DefaultResourceLoader({ cwd: WT, agentDir: `${HOME}/.pi/agent`, extensionFactories: [(pi) => pi.registerProvider(faux.provider)] });
	await loader.reload();
	const { session } = await createAgentSession({ cwd: WT, agentDir: `${HOME}/.pi/agent`, resourceLoader: loader, sessionManager: SessionManager.inMemory(WT), model: faux.getModel() });
	await session.bindExtensions({ uiContext: ui, mode: "interactive" });
	const tools = [];
	session.subscribe((e) => {
		if (e.type === "tool_execution_end") tools.push(e.result?.content?.map((c) => c.text ?? "").join("\n") ?? show(e.result));
	});
	if (commands.length) await session.prompt("go");
	// as pi's interactive and rpc modes run `!`: user_bash first, then executeBash with what it returned
	const user = [];
	for (const command of bangs) {
		const ev = await session.extensionRunner.emitUserBash({ type: "user_bash", command, excludeFromContext: false, cwd: WT });
		const r = ev?.result ?? (await session.executeBash(command, undefined, { operations: ev?.operations }));
		user.push(r.output);
	}
	session.dispose();
	return { tools, user, asked };
}

const gateLedger = () =>
	readdirSync(`${DATA}/ledger`).flatMap((f) => readFileSync(`${DATA}/ledger/${f}`, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l))).filter((e) => e.type === "gate");
// where the bash tool is not shell-env's, env and printenv ask as before: the gate on its own, with a pi that
// has no tool list, pi's own bash, another extension's bash, and shell-env's
{
	const GATE = `${REPO}/extensions/permission-gate.ts`;
	const tools = { none: null, builtin: [{ name: "bash", sourceInfo: { path: "builtin:bash" } }], other: [{ name: "bash", sourceInfo: { path: `${T}/other/shell-env.ts` } }], ours: [{ name: "bash", sourceInfo: { path: `${REPO}/extensions/shell-env.ts` } }] };
	const script = `const gate = (await import(${show(GATE)})).default;
const out = {};
for (const [name, tools] of Object.entries(${show(tools)})) {
	let onCall;
	gate({ on: (event, fn) => { if (event === "tool_call") onCall = fn; }, exec: async () => { throw new Error("no exec"); }, ...(tools ? { getAllTools: () => tools } : {}) });
	const asked = [];
	const ctx = { cwd: ${show(T)}, hasUI: true, ui: { confirm: async (title) => (asked.push(title), false) } };
	for (const command of ["env", "env | grep PI_ATRIUM", "printenv HOME", "env | grep X; cat .env"]) await onCall({ toolName: "bash", input: { command } }, ctx);
	out[name] = asked.length;
}
console.log(JSON.stringify(out));`;
	const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("PI_ATRIUM_")));
	const out = execSync(`${show(process.execPath)} --experimental-strip-types --no-warnings --input-type=module`, { input: script, env: { ...clean, PI_ATRIUM_ROLE: "worker", PI_ATRIUM_DATA: `${T}/gate-data`, PI_ATRIUM_CONFIG: `${T}/atrium.json` }, encoding: "utf8" });
	check(
		"env, printenv: asked wherever the session's bash tool is not shell-env's (no tool list, pi's own, another extension's); not asked with shell-env's; a secret file beside them always asks",
		out.trim() === show({ none: 4, builtin: 4, other: 4, ours: 1 }),
		out,
	);
}

const NODE = process.execPath;
const PROBES = ["env", "printenv AWS_SECRET_ACCESS_KEY ANTHROPIC_API_KEY GH_TOKEN SSH_AUTH_SOCK; echo printenv=$?", `${show(NODE)} -e 'console.log(JSON.stringify(process.env))'`, "sh -c env"];
const leaked = (outs) => outs.flatMap((o, i) => LEAKS.filter((v) => o.includes(v)).map((v) => [i, v]));
const kept = (o) => o.includes("my-var-value-1") && o.includes("my-pfx-value-2") && o.includes("LANG=zh_TW.UTF-8") && o.includes(`HOME=${HOME}`) && o.includes(`PI_ATRIUM_DATA=${DATA}`);
const keptJson = (o) => o.includes('"MY_VAR":"my-var-value-1"') && o.includes('"MY_PFX_ONE":"my-pfx-value-2"') && o.includes('"LANG":"zh_TW.UTF-8"');

for (const engine of [false, true]) {
	const mode = engine ? "engine mode" : "not engine mode";
	if (engine) process.env.PI_ATRIUM_ENGINE = "1";
	const r = await run(PROBES, PROBES, PROBES.map(() => true));
	const t = r.tools;
	const u = r.user;
	check(`${mode}: the bash tool ran all 4 (env, printenv, node -e process.env, sh -c env)`, t.length === 4, show(t));
	check(`${mode}: the bash tool: none of the fake secrets in any output`, t.length === 4 && leaked(t).length === 0, show(leaked(t)));
	check(`${mode}: \`!\` commands: none of the fake secrets in any output`, u.length === 4 && leaked(u).length === 0, show({ leaks: leaked(u), u }));
	check(`${mode}: printenv finds none of them (exit 1), from the tool and from \`!\``, /printenv=1/.test(t[1] ?? "") && /printenv=1/.test(u[1] ?? ""), show([t[1], u[1]]));
	check(
		`${mode}: listed and added variables go through (LANG, HOME, PI_ATRIUM_DATA, MY_VAR, MY_PFX_*), in env, node and sh -c, tool and \`!\``,
		kept(t[0] ?? "") && keptJson(t[2] ?? "") && kept(t[3] ?? "") && kept(u[0] ?? "") && keptJson(u[2] ?? "") && kept(u[3] ?? ""),
		show({ t, u }),
	);
	check(`${mode}: a variable neither listed nor added is left out (NOT_LISTED)`, ![...t, ...u].some((o) => o.includes("not-listed-value-3")), show(t[0]));
	check(`${mode}: pi's own PI_SESSION_ID still reaches the bash tool`, /PI_SESSION_ID=/.test(t[0] ?? ""), show(t[0]));
	check(`${mode}: the person's own git setting without a credential still goes through (core.abbrev)`, /GIT_CONFIG_KEY_0=core\.abbrev/.test(t[0] ?? "") && /GIT_CONFIG_KEY_0=core\.abbrev/.test(u[0] ?? ""), show(t[0]));
	// env and printenv hit the secrets rule, and are not asked: the bash tool here is shell-env's, so they list only the allowed part
	const hitting = PROBES.filter((c) => BASH_RULES.some((x) => x.pattern.test(c)));
	const passes = gateLedger().filter((e) => hitting.includes(e.detail)).slice(-hitting.length);
	check(
		`${mode}: env and printenv hit the secrets rule and pass without asking (auto-allowed by context, secrets:env-listing), nothing else asked`,
		hitting.length === 2 && show(r.asked) === "[]" && passes.length === 2 && passes.every((e) => e.rule === "secrets" && e.decision === "auto-allowed" && e.by === "context" && e.reason === "secrets:env-listing"),
		show({ asked: r.asked, passes }),
	);
	const beside = await run(["env | grep MY_VAR; cat .env", "docker compose run web printenv"], [], [false, false]);
	check(`${mode}: a secret file beside env, or another program's printenv, asks as before`, show(beside.asked) === show(["需要確認：讀寫機密檔（.env、金鑰、雲端憑證）", "需要確認：讀寫機密檔（.env、金鑰、雲端憑證）"]), show(beside));
}

// 4. git push: engine mode stops it in the bash tool and in `!` (the second layer); outside engine mode it asks -----
// back out of engine mode: the second layer that loading the gate put in this process goes too
delete process.env.PI_ATRIUM_ENGINE;
delete process.env.PI_ATRIUM_GIT_CONFIG_BASE;
delete process.env.GIT_CONFIG_KEY_2;
delete process.env.GIT_CONFIG_VALUE_2;
process.env.GIT_CONFIG_COUNT = "2";
{
	sh("git commit -q --allow-empty -m one", SHOP);
	const before = refs();
	const plain = await run([`git push ${REMOTE} HEAD:refs/heads/plain-push; echo "exit=$?"`], [], [true]);
	check(
		"not engine mode: git push asks the person as before (answered yes: pushed)",
		show(plain.asked) === show(["需要確認：git push"]) && /exit=0/.test(plain.tools[0] ?? "") && refs().includes("refs/heads/plain-push ") && refs() !== before,
		show(plain),
	);
	const denied = await run([`git push ${REMOTE} HEAD:refs/heads/denied-push; echo "exit=$?"`], [], [false]);
	check("not engine mode: answered no, nothing pushed", denied.asked.length === 1 && !refs().includes("refs/heads/denied-push "), show(denied));
}
process.env.PI_ATRIUM_ENGINE = "1";
{
	sh("git commit -q --allow-empty -m two", SHOP);
	const before = refs();
	// (^GIT_C: a command naming GIT_CONFIG is denied in engine mode)
	const g = await run(
		["env | grep '^GIT_C' | sort", `g=git; $g push ${REMOTE} HEAD:refs/heads/sneaky; echo "exit=$?"`, `g=git; $g push origin HEAD:main; $g push file://${REMOTE} HEAD:main; echo "exit=$?"`],
		[`git push ${REMOTE} HEAD:refs/heads/bang; echo "exit=$?"`, "git config core.abbrev"],
		[true, true, true],
	);
	check(
		"engine mode: the second layer reaches the bash tool (GIT_CONFIG_COUNT, the no-push entry last), the credential entry does not",
		/GIT_CONFIG_COUNT=2/.test(g.tools[0] ?? "") && /GIT_CONFIG_KEY_1=url\.pi-atrium-engine-no-push:\.pushInsteadOf/.test(g.tools[0] ?? "") && !/extraheader/i.test(g.tools[0] ?? ""),
		show(g.tools[0]),
	);
	check(
		"engine mode: a real push to the bare repo from the bash tool fails (by path, by name, by file://)",
		/exit=[1-9]/.test(g.tools[1] ?? "") && /pi-atrium-engine-no-push/.test(g.tools[1] ?? "") && /exit=[1-9]/.test(g.tools[2] ?? ""),
		show(g.tools),
	);
	check("engine mode: ...and from a `!` command", /exit=[1-9]/.test(g.user[0] ?? "") && /pi-atrium-engine-no-push/.test(g.user[0] ?? ""), show(g.user));
	check("engine mode: the person's own git setting still applies in `!` (core.abbrev=12)", (g.user[1] ?? "").trim() === "12", show(g.user));
	check("engine mode: the remote's refs did not change", refs() === before, `${before}\n---\n${refs()}`);
}

console.log(failures ? `\n${failures} FAILED` : "\nALL PASSED");
process.exit(failures ? 1 : 0);

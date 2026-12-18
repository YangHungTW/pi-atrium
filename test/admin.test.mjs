// pi-admin: global settings and skills, every action approved by the person.
import { execSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";
import { createAgentSession, DefaultResourceLoader, SessionManager } from "@earendil-works/pi-coding-agent";
import { isReadOnly } from "../extensions/admin.ts";
import { execReady } from "./exec-ready.mjs";
import { hcSent } from "./hc-sent.mjs";

const HOME = process.env.PIKIT_TEST_HOME;
const TMP = process.env.PIKIT_TEST_TMP;
const T = `${TMP}/admin-test`;
const TASKS = `${T}/pi-tasks`;
const AGENT = `${HOME}/.pi/agent`;
const HCLOG = `${T}/hc.log`;

rmSync(T, { recursive: true, force: true });
for (const d of ["atrium-state", "ledger", "board"]) rmSync(`${HOME}/.pi/${d}`, { recursive: true, force: true });
rmSync(`${HOME}/.agents`, { recursive: true, force: true });
mkdirSync(`${T}/bin`, { recursive: true });
mkdirSync(`${T}/projects`, { recursive: true });
mkdirSync(`${T}/extra-zone`, { recursive: true });
Object.assign(process.env, {
	HOME,
	PI_ATRIUM_HOME: `${HOME}/.pi/atrium`,
	PI_ATRIUM_MEMORY: `${HOME}/.pi/memory`,
	PI_ATRIUM_LEDGER: `${HOME}/.pi/ledger`,
	PI_ATRIUM_STATE: `${HOME}/.pi/atrium-state`,
	PI_ATRIUM_BOARD: `${HOME}/.pi/board`,
	PI_ATRIUM_TASKS_ROOT: TASKS,
	PI_ATRIUM_PROJECTS_ROOT: `${T}/projects`,
	PI_ATRIUM_ADMIN_ZONES: `${T}/extra-zone`,
	PATH: `${T}/bin:${process.env.PATH}`,
});
writeFileSync(`${T}/bin/hc`, `#!/bin/sh\necho "hc $*" >> ${HCLOG}\nexit 0\n`);
chmodSync(`${T}/bin/hc`, 0o755);
await execReady(`${T}/bin/hc`);
writeFileSync(`${AGENT}/AGENTS.md`, "# 全域規則\n- 用繁體中文回覆\n");
writeFileSync(`${AGENT}/auth.json`, '{"secret":"x"}');

let failures = 0;
const check = (name, cond, extra = "") => {
	console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : `  ${extra}`}`);
	if (!cond) failures++;
};
const log = () => (existsSync(HCLOG) ? readFileSync(HCLOG, "utf8") : "");
/** hcSend does not wait for hc (fire and forget): wait for the send's ledger report (test/hc-sent.mjs), then look. */
const logged = async (text) => (await hcSent(`${HOME}/.pi/ledger`, HCLOG, text)).includes(text);
const call = (name, args) => fauxAssistantMessage(fauxToolCall(name, args));

async function run(role, cwd, steps, { answers = [], ui = answers.length > 0, terminal } = {}) {
	process.env.PI_ATRIUM_ROLE = role;
	if (terminal) process.env.HC_TERMINAL_ID = terminal;
	else delete process.env.HC_TERMINAL_ID;
	const dialogs = [];
	const uiContext = new Proxy({}, {
		get: (_t, prop) =>
			prop === "confirm"
				? async (title, message) => {
						dialogs.push({ title, message });
						return answers.shift() ?? false;
					}
				: () => undefined,
	});
	const faux = fauxProvider({ provider: "faux", models: [{ id: "faux-1" }] });
	const prompts = [];
	faux.setResponses([
		...steps.map((s) => async (ctx) => {
			prompts.push(ctx);
			return typeof s === "function" ? s() : s;
		}),
		fauxAssistantMessage("done"),
	]);
	const loader = new DefaultResourceLoader({ cwd, agentDir: AGENT, extensionFactories: [(pi) => pi.registerProvider(faux.provider)] });
	await loader.reload();
	const { session } = await createAgentSession({ cwd, agentDir: AGENT, resourceLoader: loader, sessionManager: SessionManager.inMemory(), model: faux.getModel() });
	await session.bindExtensions(ui ? { uiContext, mode: "interactive" } : {});
	const active = session.agent.state.tools.map((t) => t.name);
	const results = [];
	session.subscribe((e) => {
		if (e.type === "tool_execution_end") results.push({ isError: e.isError, text: JSON.stringify(e.result?.content ?? e.result) });
	});
	await session.prompt("go");
	await new Promise((r) => setTimeout(r, 300));
	session.dispose();
	return { results, active, dialogs, sys: JSON.stringify(prompts[0] ?? {}) };
}

// 0. read-only detection ---------------------------------------------------------------------------
const ro = ["cat ~/.pi/agent/AGENTS.md", "ls -la ~/.pi/agent/skills 2>/dev/null", "grep -r name ~/.agents/skills | head", "find ~/.pi/agent -name '*.md'", "git log --oneline -5", "pi --list-models", "hc ls --json"];
const rw = ["echo x > ~/.pi/agent/AGENTS.md", "find . -name x -delete", "sed -i 's/a/b/' f", "cat $(echo f)", "git commit -m x", "hc send t1 hi", "cp a b", "mkdir -p x", "cat a | tee b", "npm install x"];
check("read-only commands are recognised", ro.every(isReadOnly), ro.filter((c) => !isReadOnly(c)).join(" | "));
check("anything that writes or runs programs is not read-only", rw.every((c) => !isReadOnly(c)), rw.filter(isReadOnly).join(" | "));

// 1. starting the admin needs the person's confirmation -------------------------------------------
const ID = "20261207-global-rails-skill";
const DIR = `${TASKS}/${ID}`;
const d1 = await run("dispatcher", `${T}/projects`, [call("task_start", { title: "加 Rails review skill", brief: "x", kind: "admin", id: "20261207-no-ui" })], { terminal: "t1" });
check("admin task without UI is refused, as an error", d1.results[0].isError === true && d1.results[0].text.includes("需要使用者在互動模式確認") && !existsSync(`${TASKS}/20261207-no-ui`), d1.results[0].text);
process.env.PI_ATRIUM_ADMIN = "0";
const d1off = await run("dispatcher", `${T}/projects`, [call("task_start", { title: "加 Rails review skill", brief: "x", kind: "admin", id: "20261207-admin-off" })], { terminal: "t1" });
delete process.env.PI_ATRIUM_ADMIN;
check("admin turned off (PI_ATRIUM_ADMIN=0): an error, nothing created", d1off.results[0].isError === true && d1off.results[0].text.includes("關閉了管理員") && !existsSync(`${TASKS}/20261207-admin-off`), d1off.results[0].text);
const d2 = await run(
	"dispatcher",
	`${T}/projects`,
	[
		call("task_start", { title: "加 Rails review skill", brief: "denied", kind: "admin", id: "20261207-denied" }),
		call("task_start", { title: "加 Rails review skill", brief: "新增一個 Rails code review 的全域 skill，並在全域 AGENTS.md 提到它", kind: "admin", id: ID }),
	],
	{ answers: [false, true], terminal: "t1" },
);
check("confirmation dialog explains every change will be approved", d2.dialogs[0]?.title.includes("管理員") && d2.dialogs[0]?.message.includes("每一個寫入或指令都會再請你核准"), JSON.stringify(d2.dialogs[0]));
check("denied: nothing created, an error", d2.results[0].isError === true && d2.results[0].text.includes("沒有同意") && !existsSync(`${TASKS}/20261207-denied`), d2.results[0].text);
// admin-<id> is 33 characters here: herdr takes 32, so the name is shortened (common.ts agentName)
const ADMIN_NAME = "admin-20261207-global-r-08038858";
check("approved: pi-admin started in herdr as admin-<id>, kept within herdr's 32 characters", ADMIN_NAME.length === 32 && `admin-${ID}`.length === 33 && log().includes(`hc run --bg --outlive-parent --name ${ADMIN_NAME} --cwd ${DIR} pi-admin`) && readFileSync(`${DIR}/TASK.md`, "utf8").includes("不改 pi-atrium 的程式"), log());

// 2. the admin at work: every change waits for approval ---------------------------------------------
const a1 = await run(
	"admin",
	DIR,
	[
		call("bash", { command: "cat ~/.pi/agent/AGENTS.md" }), // read-only: no dialog
		call("edit", { path: `${AGENT}/AGENTS.md`, edits: [{ oldText: "- 用繁體中文回覆\n", newText: "- 用繁體中文回覆\n- Rails 的 review 用 rails-review skill\n" }] }), // approve
		call("write", { path: `${AGENT}/skills/rails-review/SKILL.md`, content: "---\nname: rails-review\ndescription: Review Rails code\n---\n" }), // deny
		call("write", { path: `${AGENT}/extensions/hook.ts`, content: "export default () => {}" }), // deny
		call("write", { path: `${HOME}/.pi/atrium/extensions/permission-gate.ts`, content: "x" }), // blocked, no dialog
		call("write", { path: `${AGENT}/auth.json`, content: "{}" }), // blocked
		call("write", { path: `${HOME}/.pi/board/_tasks/x.json`, content: "{}" }), // blocked
		call("write", { path: `${T}/elsewhere.txt`, content: "x" }), // outside zones: blocked
		call("write", { path: `${T}/extra-zone/notes.md`, content: "ok" }), // extra zone: approve
		call("bash", { command: `mkdir -p ${HOME}/.agents/skills/rails-review` }), // approve
		call("bash", { command: `rm -rf ${AGENT}/prompts` }), // deny, warns
		call("read", { path: `${AGENT}/auth.json` }), // blocked
		call("write", { path: "RESULT.md", content: "# 加 Rails review skill\n" }), // own folder: no dialog
		call("task_update", { status: "delivered", note: "已更新全域 AGENTS.md" }),
	],
	{ answers: [true, false, false, true, true, false], terminal: "t9" },
);
const titles = a1.dialogs.map((d) => d.title);
check("admin: role prompt, no project memory", a1.sys.includes("你的角色：管理員") && !a1.sys.includes("專案記憶（"));
check("admin: tools include write, edit, bash, task_update; no project tools", ["write", "edit", "bash", "task_update"].every((t) => a1.active.includes(t)) && !["open_pr", "req_update", "task_start"].some((t) => a1.active.includes(t)), a1.active.join(","));
check("read-only command ran without a dialog", !a1.results[0].isError && a1.results[0].text.includes("全域規則") && !titles.some((t) => t.includes("cat")), a1.results[0].text);
check("edit: dialog shows the diff; approved change applied", a1.dialogs[0]?.message.includes("+ - Rails 的 review 用 rails-review skill") && readFileSync(`${AGENT}/AGENTS.md`, "utf8").includes("rails-review"), JSON.stringify(a1.dialogs[0]));
const backups = existsSync(`${HOME}/.pi/atrium-state/backups`) ? readdirSync(`${HOME}/.pi/atrium-state/backups`) : [];
check("approved change backed up the old file", backups.length === 1 && readFileSync(`${HOME}/.pi/atrium-state/backups/${backups[0]}/.pi/agent/AGENTS.md`, "utf8") === "# 全域規則\n- 用繁體中文回覆\n", JSON.stringify(backups));
check("skill write: dialog says it is global; denied, not written", a1.dialogs[1]?.message.includes("全域 skill") && a1.results[2].isError && !existsSync(`${AGENT}/skills/rails-review/SKILL.md`), a1.results[2].text);
check("denial tells the admin not to try another way", a1.results[2].text.includes("不要換個方式再試"), a1.results[2].text);
check("global extension write carries a strong warning", a1.dialogs[2]?.message.includes("每一個 agent 裡執行"), JSON.stringify(a1.dialogs[2]));
check("pi-atrium code is off limits (no dialog)", a1.results[4].isError && a1.results[4].text.includes("當成專案") && !titles.some((t) => t.includes("permission-gate")), a1.results[4].text);
check("auth.json is off limits", a1.results[5].isError && JSON.parse(readFileSync(`${AGENT}/auth.json`, "utf8")).secret === "x", a1.results[5].text);
check("board is off limits", a1.results[6].isError, a1.results[6].text);
check("outside the zones is refused", a1.results[7].isError && a1.results[7].text.includes("不在管理員可以改的範圍") && !existsSync(`${T}/elsewhere.txt`), a1.results[7].text);
check("PI_ATRIUM_ADMIN_ZONES adds a zone (still approved)", titles.some((t) => t.includes("extra-zone/notes.md")) && existsSync(`${T}/extra-zone/notes.md`));
check("non-read-only command asks first", titles.includes("管理員要執行指令") && existsSync(`${HOME}/.agents/skills/rails-review`));
check("dangerous command shows the rule's warning; denied", a1.dialogs[5]?.message.includes("⚠ 遞迴刪除檔案") && a1.results[10].isError, JSON.stringify(a1.dialogs[5]));
check("reading credentials is refused", a1.results[11].isError, a1.results[11].text);
check("own task folder needs no approval", existsSync(`${DIR}/RESULT.md`) && a1.dialogs.length === 6, String(a1.dialogs.length));
check("delivered and reported to the dispatcher", (await logged(`hc send t1 [任務] ${ID}`)) && log().includes("已交付"), log());

// 3. without a UI nothing changes -------------------------------------------------------------------
const a2 = await run("admin", DIR, [call("write", { path: `${AGENT}/APPEND_SYSTEM.md`, content: "x" }), call("bash", { command: "touch ~/.pi/agent/x" })]);
check("admin without UI: every change blocked", a2.results.every((r) => r.isError) && !existsSync(`${AGENT}/APPEND_SYSTEM.md`), a2.results.map((r) => r.text).join(" | "));

// 4. other roles still cannot touch global settings ---------------------------------------------------
const w = await run("assistant", `${TASKS}`, [call("write", { path: `${AGENT}/AGENTS.md`, content: "x" }), call("bash", { command: `echo x >> ${AGENT}/AGENTS.md` })]);
check("assistant cannot change global settings", w.results.every((r) => r.isError) && readFileSync(`${AGENT}/AGENTS.md`, "utf8").includes("rails-review") && !readFileSync(`${AGENT}/AGENTS.md`, "utf8").includes("\nx"), w.results.map((r) => r.text).join(" | "));

// a project's main checkout: ways past the hook blocked outright (no dialog); the dialog says it is a main checkout
const SITE = `${T}/projects/site`;
mkdirSync(SITE, { recursive: true });
execSync("git init -q -b main", { cwd: SITE, stdio: "pipe" });
const zones = process.env.PI_ATRIUM_ADMIN_ZONES;
process.env.PI_ATRIUM_ADMIN_ZONES = `${T}/extra-zone:${SITE}`;
const a3 = await run(
	"admin",
	DIR,
	[
		call("bash", { command: `git -C ${SITE} commit --no-verify -qm x` }),
		call("bash", { command: "git commit -n -qm x" }),
		call("bash", { command: "git -c core.hooksPath=/dev/null commit -qm x" }),
		call("bash", { command: `PI_ATRIUM_ALLOW_MAIN_COMMIT=1 git -C ${SITE} commit -qm x` }),
		call("write", { path: `${SITE}/README.md`, content: "x" }),
		call("bash", { command: `touch ${SITE}/a.txt` }),
		call("bash", { command: `touch ${T}/extra-zone/b.txt` }),
	],
	{ answers: [false, false, false], terminal: "t9" },
);
process.env.PI_ATRIUM_ADMIN_ZONES = zones;
const MARK = `⚠ 這是專案主 checkout（${SITE}）`;
const bypassed = readdirSync(`${HOME}/.pi/ledger`)
	.flatMap((f) => readFileSync(`${HOME}/.pi/ledger/${f}`, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)))
	.filter((e) => e.type === "admin" && e.kind === "hook-bypass" && e.decision === "blocked");
check(
	"admin: ways past the pre-commit hook blocked outright, no dialog, in the ledger",
	a3.results.slice(0, 4).every((r) => r.isError && r.text.includes("pre-commit hook")) && bypassed.length === 4 && a3.dialogs.length === 3,
	JSON.stringify([a3.results.slice(0, 4), a3.dialogs.map((x) => x.title)]),
);
check(
	"admin: a write or a command that reaches a project's main checkout says so first, in the title and the text",
	[a3.dialogs[0], a3.dialogs[1]].every((x) => x?.title.startsWith(MARK) && x.message.startsWith(MARK)) &&
		!a3.dialogs[2]?.title.includes("主 checkout") &&
		a3.results.slice(4).every((r) => r.isError) &&
		!existsSync(`${SITE}/README.md`) &&
		!existsSync(`${SITE}/a.txt`),
	JSON.stringify(a3.dialogs),
);

console.log(failures ? `\n${failures} FAILED` : "\nALL PASSED");
process.exit(failures ? 1 : 0);

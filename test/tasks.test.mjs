// Tasks that belong to no project: dispatcher starts them, an assistant delivers, the person accepts.
import { execSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";
import { createAgentSession, DefaultResourceLoader, SessionManager } from "@earendil-works/pi-coding-agent";
import { execReady } from "./exec-ready.mjs";
import { hcSent } from "./hc-sent.mjs";

const HOME = process.env.PIKIT_TEST_HOME;
const TMP = process.env.PIKIT_TEST_TMP;
const T = `${TMP}/tasks-test`;
const TASKS = `${T}/pi-tasks`;
const ROOT = `${T}/projects`;
const HCLOG = `${T}/hc.log`;

rmSync(T, { recursive: true, force: true });
for (const d of ["atrium-state", "ledger", "board"]) rmSync(`${HOME}/.pi/${d}`, { recursive: true, force: true });
mkdirSync(`${T}/bin`, { recursive: true });
mkdirSync(ROOT, { recursive: true });
Object.assign(process.env, {
	HOME,
	PI_ATRIUM_HOME: `${HOME}/.pi/atrium`,
	PI_ATRIUM_MEMORY: `${HOME}/.pi/memory`,
	PI_ATRIUM_LEDGER: `${HOME}/.pi/ledger`,
	PI_ATRIUM_STATE: `${HOME}/.pi/atrium-state`,
	PI_ATRIUM_BOARD: `${HOME}/.pi/board`,
	PI_ATRIUM_TASKS_ROOT: TASKS,
	PI_ATRIUM_PROJECTS_ROOT: ROOT,
	PATH: `${T}/bin:${process.env.PATH}`,
});
// HCFAIL makes hc run fail, as when herdr cannot start the assistant
const HCFAIL = `${T}/hc-fail`;
writeFileSync(`${T}/bin/hc`, `#!/bin/sh\necho "hc $*" >> ${HCLOG}\nif [ "$1" = run ] && [ -e ${HCFAIL} ]; then echo "pi-assistant: command not found" >&2; exit 1; fi\nexit 0\n`);
chmodSync(`${T}/bin/hc`, 0o755);
await execReady(`${T}/bin/hc`);

let failures = 0;
const check = (name, cond, extra = "") => {
	console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : `  ${extra}`}`);
	if (!cond) failures++;
};
const log = () => (existsSync(HCLOG) ? readFileSync(HCLOG, "utf8") : "");
/** hcSend does not wait for hc (fire and forget): wait for the send's ledger report (test/hc-sent.mjs), then look. */
const logged = async (text) => (await hcSent(`${HOME}/.pi/ledger`, HCLOG, text)).includes(text);
const progressLog = () => { try { return readFileSync(`${HOME}/.pi/atrium-state/progress.jsonl`, "utf8"); } catch { return ""; } };
const task = (id) => JSON.parse(readFileSync(`${HOME}/.pi/board/_tasks/${id}.json`, "utf8"));
const call = (name, args) => fauxAssistantMessage(fauxToolCall(name, args));

async function run(role, cwd, steps, { answers = [], terminal } = {}) {
	process.env.PI_ATRIUM_ROLE = role;
	if (terminal) process.env.HC_TERMINAL_ID = terminal;
	else delete process.env.HC_TERMINAL_ID;
	const dialogs = [];
	const ui = new Proxy({}, {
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
	const loader = new DefaultResourceLoader({ cwd, agentDir: `${HOME}/.pi/agent`, extensionFactories: [(pi) => pi.registerProvider(faux.provider)] });
	await loader.reload();
	const { session } = await createAgentSession({ cwd, agentDir: `${HOME}/.pi/agent`, resourceLoader: loader, sessionManager: SessionManager.inMemory(), model: faux.getModel() });
	await session.bindExtensions(answers.length ? { uiContext: ui, mode: "interactive" } : {});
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

const ID = "20261207-nas-disk-report";
const DIR = `${TASKS}/${ID}`;

// 1. dispatcher starts a task --------------------------------------------------------------------
const d1 = await run(
	"dispatcher",
	ROOT,
	[
		call("task_start", { title: "NAS 硬碟健康報告", brief: "查一下 NAS 每顆硬碟的 SMART 狀態，整理成報告", kind: "ops", id: ID }),
		call("task_start", { title: "NAS 硬碟健康報告", brief: "again", id: ID }),
		call("task_start", { title: "整理下載資料夾", brief: "把下載資料夾按類型整理" }),
		call("task_accept", { id: ID }),
		call("task_update", { status: "delivered", note: "x", id: ID }),
	],
	{ terminal: "t1" },
);
check("dispatcher: has task_start and task_accept, not task_update", d1.active.includes("task_start") && d1.active.includes("task_accept") && !d1.active.includes("task_update"), d1.active.join(","));
check("dispatcher prompt explains the three kinds of requests", d1.sys.includes("無專案任務") && d1.sys.includes("task_start"));
check("task_start: folder, TASK.md and board entry", existsSync(`${DIR}/TASK.md`) && task(ID).type === "task" && task(ID).status === "implementing" && task(ID).worktree === DIR, d1.results[0].text);
const taskMd = readFileSync(`${DIR}/TASK.md`, "utf8");
check("TASK.md: brief, ops guardrail, delivery rules", taskMd.includes("SMART") && taskMd.includes("先唯讀檢查") && taskMd.includes("RESULT.md"), taskMd);
check("task_start: assistant started in herdr, outliving the dispatcher", log().includes(`hc run --bg --outlive-parent --name a-${ID} --cwd ${DIR} pi-assistant`), log());
check("task_start: duplicate id refused, as an error", d1.results[1].isError === true && d1.results[1].text.includes("已經存在"), d1.results[1].text);
const autoId = JSON.parse(d1.results[2].text)[0].text.match(/任務 (\S+)「/)?.[1] ?? "";
check("task_start: id generated for a Chinese title", /^\d{8}-task-\d{6}$/.test(autoId), d1.results[2].text);
check("task_accept refused before delivery", d1.results[3].text.includes("還沒交付"), d1.results[3].text);
check("dispatcher cannot update tasks", d1.results[4].isError, d1.results[4].text);

// 2. assistant works and delivers -----------------------------------------------------------------
const a1 = await run(
	"assistant",
	DIR,
	[
		call("task_update", { status: "delivered", note: "好了" }),
		call("write", { path: `${T}/outside.txt`, content: "x" }),
		call("bash", { command: "ssh nas smartctl -a /dev/sda" }),
		call("write", { path: "RESULT.md", content: "# NAS 硬碟健康報告\n## 結論\n四顆都正常\n" }),
		call("task_update", { status: "delivered", note: "四顆都正常" }),
		call("task_update", { status: "delivered", note: "x", id: autoId }),
		call("open_pr", { id: ID, env: "staging", title: "x", body: "x" }),
	],
	{ terminal: "t5" },
);
check("assistant: can write and edit, has task_update, no project tools", ["write", "edit", "task_update"].every((t) => a1.active.includes(t)) && !["open_pr", "req_update", "task_start"].some((t) => a1.active.includes(t)), a1.active.join(","));
check("assistant: role prompt, no project memory", a1.sys.includes("你的角色：助理") && !a1.sys.includes("專案記憶（"));
check("delivery needs RESULT.md", a1.results[0].text.includes("RESULT.md"), a1.results[0].text);
check("writing outside the task folder needs approval (blocked without UI)", a1.results[1].isError && !existsSync(`${T}/outside.txt`), a1.results[1].text);
check("ssh needs approval (blocked without UI)", a1.results[2].isError, a1.results[2].text);
check("delivered: board updated, dispatcher told where RESULT.md is", task(ID).status === "delivered" && (await logged(`hc send t1 [任務] ${ID}「NAS 硬碟健康報告」：已交付`)) && log().includes(`成果在 ${DIR}`), log());
check("assistant cannot update another task", a1.results[5].text.includes("只能更新自己資料夾"), a1.results[5].text);
check("assistant cannot open PRs", a1.results[6].isError, a1.results[6].text);

// 3. person asks for changes: rework, then accept --------------------------------------------------
const d2 = await run("dispatcher", ROOT, [call("board", { view: "attention" })], { terminal: "t1" });
check("attention lists the delivered task with RESULT.md", d2.results[0].text.includes("等你確認收下的任務") && d2.results[0].text.includes(`${DIR}/RESULT.md`), d2.results[0].text);
await run("assistant", DIR, [call("task_update", { status: "implementing", note: "補上溫度" }), call("task_update", { status: "delivered", note: "已補上溫度" })], { terminal: "t5" });
check("going back after delivery counts as rework", task(ID).rework === 1, JSON.stringify(task(ID).rework));
const d3 = await run("dispatcher", ROOT, [call("task_accept", { id: ID }), call("board", { view: "all" }), call("metrics", {}), call("req_kill", { project: "_tasks", id: autoId, reason: "不用了" })], { answers: [true], terminal: "t1" });
check("accept: done, assistant told it can stop", task(ID).status === "done" && (await logged(`hc send a-${ID} 使用者已經收下`)), d3.results[0].text);
check("board shows tasks with their folder", d3.results[1].text.includes(`[任務] ${ID}`) && d3.results[1].text.includes(`資料夾：${DIR}`), d3.results[1].text);
check("metrics include delivery-to-acceptance time and task rework", d3.results[2].text.includes("任務交付到收下") && d3.results[2].text.includes("100%（1/1）"), d3.results[2].text);
check("killing a task tells its assistant, not a project owner", task(autoId).status === "killed" && (await logged(`hc send a-${autoId} 使用者決定停止這個任務`)) && !log().includes("owner-_tasks"), log());

// 3b. blocked takes a reason; a task that waits on another one is told when that one is accepted ----
const W1 = "20261208-first";
const W2 = "20261208-second";
await run("dispatcher", ROOT, [call("task_start", { title: "first", brief: "b", id: W1 }), call("task_start", { title: "second", brief: "b", id: W2 })], { terminal: "t1" });
const a2 = await run(
	"assistant",
	`${TASKS}/${W2}`,
	[
		call("task_update", { status: "blocked", note: "等第一個", reason: "dependency", waitsOn: W2 }),
		call("task_update", { status: "blocked", note: "等第一個", reason: "dependency", waitsOn: "20261208-nothing" }),
		call("task_update", { status: "blocked", note: "等第一個", reason: "dependency", waitsOn: W1 }),
	],
	{ terminal: "t6" },
);
check("task_update: a dependency on itself or a missing task is refused", a2.results[0].text.includes("不能等自己") && a2.results[1].text.includes("找不到"), a2.results[0].text + a2.results[1].text);
check("task_update: the reason is kept; waiting for another task is progress, kept for the dispatcher, not sent", task(W2).blocked?.waitsOn === W1 && a2.results[2].text.includes(`等 ${W1}（實作中），不需要你處理`) && progressLog().includes(`[任務] ${W2}「second」：等 ${W1}（實作中），不需要你處理`), a2.results[2].text);
await run("assistant", `${TASKS}/${W1}`, [call("write", { path: "RESULT.md", content: "# first\n" }), call("task_update", { status: "delivered", note: "好了" })], { terminal: "t7" });
const d5 = await run("dispatcher", ROOT, [call("board", { view: "attention" }), call("task_accept", { id: W1 }), call("task_accept", { id: W1 })], { terminal: "t1" });
check("attention: the waiting task is not the person's", d5.results[0].text.includes(`在等其他需求，不需要你處理（1）`) && !d5.results[0].text.includes("卡住，需要你決定"), d5.results[0].text);
check("accepted: the waiting task's assistant is told it can continue, once", (await logged(`hc send a-${W2} [任務] ${W2}「second」在等的 ${W1}「first」已經完成`)) && log().split(`在等的 ${W1}「first」已經完成`).length === 2 && task(W2).blocked?.told === "done", log());
const a3 = await run("assistant", `${TASKS}/${W2}`, [call("task_update", { status: "blocked", note: "要選方案", reason: "decision" }), call("task_update", { status: "implementing", note: "繼續" })], { terminal: "t6" });
check("task_update: decision reads as before; leaving blocked clears the reason", a3.results[0].text.includes("→ 卡住，需要你決定。") && !("blocked" in task(W2)), a3.results[0].text);

// 4. outside herdr ----------------------------------------------------------------------------------
// 4. outside herdr: an error before anything is made (no folder, no TASK.md, no board entry) ---------------------
const d4 = await run("dispatcher", ROOT, [call("task_start", { title: "local", brief: "b", id: "20261207-local-only" })]);
check(
	"outside herdr: an error (not_in_herdr), no folder, TASK.md or board entry left behind",
	d4.results[0].isError === true && d4.results[0].text.includes("not_in_herdr") && !existsSync(`${TASKS}/20261207-local-only`) && !existsSync(`${HOME}/.pi/board/_tasks/20261207-local-only.json`),
	d4.results[0].text,
);

// 4b. every other way task_start fails is an error too ------------------------------------------------
mkdirSync(`${TASKS}/20261207-folder-taken`, { recursive: true });
writeFileSync(HCFAIL, "");
const d4b = await run(
	"dispatcher",
	ROOT,
	[
		call("task_start", { title: "bad", brief: "b", id: "Bad ID!" }),
		call("task_start", { title: "taken", brief: "b", id: "20261207-folder-taken" }),
		call("task_start", { title: "herdr fails", brief: "b", id: "20261207-hc-fails" }),
	],
	{ terminal: "t1" },
);
rmSync(HCFAIL);
check("task_start: an invalid id is an error", d4b.results[0].isError === true && d4b.results[0].text.includes("任務 id 格式不對"), d4b.results[0].text);
check("task_start: a folder already there is an error, the folder left as it was", d4b.results[1].isError === true && d4b.results[1].text.includes("已經存在") && !existsSync(`${TASKS}/20261207-folder-taken/TASK.md`), d4b.results[1].text);
check("task_start: hc run failing is an error (start_failed) with herdr's message", d4b.results[2].isError === true && d4b.results[2].text.includes("start_failed") && d4b.results[2].text.includes("pi-assistant: command not found"), d4b.results[2].text);
const d4c = await run("owner", ROOT, [call("task_start", { title: "x", brief: "b" })], { terminal: "t1" });
check("task_start: anyone but the dispatcher gets an error", d4c.results[0].isError === true, d4c.results[0].text);

// 5. the assistant never changes a project's main checkout: refused, pointed to the owner; reading still works --
const sh = (c, cwd) => execSync(c, { cwd, stdio: "pipe", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } }).toString();
const SHOP = `${ROOT}/shop`;
const DEEP = `${ROOT}/clients/acme`;
for (const dir of [SHOP, DEEP]) {
	mkdirSync(dir, { recursive: true });
	writeFileSync(`${dir}/app.rb`, "puts 1\n");
	sh("git init -q -b main && git add . && git commit -qm init", dir);
}
const shopState = () => sh("git rev-parse HEAD; git status --porcelain --untracked-files=all", SHOP);
const before = shopState();
const a5 = await run(
	"assistant",
	DIR,
	[
		call("write", { path: `${SHOP}/new.rb`, content: "x" }),
		call("edit", { path: `${SHOP}/app.rb`, edits: [{ oldText: "puts 1", newText: "puts 2" }] }),
		call("bash", { command: `printf x >> ${SHOP}/app.rb` }),
		call("bash", { command: `cd ${SHOP} && printf x >> app.rb` }),
		call("bash", { command: `pushd ${SHOP} && touch y.rb` }),
		call("write", { path: `${DEEP}/new.rb`, content: "x" }),
		call("bash", { command: `git -C ${SHOP} commit --no-verify -qam x` }),
		call("bash", { command: "git commit -n -qm x" }),
		call("bash", { command: "git -c core.hooksPath=/dev/null commit -qm x" }),
		call("bash", { command: "PI_ATRIUM_ALLOW_MAIN_COMMIT=1 git commit -qm x" }),
		call("read", { path: `${SHOP}/app.rb` }),
		call("bash", { command: `cat ${SHOP}/app.rb` }),
	],
	{ terminal: "t5" },
);
check(
	"assistant: write / edit / bash into a project's main checkout (also via cd, pushd, a deeper repo) refused, pointed to the owner through task_update",
	a5.results.slice(0, 6).every((r) => r.isError && r.text.includes("主 checkout") && r.text.includes("task_update") && r.text.includes("負責人")) &&
		shopState() === before &&
		!existsSync(`${DEEP}/new.rb`),
	JSON.stringify(a5.results.slice(0, 6)),
);
check(
	"assistant: ways past the pre-commit hook refused (--no-verify, -n, core.hooksPath, PI_ATRIUM_ALLOW_MAIN_COMMIT)",
	a5.results.slice(6, 10).every((r) => r.isError && r.text.includes("pre-commit hook")),
	JSON.stringify(a5.results.slice(6, 10)),
);
check(
	"assistant: reading a project's main checkout still works (read, cat)",
	!a5.results[10]?.isError && a5.results[10].text.includes("puts 1") && !a5.results[11]?.isError && a5.results[11].text.includes("puts 1"),
	JSON.stringify(a5.results.slice(10)),
);

// its own task folder stays its own, even when it made it a git repo
const OWN = `${TASKS}/20261214-script`;
mkdirSync(OWN, { recursive: true });
sh("git init -q -b main", OWN);
const a6 = await run("assistant", OWN, [call("write", { path: "run.sh", content: "echo hi\n" }), call("bash", { command: "printf x >> notes.md && git add run.sh" })], { terminal: "t5" });
check(
	"assistant: its own task folder is writable even as a git repo",
	a6.results.every((r) => !r.isError) && existsSync(`${OWN}/run.sh`) && existsSync(`${OWN}/notes.md`),
	JSON.stringify(a6.results),
);

console.log(failures ? `\n${failures} FAILED` : "\nALL PASSED");
process.exit(failures ? 1 : 0);

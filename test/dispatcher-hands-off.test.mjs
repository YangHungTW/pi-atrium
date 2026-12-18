// The dispatcher only reads and hands on (extensions/dispatch.ts, extensions/roles.ts): no bash, edit or write;
// a project's request goes to its owner, one that belongs to no project to an assistant; when that cannot be
// done the tool says why, and nothing in the project changes.
import { execSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";
import { createAgentSession, DefaultResourceLoader, SessionManager } from "@earendil-works/pi-coding-agent";
import { execReady } from "./exec-ready.mjs";
import { hcSent } from "./hc-sent.mjs";
import { INTRUDERS, intruderCalls, intruders } from "./intruders.mjs";

const HOME = process.env.PIKIT_TEST_HOME;
const TMP = process.env.PIKIT_TEST_TMP;
const T = `${TMP}/hands-off`;
const ROOT = `${T}/projects`;
const SHOP = `${ROOT}/shop`;
const TASKS = `${T}/pi-tasks`;
const HCLOG = `${T}/hc.log`;
// the fake herdr: one file per running terminal (its name), holding its folder
const TERMS = `${T}/terms`;
const DOWN = `${T}/hc-down`;
const RUNFAIL = `${T}/hc-runfail`;

rmSync(T, { recursive: true, force: true });
for (const d of ["atrium-state", "ledger", "board"]) rmSync(`${HOME}/.pi/${d}`, { recursive: true, force: true });
for (const d of [`${T}/bin`, `${T}/nohc`, TERMS, SHOP, `${ROOT}/web`, `${T}/elsewhere`]) mkdirSync(d, { recursive: true });
for (const repo of [SHOP, `${ROOT}/web`]) {
	execSync("git init -q -b main && git config user.email t@t && git config user.name t && echo a > app.rb && git add . && git commit -qm init", { cwd: repo });
}
delete process.env.PI_ATRIUM_OFFICE;
// without any hc (also not a real one further down PATH: the test never reaches a real herdr)
const BASE_PATH = process.env.PATH.split(":").filter((d) => d && !existsSync(`${d}/hc`)).join(":");
Object.assign(process.env, {
	HOME,
	PI_ATRIUM_HOME: `${HOME}/.pi/atrium`,
	PI_ATRIUM_MEMORY: `${HOME}/.pi/memory`,
	PI_ATRIUM_LEDGER: `${HOME}/.pi/ledger`,
	PI_ATRIUM_STATE: `${HOME}/.pi/atrium-state`,
	PI_ATRIUM_BOARD: `${HOME}/.pi/board`,
	PI_ATRIUM_TASKS_ROOT: TASKS,
	PI_ATRIUM_PROJECTS_ROOT: ROOT,
});
writeFileSync(
	`${T}/bin/hc`,
	`#!/bin/bash
printf 'hc' >> ${HCLOG}; printf ' %s' "$@" >> ${HCLOG}; echo >> ${HCLOG}
if [ -e ${DOWN} ]; then echo '{"error":{"kind":"unavailable","message":"herdr server is not running"}}' >&2; exit 1; fi
case "$1" in
  get) if [ -e "${TERMS}/$2" ]; then printf '{"name":"%s","cwd":"%s"}\\n' "$2" "$(cat "${TERMS}/$2")"; exit 0; fi
       printf '{"error":{"kind":"not_found","message":"no terminal \\\\"%s\\\\""}}\\n' "$2" >&2; exit 3 ;;
  send) [ -e "${TERMS}/$2" ] && exit 0
        printf '{"error":{"kind":"not_found","message":"no terminal \\\\"%s\\\\""}}\\n' "$2" >&2; exit 3 ;;
  run) if [ -e ${RUNFAIL} ]; then echo '{"error":{"kind":"spawn_failed","message":"pi-owner: command not found"}}' >&2; exit 1; fi
       name=""; cwd=""; while [ $# -gt 0 ]; do case "$1" in --name) name="$2"; shift ;; --cwd) cwd="$2"; shift ;; esac; shift; done
       printf '%s' "$cwd" > "${TERMS}/$name"; exit 0 ;;
  ls) printf '{"terminals":['; sep=""; for f in ${TERMS}/*; do [ -e "$f" ] || continue; printf '%s{"name":"%s","address":"t9","status":"working","cwd":"%s"}' "$sep" "$(basename "$f")" "$(cat "$f")"; sep=","; done; echo ']}' ;;
esac
exit 0
`,
);
chmodSync(`${T}/bin/hc`, 0o755);
await execReady(`${T}/bin/hc`);

let failures = 0;
const check = (name, cond, extra = "") => {
	console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : `  ${extra}`}`);
	if (!cond) failures++;
};
const show = (x) => JSON.stringify(x);
const log = () => (existsSync(HCLOG) ? readFileSync(HCLOG, "utf8") : "");
const ledger = () =>
	readdirSync(`${HOME}/.pi/ledger`)
		.flatMap((f) => readFileSync(`${HOME}/.pi/ledger/${f}`, "utf8").split("\n").filter(Boolean))
		.map((l) => JSON.parse(l));
const git = (repo) => execSync("git rev-parse HEAD; git status --porcelain --untracked-files=all", { cwd: repo, encoding: "utf8" });
const call = (name, args) => fauxAssistantMessage(fauxToolCall(name, args));

async function run(steps, { terminal = "t1", path = `${T}/bin`, extensions = [], role = "dispatcher", cwd = ROOT, ui } = {}) {
	process.env.PI_ATRIUM_ROLE = role;
	process.env.PATH = `${path}:${BASE_PATH}`;
	if (terminal) process.env.HC_TERMINAL_ID = terminal;
	else delete process.env.HC_TERMINAL_ID;
	const faux = fauxProvider({ provider: "faux", models: [{ id: "faux-1" }] });
	faux.setResponses([...steps, fauxAssistantMessage("done")]);
	const loader = new DefaultResourceLoader({ cwd, agentDir: `${HOME}/.pi/agent`, extensionFactories: [(pi) => pi.registerProvider(faux.provider), ...extensions] });
	await loader.reload();
	const { session } = await createAgentSession({ cwd, agentDir: `${HOME}/.pi/agent`, resourceLoader: loader, sessionManager: SessionManager.inMemory(), model: faux.getModel() });
	await session.bindExtensions(ui ? { uiContext: ui, mode: "interactive" } : {});
	const active = session.agent.state.tools.map((t) => t.name);
	const results = [];
	session.subscribe((e) => {
		if (e.type === "tool_execution_end") results.push({ name: e.toolName, isError: e.isError, text: show(e.result?.content ?? e.result) });
	});
	await session.prompt("go");
	session.dispose();
	return { active, results };
}

const shopBefore = git(SHOP);
const webBefore = git(`${ROOT}/web`);

// 1. what the dispatcher has ----------------------------------------------------------------------
const t = await run([
	call("bash", { command: "printf x >> app.rb && git -C shop commit -qam 'dispatcher did it'" }),
	call("write", { path: `${SHOP}/new.rb`, content: "x" }),
	call("edit", { path: `${SHOP}/app.rb`, edits: [{ oldText: "a", newText: "b" }] }),
]);
check(
	"dispatcher: tools are read, grep, find, ls and the dispatch tools; no bash, edit or write",
	!["bash", "edit", "write"].some((x) => t.active.includes(x)) &&
		["read", "grep", "find", "ls", "owner_dispatch", "agent_send", "terminals", "task_start", "projects_list"].every((x) => t.active.includes(x)),
	t.active.join(","),
);
check("dispatcher: bash, write and edit calls all fail", t.results.length === 3 && t.results.every((r) => r.isError), show(t.results));

// 1b. an allowlist: exactly its tools, and anything else that gets in is blocked and written down -----------------
const DISPATCHER_TOOLS = ["read", "grep", "find", "ls", "projects_list", "board", "req_verify", "stage_approve", "req_kill", "metrics", "impossible", "task_start", "task_accept", "owner_dispatch", "agent_send", "terminals"];
const same = (a, b) => show([...a].sort()) === show([...b].sort());
const ix = intruders();
const ti = await run([intruderCalls(fauxAssistantMessage, fauxToolCall)], { extensions: [ix.extension] });
check("dispatcher: active tools at session start are exactly the allowlist (other extensions' tools left out)", same(ti.active, DISPATCHER_TOOLS), ti.active.join(","));
check("dispatcher: active tools when the run starts are exactly the allowlist", same(ix.seen.atStart ?? [], DISPATCHER_TOOLS), show(ix.seen.atStart));
const blockedD = INTRUDERS.map((n) => ti.results.find((r) => r.name === n));
check(
	"dispatcher: mcp__*, codemode, tool_search, another extension's tool and a late tool are all blocked, none ran",
	blockedD.every((r) => r?.isError && r.text.includes("總管只能用自己的工具")) && !ti.results.some((r) => r.text.includes("RAN")),
	show(ti.results),
);
check(
	"dispatcher: each blocked call is in the ledger (rule tool-allowlist)",
	INTRUDERS.every((n) => ledger().some((e) => e.rule === "tool-allowlist" && e.decision === "blocked" && e.detail === `dispatcher ${n}`)),
	show(ledger().filter((e) => e.rule === "tool-allowlist")),
);

// 2. a project's request goes to its owner ----------------------------------------------------------
const REQ = "購物車加上優惠券：結帳頁可以輸入代碼";
const d1 = await run([call("owner_dispatch", { project: "shop", request: REQ })]);
const started = log().split("\n").find((l) => l.startsWith("hc run "));
check(
	"project request: owner-shop started in the project with the request (hc run --bg --outlive-parent … pi-owner)",
	!d1.results[0]?.isError && started === `hc run --bg --outlive-parent --name owner-shop --cwd ${SHOP} pi-owner ${REQ}` && d1.results[0].text.includes("owner-shop"),
	`${show(d1.results)}\n${log()}`,
);
writeFileSync(HCLOG, "");
const d2 = await run([call("owner_dispatch", { project: "shop", request: "再加上到期日" })]);
check(
	"project request, owner already running: sent to it (hc send), no second owner",
	!d2.results[0]?.isError && log().includes("hc send owner-shop 再加上到期日") && !log().includes("hc run"),
	`${show(d2.results)}\n${log()}`,
);
check(
	"ledger: each dispatch recorded (started, then sent)",
	show(ledger().filter((e) => e.type === "dispatch").map((e) => [e.project, e.to, e.action, e.ok])) === show([["shop", "owner-shop", "started", true], ["shop", "owner-shop", "sent", true]]),
	show(ledger().filter((e) => e.type === "dispatch")),
);

// 3. a request that belongs to no project goes to an assistant ----------------------------------------
writeFileSync(HCLOG, "");
const ID = "20261210-nas-disk-report";
const k = await run([call("task_start", { title: "NAS 硬碟健康報告", brief: "查 NAS 的硬碟狀態，寫成報告", kind: "research", id: ID })]);
check(
	"non-project request: an assistant (pi-assistant) started in the task folder",
	!k.results[0]?.isError && log().includes(`hc run --bg --outlive-parent --name a-${ID} --cwd ${TASKS}/${ID} pi-assistant`) && existsSync(`${TASKS}/${ID}/TASK.md`),
	`${show(k.results)}\n${log()}`,
);
const s = await run([call("agent_send", { name: `a-${ID}`, text: "報告加上 SMART 數值" }), call("agent_send", { name: "w-shop-x", text: "直接改" }), call("terminals", {})]);
check(
	"agent_send: to the assistant sent; to a worker refused (only owners, assistants, the admin); terminals lists them",
	!s.results[0]?.isError && log().includes(`hc send a-${ID} 報告加上 SMART 數值`) && s.results[1]?.isError && !log().includes("hc send w-shop-x") && s.results[2]?.text.includes("owner-shop") && s.results[2].text.includes(`a-${ID}`),
	`${show(s.results)}\n${log()}`,
);

// 4. the four ways a dispatch fails: each says why, and nothing is started --------------------------
writeFileSync(HCLOG, "");
const f1 = await run([call("owner_dispatch", { project: "nope", request: "x" })]);
check("failure unknown_project: no such project, nothing asked of herdr", f1.results[0]?.isError && f1.results[0].text.includes("unknown_project") && f1.results[0].text.includes("找不到專案") && log() === "", show(f1.results));
check(
	"failure unknown_project: check the name with projects_list and ask the person; not pointed to task_start",
	f1.results[0].text.includes("projects_list") && f1.results[0].text.includes("向使用者確認") && f1.results[0].text.includes("不要改用 task_start") && !/用 task_start/.test(f1.results[0].text.replace("不要改用 task_start", "")),
	show(f1.results),
);

const f2 = await run([call("owner_dispatch", { project: "web", request: "x" })], { terminal: null });
writeFileSync(DOWN, "");
const f2b = await run([call("owner_dispatch", { project: "web", request: "x" })]);
rmSync(DOWN);
const f2c = await run([call("owner_dispatch", { project: "web", request: "x" })], { path: `${T}/nohc` });
check(
	"failure not_in_herdr: outside herdr, herdr's server down, or no hc at all; each says so",
	[f2, f2b, f2c].every((r) => r.results[0]?.isError && r.results[0].text.includes("not_in_herdr") && r.results[0].text.includes("不要自己做")),
	show([f2.results, f2b.results, f2c.results]),
);

writeFileSync(`${TERMS}/owner-web`, `${T}/elsewhere`);
const f3 = await run([call("owner_dispatch", { project: "web", request: "x" })]);
rmSync(`${TERMS}/owner-web`);
check(
	"failure name_conflict: owner-web runs in another folder; not sent to it, not started again",
	f3.results[0]?.isError && f3.results[0].text.includes("name_conflict") && f3.results[0].text.includes(`${T}/elsewhere`) && !log().includes("hc send owner-web") && !log().includes("hc run"),
	`${show(f3.results)}\n${log()}`,
);

writeFileSync(RUNFAIL, "");
const f4 = await run([call("owner_dispatch", { project: "web", request: "x" })]);
rmSync(RUNFAIL);
check(
	"failure start_failed: hc run fails; the error says why (hc's own message)",
	f4.results[0]?.isError && f4.results[0].text.includes("start_failed") && f4.results[0].text.includes("pi-owner: command not found") && !existsSync(`${TERMS}/owner-web`),
	show(f4.results),
);
check(
	"ledger: the failed dispatches recorded with ok false",
	ledger().filter((e) => e.type === "dispatch" && e.ok === false).length === 6,
	show(ledger().filter((e) => e.type === "dispatch" && e.ok === false)),
);

// 5. after all of it the projects' main checkouts are as they were ----------------------------------
check("main checkout unchanged: HEAD and git status of both projects as before", git(SHOP) === shopBefore && git(`${ROOT}/web`) === webBefore, `${git(SHOP)}\n${git(`${ROOT}/web`)}`);

// 7. the dispatcher outside herdr: the status bar says so for as long as it runs, and a warning once ----------------
const statuses = [];
const notes = [];
// a plain object: pi copies the UI context's own properties (a Proxy would lose them)
const ui = { setStatus: (key, v) => statuses.push([key, v]), notify: (m, level) => notes.push([m, level]), confirm: async () => false };
await run([], { terminal: null, ui });
check(
	"outside herdr: status bar 總管 · 不在 herdr（無法派工）, and a warning",
	statuses.some(([k, v]) => k === "pi-atrium-role" && v === "總管 · 不在 herdr（無法派工）") && notes.some(([m, level]) => level === "warning" && m.includes("不在 herdr")),
	show([statuses, notes]),
);
statuses.length = 0;
notes.length = 0;
await run([], { terminal: "t1", ui });
check("in herdr: the status bar names the dispatcher and its terminal (t1), no warning", statuses.some(([k, v]) => k === "pi-atrium-role" && v.includes("t1") && !v.includes("不在 herdr")) && !notes.some(([m]) => m.includes("不在 herdr")), show([statuses, notes]));

// 8. bin/pi-dispatcher refuses to start outside herdr, unless only looking or asking pi about itself ----------------
const REPO = new URL("..", import.meta.url).pathname;
const FAKE_PI = `${T}/fake-pi`;
writeFileSync(FAKE_PI, `#!/bin/sh\necho "$PI_ATRIUM_ROLE $*" >> ${T}/fake-pi.args\n`);
chmodSync(FAKE_PI, 0o755);
await execReady(FAKE_PI);
writeFileSync(`${T}/atrium.env`, "export PI_ATRIUM_PROVIDER=''\n");
const launch = (args, env = {}) => {
	rmSync(`${T}/fake-pi.args`, { force: true });
	const base = { ...process.env, PATH: BASE_PATH, PI_ATRIUM_ENV: `${T}/atrium.env`, PI_ATRIUM_PI_BIN: FAKE_PI };
	delete base.HC_TERMINAL_ID;
	delete base.PI_ATRIUM_ALLOW_NO_HERDR;
	delete base.PI_ATRIUM_ENGINE;
	delete base.PI_ATRIUM_DATA;
	const r = spawnSync(`${REPO}bin/pi-dispatcher`, args, { encoding: "utf8", env: { ...base, ...env } });
	return { ...r, pi: existsSync(`${T}/fake-pi.args`) ? readFileSync(`${T}/fake-pi.args`, "utf8") : "" };
};
const l1 = launch(["hi"]);
check("pi-dispatcher without HC_TERMINAL_ID: exit 1, says to start it in Herdr, pi never runs", l1.status === 1 && l1.stderr.includes("Herdr App") && l1.stderr.includes("PI_ATRIUM_ALLOW_NO_HERDR=1") && l1.pi === "", `${l1.status} ${l1.stderr}`);
const l2 = launch(["hi"], { PI_ATRIUM_ALLOW_NO_HERDR: "1" });
check("pi-dispatcher with PI_ATRIUM_ALLOW_NO_HERDR=1: starts (to look at the board)", l2.status === 0 && l2.pi === "dispatcher hi\n", `${l2.status} ${l2.stderr} ${l2.pi}`);
const l3 = ["--version", "--help", "-h", "--list-models"].map((a) => launch([a]));
check("pi-dispatcher --version, --help, -h, --list-models: run outside herdr too", l3.every((r, i) => r.status === 0 && r.pi === `dispatcher ${["--version", "--help", "-h", "--list-models"][i]}\n`), show(l3.map((r) => [r.status, r.stderr, r.pi])));
const l4 = launch(["hi"], { HC_TERMINAL_ID: "t1" });
check("pi-dispatcher in herdr (HC_TERMINAL_ID): starts as before", l4.status === 0 && l4.pi === "dispatcher hi\n" && l4.stderr === "", `${l4.status} ${l4.stderr} ${l4.pi}`);

process.exit(failures ? 1 : 0);

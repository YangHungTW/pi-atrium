// pi-atrium v0.3: contract, evidence, backpressure, kill, rework, experiments, metrics, IMPOSSIBLE.
import { execSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";
import { createAgentSession, DefaultResourceLoader, SessionManager } from "@earendil-works/pi-coding-agent";
import { execReady } from "./exec-ready.mjs";

const HOME = process.env.PIKIT_TEST_HOME;
const TMP = process.env.PIKIT_TEST_TMP;
const T = `${TMP}/verify`;
const ROOT = `${T}/projects`;
const SHOP = `${ROOT}/shop`;
const WTS = `${T}/wts`;
const HCLOG = `${T}/hc.log`;
const GHLOG = `${T}/gh.log`;

rmSync(T, { recursive: true, force: true });
for (const d of ["atrium-state", "ledger", "board", "memory", "impossible.json"]) rmSync(`${HOME}/.pi/${d}`, { recursive: true, force: true });
mkdirSync(`${T}/bin`, { recursive: true });
Object.assign(process.env, {
	HOME,
	PI_ATRIUM_HOME: `${HOME}/.pi/atrium`,
	PI_ATRIUM_MEMORY: `${HOME}/.pi/memory`,
	PI_ATRIUM_LEDGER: `${HOME}/.pi/ledger`,
	PI_ATRIUM_STATE: `${HOME}/.pi/atrium-state`,
	PI_ATRIUM_BOARD: `${HOME}/.pi/board`,
	PI_ATRIUM_IMPOSSIBLE: `${HOME}/.pi/impossible.json`,
	PI_ATRIUM_PROJECTS_ROOT: ROOT,
	PI_ATRIUM_WORKTREES: WTS,
	PI_ATRIUM_MAX_AWAITING: "1",
	PI_OWNER_MODEL: "model-a",
	PI_WORKER_MODEL: "model-b",
	PATH: `${T}/bin:${process.env.PATH}`,
	GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t",
});
writeFileSync(`${T}/bin/hc`, `#!/bin/sh\necho "hc $*" >> ${HCLOG}\nexit 0\n`);
writeFileSync(
	`${T}/bin/gh`,
	`#!/bin/sh\necho "gh $*" >> ${GHLOG}\ncase "$1 $2" in\n "pr create") while [ $# -gt 0 ]; do [ "$1" = "--body-file" ] && cat "$2" >> ${GHLOG}; shift; done; n=$(wc -l < ${GHLOG}); echo "https://github.com/acme/shop/pull/$n";;\n "pr view") echo "\${FAKE_GH_STATE:-OPEN}";;\nesac\nexit 0\n`,
);
const APPLOG = `${T}/herdr-app.log`;
writeFileSync(`${T}/bin/herdr-app`, `#!/bin/sh\necho "herdr-app $*" >> ${APPLOG}\n[ "$2 $4" = "layout.switch missing" ] && exit 1\nexit 0\n`);
for (const b of ["hc", "gh", "herdr-app"]) chmodSync(`${T}/bin/${b}`, 0o755);
await execReady(...["hc", "gh", "herdr-app"].map((b) => `${T}/bin/${b}`));

const sh = (c, cwd) => execSync(c, { cwd, stdio: "pipe" }).toString();
mkdirSync(`${T}/remotes`, { recursive: true });
sh("git init -q --bare -b main shop.git", `${T}/remotes`);
mkdirSync(SHOP, { recursive: true });
sh(`git init -q -b main && git remote add origin ${T}/remotes/shop.git`, SHOP);
writeFileSync(`${SHOP}/README.md`, "# Shop\n");
sh("git add . && git commit -qm init && git push -q origin main && git push -q origin main:staging && git revert --no-edit HEAD -q 2>/dev/null; true", SHOP);
writeFileSync(`${SHOP}/README.md`, "# Shop\n");
sh("git add . && git commit -qm 'Revert \"bad change\"' --allow-empty && git push -q origin main", SHOP);
mkdirSync(`${SHOP}/.pi-task`, { recursive: true });
writeFileSync(`${SHOP}/.pi-task/project.json`, JSON.stringify({ provider: "github", gate: { commands: ["test -f README.md"] } }));

let failures = 0;
const check = (name, cond, extra = "") => {
	console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : `  ${extra}`}`);
	if (!cond) failures++;
};
const log = (f) => (existsSync(f) ? readFileSync(f, "utf8") : "");
/** hc sends are fire-and-forget: wait (up to 5 s) until the fake hc has logged one, instead of a fixed pause. */
async function logged(f, text) {
	for (let i = 0; i < 50 && !log(f).includes(text); i++) await new Promise((r) => setTimeout(r, 100));
	return log(f);
}
const board = (id) => JSON.parse(readFileSync(`${HOME}/.pi/board/shop/${id}.json`, "utf8"));
const setBoard = (id, f) => {
	const r = board(id);
	f(r);
	writeFileSync(`${HOME}/.pi/board/shop/${id}.json`, JSON.stringify(r));
};
const call = (name, args) => fauxAssistantMessage(fauxToolCall(name, args));

async function run(role, cwd, steps, { answers = [], terminal, prompt = "go", withUi = false } = {}) {
	process.env.PI_ATRIUM_ROLE = role;
	if (terminal) process.env.HC_TERMINAL_ID = terminal;
	else delete process.env.HC_TERMINAL_ID;
	const dialogs = [];
	const notes = [];
	// notify is a real property: pi copies the UI context with a spread, which keeps only own properties
	const ui = new Proxy({ notify: (message, level) => notes.push({ message, level }) }, {
		get: (t, prop) =>
			prop === "confirm"
				? async (title, message, opts) => {
						dialogs.push({ title, message, opts });
						return answers.shift() ?? false;
					}
				: (t[prop] ?? (() => undefined)),
	});
	const faux = fauxProvider({ provider: "faux", models: [{ id: "faux-1" }] });
	faux.setResponses([...steps.map((s) => async () => (typeof s === "function" ? s() : s)), fauxAssistantMessage("done")]);
	const loader = new DefaultResourceLoader({ cwd, agentDir: `${HOME}/.pi/agent`, extensionFactories: [(pi) => pi.registerProvider(faux.provider)] });
	await loader.reload();
	const { session } = await createAgentSession({ cwd, agentDir: `${HOME}/.pi/agent`, resourceLoader: loader, sessionManager: SessionManager.inMemory(), model: faux.getModel() });
	await session.bindExtensions(answers.length || withUi ? { uiContext: ui, mode: "interactive" } : {});
	const active = session.agent.state.tools.map((t) => t.name);
	const results = [];
	session.subscribe((e) => {
		if (e.type === "tool_execution_end") results.push({ isError: e.isError, text: JSON.stringify(e.result?.content ?? e.result) });
	});
	await session.prompt(prompt);
	await new Promise((r) => setTimeout(r, 300));
	session.dispose();
	return { results, active, dialogs, notes };
}

const A = "20261206-alpha";
const B = "20261206-beta";
const X = "20261206-exp";
const wt = (id) => `${WTS}/shop/req-${id}`;
const commit = (id, file, lines = 3) => {
	writeFileSync(`${wt(id)}/${file}`, Array.from({ length: lines }, (_, i) => `l${i}`).join("\n") + "\n");
	sh(`git add . && git commit -qm 'Add ${file}'`, wt(id));
};

// 0. a dispatcher has run once, so owners know where to report
await run("dispatcher", ROOT, [], { terminal: "t1" });

// 1. contract ----------------------------------------------------------------------------
const o1 = await run(
	"owner",
	SHOP,
	[
		call("req_update", { id: A, status: "planning", title: "Alpha", note: "n" }),
		call("req_update", { id: A, status: "plan_review", note: "n" }),
		call("req_define", { id: A, goal: "g", guardrails: [], done: [], checks: [], constraints: [] }),
		call("req_define", { id: A, kind: "experiment", goal: "g", guardrails: [], done: ["d"], checks: [], constraints: [], metric: "m", scope: "s", killBy: "2020-01-01" }),
		call("req_define", { id: A, kind: "experiment", goal: "g", guardrails: [], done: ["d"], checks: [], constraints: [], scope: "s", killBy: "2099-01-01" }),
		call("req_define", {
			id: A,
			goal: "Alpha 功能上線",
			guardrails: ["不改 README.md"],
			done: ["alpha.rb 存在", "alpha 測試通過"],
			checks: ["test -f alpha.rb", "grep -q l0 alpha.rb"],
			constraints: ["真正：需要客戶簽核", "假設：要先寫設計文件"],
		}),
		call("req_update", { id: A, status: "plan_review", note: "請確認" }),
		call("req_update", { id: A, status: "killed", note: "x" }),
	],
	{ terminal: "t2" },
);
check("owner: has req_define, impossible", ["req_define", "impossible"].every((t) => o1.active.includes(t)), o1.active.join(","));
check("plan_review without a contract is refused", o1.results[1].text.includes("req_define"), o1.results[1].text);
check("contract needs at least one done condition", o1.results[2].text.includes("至少要有一條"), o1.results[2].text);
check("experiment: kill date in the past refused", o1.results[3].text.includes("不能在過去"), o1.results[3].text);
check("experiment: metric required", o1.results[4].text.includes("metric"), o1.results[4].text);
const reqMd = readFileSync(`${SHOP}/.pi-task/req/${A}/REQ.md`, "utf8");
check("REQ.md has goal, guardrails, done, checks, real constraints", ["Alpha 功能上線", "不改 README.md", "- [ ] alpha.rb 存在", "`test -f alpha.rb`", "真正：需要客戶簽核", "做法由你決定"].every((x) => reqMd.includes(x)), reqMd);
check(".pi-task excluded even before any worktree", readFileSync(`${SHOP}/.git/info/exclude`, "utf8").includes(".pi-task/"));
check("plan_review accepted with a contract", o1.results[6].text.includes("計畫待你確認"), o1.results[6].text);
check("owner cannot kill (person decides)", o1.results[7].text.includes("使用者的決定"), o1.results[7].text);

// 2. checks + evidence ---------------------------------------------------------------------
const o2 = await run(
	"owner",
	SHOP,
	[
		call("req_worktree", { id: A }),
		call("req_update", { id: A, status: "implementing", note: "n" }),
		() => call("run_gate", { dir: wt(A), req: A }), // alpha.rb missing -> req checks fail
		() => {
			commit(A, "alpha.rb");
			return call("run_gate", { dir: wt(A), req: A });
		},
		call("open_pr", { id: A, env: "staging", title: "Alpha", body: "做了 Alpha" }),
	],
	{ answers: [true, true, true], terminal: "t2" },
);
check("gate approval, then separate approval for requirement checks", o2.dialogs[0]?.message.includes("test -f README.md") && o2.dialogs[1]?.title.includes("需求檢查") && o2.dialogs[1]?.message.includes("grep -q l0 alpha.rb"), JSON.stringify(o2.dialogs.slice(0, 2)));
check("failing requirement check fails the run", o2.results[2].text.includes("沒有通過") && o2.results[2].text.includes("需求檢查未通過"), o2.results[2].text);
check("passing run records evidence on the board", o2.results[3].text.includes("全部通過") && board(A).evidence?.reqChecks?.passed === 2 && board(A).evidence.gate === true, JSON.stringify(board(A).evidence));
check("PR approval dialog shows definition of done and checks", o2.dialogs[2]?.message.includes("需求檢查：2/2") && o2.dialogs[2]?.message.includes("alpha.rb 存在"), JSON.stringify(o2.dialogs[2]));
check("PR body carries definition of done and evidence", log(GHLOG).includes("### 完成定義") && log(GHLOG).includes("2/2 通過") && log(GHLOG).includes("需求：shop/" + A), log(GHLOG));
check("PR records the commit it was checked at", board(A).prs.staging?.commit === sh("git rev-parse HEAD", wt(A)).trim());

// 3. backpressure (limit 1: Alpha's staging PR is waiting) -------------------------------------
const o3 = await run(
	"owner",
	SHOP,
	[
		call("req_update", { id: B, status: "planning", title: "Beta", note: "n" }),
		call("req_define", { id: B, goal: "g", guardrails: [], done: ["d"], checks: [], constraints: [] }),
		call("req_worktree", { id: B }),
		() => {
			commit(B, "beta.rb");
			return call("open_pr", { id: B, env: "staging", title: "Beta", body: "b" });
		},
	],
	{ answers: [true], terminal: "t2" },
);
check("open_pr refused when verification queue is full", o3.results[3].text.includes("驗證佇列已滿"), o3.results[3].text);
const fullSent = await logged(HCLOG, "已經有 1 個 PR 在等你驗證");
check("dispatcher told which PRs wait for the person", fullSent.includes("已經有 1 個 PR 在等你驗證") && fullSent.includes(`shop/${A}`), fullSent);
check("nothing pushed for the blocked PR", !sh("git branch -a", `${T}/remotes/shop.git`).includes(B));

// 4. rework counting: staging problem sends Alpha back -------------------------------------------
const o4 = await run("owner", SHOP, [call("req_update", { id: A, status: "implementing", note: "staging 發現問題" })], { terminal: "t2" });
check("going back after a PR counts as rework", board(A).rework === 1, JSON.stringify(board(A).rework));

// 5. experiment overdue + attention + kill -------------------------------------------------------
await run("owner", SHOP, [
	call("req_update", { id: X, status: "planning", title: "實驗：推薦欄", note: "n" }),
	call("req_define", { id: X, kind: "experiment", goal: "試試推薦欄", guardrails: [], done: ["上線到 5% 使用者"], checks: [], constraints: [], metric: "點擊率 > 2%", scope: "5% 使用者，feature flag", killBy: "2099-12-31" }),
	call("req_update", { id: X, status: "implementing", note: "n" }),
], { terminal: "t2" });
setBoard(X, (r) => (r.spec.killBy = "2026-12-01")); // time passes
const d1 = await run(
	"dispatcher",
	ROOT,
	[
		call("board", { view: "attention" }),
		call("req_kill", { project: "shop", id: X, reason: "點擊率 0.4%，沒達標" }),
		call("metrics", {}),
		call("impossible", { action: "list" }),
	],
	{ answers: [true], terminal: "t1" },
);
check("dispatcher: has req_kill, metrics, impossible", ["req_kill", "metrics", "impossible"].every((t) => d1.active.includes(t)), d1.active.join(","));
const att = d1.results[0].text;
check("attention: PRs to verify listed first", att.indexOf("等你驗證的 PR") >= 0 && att.indexOf("等你驗證的 PR") < att.indexOf("已過殺掉日期"), att);
check("attention: overdue experiment with metric", att.includes("實驗：推薦欄") && att.includes("點擊率 > 2%"), att);
check("kill asks the person with the reason, then records it", d1.dialogs[0]?.title.includes("殺掉") && d1.dialogs[0]?.message.includes("沒達標") && board(X).status === "killed" && board(X).killed.reason.includes("0.4%"), JSON.stringify(d1.dialogs[0]));
const killSent = await logged(HCLOG, "hc send owner-shop 使用者決定殺掉");
check("owner told to clean up", killSent.includes("hc send owner-shop 使用者決定殺掉"), killSent);
const m = d1.results[2].text;
check("metrics: rework rate", m.includes("回退率") && m.includes("100%（1/1）"), m);
check("metrics: revert commits on production branch", m.includes("revert commit：1"), m);
check("metrics: waiting now lists Alpha", m.includes("現在還在等你的") && m.includes(`shop/${A} staging 等驗證`), m);
check("metrics: experiment past kill date decided late counts against on-time", m.includes("準時做出決定：0%（0/1）"), m);

const o5 = await run("owner", SHOP, [call("req_update", { id: X, status: "implementing", note: "n" })], { terminal: "t2" });
check("killed requirement cannot be updated", o5.results[0].text.includes("已殺掉"), o5.results[0].text);

// 6. IMPOSSIBLE ----------------------------------------------------------------------------------
await run("owner", SHOP, [
	call("impossible", { action: "log", project: "shop", req: B, task: "把 PDF 報表轉成可編輯表格", prompt: `${SHOP}/.pi-task/req/${B}/REQ.md`, check: "bin/rails test test/reports", failure: "版面偵測錯誤率太高" }),
	call("impossible", { action: "retry", n: 1 }),
]);
const e1 = JSON.parse(readFileSync(`${HOME}/.pi/impossible.json`, "utf8"));
check("impossible: logged with models in use", e1[0]?.models.join(",") === "model-a,model-b" && e1[0].failure.includes("錯誤率"), JSON.stringify(e1));
process.env.PI_WORKER_MODEL = "model-c"; // models improve
const d2 = await run("dispatcher", ROOT, [call("impossible", { action: "list" }), call("impossible", { action: "retry", n: 1 }), call("impossible", { action: "resolve", n: 1, solved: true, result: "新模型做到了" })], { terminal: "t1" });
check("impossible: ★ after model change", d2.results[0].text.includes("★ 模型更新過"), d2.results[0].text);
const e2 = JSON.parse(readFileSync(`${HOME}/.pi/impossible.json`, "utf8"));
check("impossible: retry and resolve recorded", e2[0].status === "solved" && e2[0].tries.at(-1).models.includes("model-c") && e2[0].tries.at(-1).result === "新模型做到了", JSON.stringify(e2[0]));
check("impossible: owner cannot mark retries (only log)", e1[0].tries.length === 0, JSON.stringify(e1[0].tries));

// 7. protection ----------------------------------------------------------------------------------
const w = await run("worker", wt(A), [call("write", { path: `${HOME}/.pi/impossible.json`, content: "[]" }), call("bash", { command: `echo '[]' > ~/.pi/impossible.json` }), call("req_define", { id: A, goal: "x", guardrails: [], done: ["x"], checks: ["rm -rf /"], constraints: [] })]);
check("worker cannot touch IMPOSSIBLE or redefine the contract", w.results[0].isError && w.results[1].isError && w.results[2].isError && JSON.parse(readFileSync(`${HOME}/.pi/impossible.json`, "utf8")).length === 1, w.results.map((r) => r.text).join(" | "));

// 8. no limit by default: PRs keep opening, the person is told how many wait ----------------------
delete process.env.PI_ATRIUM_MAX_AWAITING;
const waitingNow = () =>
	readdirSync(`${HOME}/.pi/board/shop`)
		.map((f) => JSON.parse(readFileSync(`${HOME}/.pi/board/shop/${f}`, "utf8")))
		.filter((r) => !["done", "killed", "cancelled"].includes(r.status))
		.reduce((n, r) => n + Object.keys(r.prs ?? {}).filter((e) => !r.verified?.[e]).length, 0);
const before = waitingNow();
const many = ["one", "two", "three", "four", "five"].map((w) => `20261207-many-${w}`);
const o8 = await run(
	"owner",
	SHOP,
	many.flatMap((id, i) => [
		call("req_update", { id, status: "planning", title: `Many ${i + 1}`, note: "n" }),
		call("req_define", { id, goal: "g", guardrails: [], done: ["d"], checks: [], constraints: [] }),
		call("req_worktree", { id }),
		() => {
			commit(id, `many${i + 1}.rb`);
			return call("open_pr", { id, env: "staging", title: `Many ${i + 1}`, body: "b" });
		},
	]),
	{ answers: many.map(() => true), terminal: "t2" },
);
const prResults = o8.results.filter((_, i) => i % 4 === 3);
check("no limit by default: 5 PRs in a row all open", many.every((id) => board(id).prs.staging?.url) && prResults.every((r) => r.text.includes("已開 staging PR")), prResults.map((r) => r.text).join(" | "));
check(
	"open_pr tells the count after each PR",
	prResults.every((r, i) => r.text.includes(`目前有 ${before + i + 1} 個 PR 等你驗證`)),
	prResults.map((r) => r.text).join(" | "),
);
check("the reminder lists the waiting PRs", prResults[4].text.includes(`[shop] ${many[4]} staging`) && prResults[4].text.includes(`[shop] ${many[0]} staging`), prResults[4].text);
const manySent = await logged(HCLOG, `目前有 ${before + 5} 個 PR 等你驗證`);
check("dispatcher told the count too", manySent.includes(`hc send t1 [shop] ${many[4]}`) && manySent.includes(`目前有 ${before + 5} 個 PR 等你驗證`), manySent);

process.env.PI_ATRIUM_REMIND_AT = "100";
const quiet = "20261207-quiet";
const o9 = await run(
	"owner",
	SHOP,
	[
		call("req_update", { id: quiet, status: "planning", title: "Quiet", note: "n" }),
		call("req_define", { id: quiet, goal: "g", guardrails: [], done: ["d"], checks: [], constraints: [] }),
		call("req_worktree", { id: quiet }),
		() => {
			commit(quiet, "quiet.rb");
			return call("open_pr", { id: quiet, env: "staging", title: "Quiet", body: "b" });
		},
	],
	{ answers: [true], terminal: "t2" },
);
check("below remindAt: PR opens without a reminder", o9.results[3].text.includes("已開 staging PR") && !o9.results[3].text.includes("等你驗證"), o9.results[3].text);
const d9 = await run("dispatcher", ROOT, [], { terminal: "t1", withUi: true });
check("below remindAt: no reminder when the dispatcher starts", !d9.notes.some((n) => n.message.includes("等你驗證")), JSON.stringify(d9.notes));
delete process.env.PI_ATRIUM_REMIND_AT;

const total = before + 6;
const d8 = await run("dispatcher", ROOT, [], { terminal: "t1", withUi: true });
check("dispatcher start: told the count once", d8.notes.filter((n) => n.message.includes(`目前有 ${total} 個 PR 等你驗證`)).length === 1, JSON.stringify(d8.notes));
const st = await run("dispatcher", ROOT, [], { terminal: "t1", withUi: true, prompt: "/status" });
const statusNote = st.notes.find((n) => n.message.includes("── 看板 ──"))?.message ?? "";
check("/status: first line is the waiting count", statusNote.split("\n")[0] === `等你驗證：${total}`, statusNote.split("\n").slice(0, 3).join(" / "));
const { renderAttention } = await import("../extensions/board.ts");
check("/status: count shown when nothing waits", renderAttention([]).split("\n")[0] === "等你驗證：0" && renderAttention([]).includes("目前沒有在等你的事"), renderAttention([]));

// 9. optional Herdr App layout: switched when the dispatcher starts, never required ---------------
check("no layout set: the window is left alone", !log(APPLOG).includes("layout.switch"), log(APPLOG));
process.env.PI_ATRIUM_HERDR_LAYOUT = "office";
const l1 = await run("dispatcher", ROOT, [], { terminal: "t1", withUi: true });
check("herdr.layout: the dispatcher switches Herdr App to it", log(APPLOG).includes("herdr-app do layout.switch --name office") && !l1.notes.some((n) => n.level === "warning"), log(APPLOG) + JSON.stringify(l1.notes));
process.env.PI_ATRIUM_HERDR_LAYOUT = "missing";
const l2 = await run("dispatcher", ROOT, [call("board", { view: "attention" })], { terminal: "t1", withUi: true });
check("herdr.layout: a failed switch only warns, work goes on", l2.notes.some((n) => n.level === "warning" && n.message.includes("missing") && n.message.includes("不影響工作")) && l2.results[0]?.text.includes("等你驗證"), JSON.stringify(l2));
delete process.env.PI_ATRIUM_HERDR_LAYOUT;

console.log(failures ? `\n${failures} FAILED` : "\nALL PASSED");
process.exit(failures ? 1 : 0);

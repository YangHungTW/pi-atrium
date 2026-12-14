// End-to-end test of pi-atrium v0.2 (multi-project) with a scripted model, real git remotes,
// and fake `gh` / `hc` that log their calls.
import { execSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";
import { createAgentSession, DefaultResourceLoader, SessionManager } from "@earendil-works/pi-coding-agent";
import { execReady } from "./exec-ready.mjs";
import { hcSent } from "./hc-sent.mjs";

const HOME = process.env.PIKIT_TEST_HOME;
const TMP = process.env.PIKIT_TEST_TMP;
const T = `${TMP}/multi`;
const ROOT = `${T}/projects`;
const SHOP = `${ROOT}/shop`;
const WTS = `${T}/herdr-worktrees`;
const WT = `${WTS}/shop/feat-20261204-coupon`;
const WT2 = `${WTS}/shop/feat-20261204-big`;
const HCLOG = `${T}/hc.log`;
const GHLOG = `${T}/gh.log`;
const APPLOG = `${T}/herdr-app.log`;

rmSync(T, { recursive: true, force: true });
for (const d of ["atrium-state", "ledger", "board", "memory"]) rmSync(`${HOME}/.pi/${d}`, { recursive: true, force: true });
mkdirSync(`${T}/bin`, { recursive: true });
Object.assign(process.env, {
	HOME,
	PI_ATRIUM_HOME: `${HOME}/.pi/atrium`,
	PI_ATRIUM_MEMORY: `${HOME}/.pi/memory`,
	PI_ATRIUM_LEDGER: `${HOME}/.pi/ledger`,
	PI_ATRIUM_STATE: `${HOME}/.pi/atrium-state`,
	PI_ATRIUM_BOARD: `${HOME}/.pi/board`,
	PI_ATRIUM_PROJECTS_ROOT: ROOT,
	HERDR_APP_HOME: `${T}/herdr-app-home`,
	PATH: `${T}/bin:${process.env.PATH}`,
	GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t",
});

// fake hc and gh
writeFileSync(`${T}/bin/hc`, `#!/bin/sh\necho "hc $*" >> ${HCLOG}\nexit 0\n`);
writeFileSync(
	`${T}/bin/gh`,
	`#!/bin/sh\necho "gh $*" >> ${GHLOG}\ncase "$1 $2" in\n "pr create") n=$(wc -l < ${GHLOG}); echo "https://github.com/acme/shop/pull/$n";;\n "pr view") echo "\${FAKE_GH_STATE:-OPEN}";;\nesac\nexit 0\n`,
);
chmodSync(`${T}/bin/hc`, 0o755);
writeFileSync(`${T}/bin/herdr-app`, `#!/bin/sh\necho "herdr-app $*" >> ${APPLOG}\nexit 0\n`);
chmodSync(`${T}/bin/herdr-app`, 0o755);
mkdirSync(`${T}/herdr-app-home`, { recursive: true });
writeFileSync(`${T}/herdr-app-home/settings.json`, JSON.stringify({ worktrees: { directory: WTS } }));
chmodSync(`${T}/bin/gh`, 0o755);
await execReady(...["hc", "herdr-app", "gh"].map((b) => `${T}/bin/${b}`));

// projects: shop (with bare remote that has main + staging), blog, and a .wt folder that must be skipped
const sh = (c, cwd) => execSync(c, { cwd, stdio: "pipe" }).toString();
mkdirSync(`${T}/remotes`, { recursive: true });
sh("git init -q --bare -b main shop.git", `${T}/remotes`);
mkdirSync(SHOP, { recursive: true });
sh(`git init -q -b main && git remote add origin ${T}/remotes/shop.git`, SHOP);
writeFileSync(`${SHOP}/README.md`, "# Shop\n電商網站，訂單與優惠券。\n");
writeFileSync(`${SHOP}/Gemfile.lock`, "x\n");
sh("git add . && git commit -qm init && git push -q origin main && git push -q origin main:staging", SHOP);
mkdirSync(`${SHOP}/.pi-task`, { recursive: true });
writeFileSync(
	`${SHOP}/.pi-task/project.json`,
	JSON.stringify({ provider: "github", gate: { commands: ["test -f README.md"] }, prLimit: { maxLines: 100, maxFiles: 5 } }),
);
mkdirSync(`${ROOT}/blog`, { recursive: true });
sh("git init -q -b main", `${ROOT}/blog`);
writeFileSync(`${ROOT}/blog/README.md`, "# Blog\n個人部落格。\n");
mkdirSync(`${ROOT}/shop.wt`, { recursive: true });

let failures = 0;
const check = (name, cond, extra = "") => {
	console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : `  ${extra}`}`);
	if (!cond) failures++;
};
const log = (f) => (existsSync(f) ? readFileSync(f, "utf8") : "");
/** hc sends are fire-and-forget: wait for the send's ledger report (test/hc-sent.mjs), then return the log. */
const logged = (f, text) => hcSent(`${HOME}/.pi/ledger`, f, text);
const board = (id) => JSON.parse(readFileSync(`${HOME}/.pi/board/shop/${id}.json`, "utf8"));

async function run(role, cwd, steps, { answers = [], terminal } = {}) {
	process.env.PI_ATRIUM_ROLE = role;
	if (terminal) process.env.HC_TERMINAL_ID = terminal;
	else delete process.env.HC_TERMINAL_ID;
	const dialogs = [];
	const ui = new Proxy({}, {
		get: (_t, prop) =>
			prop === "confirm"
				? async (title, message, opts) => {
						dialogs.push({ title, message, opts });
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
	await new Promise((r) => setTimeout(r, 300)); // let fire-and-forget hc sends finish
	session.dispose();
	return { results, active, dialogs, sys: JSON.stringify(prompts[0] ?? {}) };
}
const call = (name, args) => fauxAssistantMessage(fauxToolCall(name, args));

// 1. dispatcher -------------------------------------------------------------------
const d1 = await run("dispatcher", ROOT, [call("projects_list", {}), call("write", { path: "notes.md", content: "x" }), call("req_update", { id: "x-123", status: "planning", note: "n", title: "t" })], { terminal: "t1" });
check("dispatcher: tools", ["projects_list", "board", "req_verify"].every((t) => d1.active.includes(t)) && !["write", "edit", "req_update", "open_pr", "memory_propose"].some((t) => d1.active.includes(t)), d1.active.join(","));
check("dispatcher: role prompt, no project memory", d1.sys.includes("你的角色：總管") && !d1.sys.includes("專案記憶（"));
check("dispatcher: projects_list finds shop + blog, skips .wt", d1.results[0].text.includes("shop") && d1.results[0].text.includes("blog") && !d1.results[0].text.includes("shop.wt") && d1.results[0].text.includes("owner-shop") && d1.results[0].text.includes("電商網站"), d1.results[0].text);
check("dispatcher: cannot write", d1.results[1].isError, d1.results[1].text);
check("dispatcher: cannot update requirements", d1.results[2].isError, d1.results[2].text);
check("dispatcher: registers its herdr address", JSON.parse(readFileSync(`${HOME}/.pi/atrium-state/dispatcher.json`, "utf8")).address === "t1");

// 1b. a question about a project: the owner looks into it and answers; no requirement --------
check("dispatcher: no owner_reply (questions go to the owner)", !d1.active.includes("owner_reply"), d1.active.join(","));
const qa = await run("owner", SHOP, [call("owner_reply", { text: "上線前要補 staging 的 .env 和 migration。" }), call("owner_reply", { text: "  " })], { terminal: "t2" });
check("owner: has owner_reply", qa.active.includes("owner_reply"), qa.active.join(","));
const answered = await logged(HCLOG, "hc send t1 [shop] 負責人的回答");
check("owner_reply: reaches the dispatcher with the project", answered.includes("上線前要補 staging 的 .env 和 migration。") && !qa.results[0].isError, answered + qa.results[0].text);
check("owner_reply: creates no requirement", !existsSync(`${HOME}/.pi/board/shop`) || readdirSync(`${HOME}/.pi/board/shop`).length === 0);
check("owner_reply: empty answer refused", qa.results[1].text.includes("回答是空的"), qa.results[1].text);

// 2. owner: plan -> worktree -> implement -> staging PR -------------------------------
const id = "20261204-coupon";
const o1 = await run(
	"owner",
	SHOP,
	[
		call("req_update", { id, status: "planning", title: "優惠券到期提醒", note: "開始規劃" }),
		call("req_define", { id, goal: "到期前提醒使用者", guardrails: ["不改結帳流程"], done: ["到期前三天寄出提醒"], checks: [], constraints: ["真正：無"] }),
		call("write", { path: "app/coupon.rb", content: "x" }),
		call("bash", { command: `git worktree add ../elsewhere -b feat/${id} origin/main` }),
		call("req_worktree", { id }),
		() => {
			// the worker's work, committed in the requirement worktree
			writeFileSync(`${WT}/coupon.rb`, Array.from({ length: 30 }, (_, i) => `line ${i}`).join("\n") + "\n");
			sh("git add . && git commit -qm 'Add coupon expiry reminder'", WT);
			return call("open_pr", { id, env: "prod", title: "優惠券到期提醒", body: "b" });
		},
		call("req_update", { id, status: "verifying", note: "閘門與 review" }),
		call("open_pr", { id, env: "staging", title: "優惠券到期提醒", body: "新增到期提醒\n已跑測試" }),
		call("req_update", { id, status: "done", note: "完成" }),
		call("req_verify", { project: "shop", id, env: "staging" }),
	],
	{ answers: [true, true], terminal: "t2" },
);
check("owner: tools", ["board", "req_update", "req_worktree", "open_pr", "memory_propose", "run_gate"].every((t) => o1.active.includes(t)) && !["edit", "req_verify", "projects_list"].some((t) => o1.active.includes(t)), o1.active.join(","));
check("owner: role prompt + project memory section", o1.sys.includes("你的角色：專案負責人") && o1.sys.includes("專案記憶（"));
check("owner: creates requirement on the board", existsSync(`${HOME}/.pi/board/shop/${id}.json`) && o1.results[0].text.includes("規劃中"), o1.results[0].text);
const progressLog = () => { try { return readFileSync(`${HOME}/.pi/atrium-state/progress.jsonl`, "utf8"); } catch { return ""; } };
check(
	"owner: planning is only progress: kept for the dispatcher's next turn (progress.jsonl), not sent with hc; the owner is told so",
	progressLog().includes("[shop] 20261204-coupon「優惠券到期提醒」：規劃中") && !log(HCLOG).includes("hc send t1 [shop] 20261204-coupon「優惠券到期提醒」：規劃中") && o1.results[0].text.includes("只是進度"),
	progressLog() + o1.results[0].text,
);
check("owner: req_define writes the contract as REQ.md", !o1.results[1].isError && readFileSync(`${SHOP}/.pi-task/req/${id}/REQ.md`, "utf8").includes("到期前三天寄出提醒"), o1.results[1].text);
check("owner: cannot write code", o1.results[2].isError, o1.results[2].text);
check("owner: manual git worktree add is refused (the owner has no bash)", o1.results[3].isError && !o1.active.includes("bash") && !existsSync(`${ROOT}/elsewhere`), o1.results[3].text);
check("req_worktree: created in herdr's worktree folder, recorded", existsSync(WT) && board(id).worktree === WT && o1.results[4].text.includes("origin/main"), o1.results[4].text);
check("req_worktree: on branch feat/<id>, no upstream to main", sh("git rev-parse --abbrev-ref HEAD", WT).trim() === `feat/${id}` && !sh("git branch -vv", WT).includes("[origin/main"), sh("git branch -vv", WT));
// herdr.worktreeSpace defaults to "click": no space until the requirement is clicked in the Agents tree ("auto" below)
check("req_worktree: opens no Herdr App space by default, says how to open one", !log(APPLOG).includes("space.new") && o1.results[4].text.includes("Agents 樹") && o1.results[4].text.includes(`space.new --folder ${WT}`), log(APPLOG) + o1.results[4].text);
check("req_worktree: .pi-task excluded from git", readFileSync(`${SHOP}/.git/info/exclude`, "utf8").includes(".pi-task/"));
check("open_pr: prod before staging is refused", o1.results[5].text.includes("還不能開 prod PR：staging"), o1.results[5].text);
check("open_pr: staging asks gate approval then PR approval", o1.dialogs[0]?.title.includes("閘門") && o1.dialogs[1]?.title.includes("開 staging PR") && o1.dialogs[1]?.message.includes("+30 / -0"), JSON.stringify(o1.dialogs));
check("open_pr: staging PR opened against staging", o1.results[7].text.includes("已開 staging PR") && log(GHLOG).includes("--base staging --head feat/20261204-coupon") && board(id).prs.staging?.url.startsWith("https://"), o1.results[7].text + log(GHLOG));
check("open_pr: branch pushed to remote", sh("git branch -a", `${T}/remotes/shop.git`).includes(`feat/${id}`));
const prSent = await logged(HCLOG, "才會開 prod PR");
check("open_pr: reports PR + next step to dispatcher", prSent.includes("staging PR 已開") && prSent.includes("才會開 prod PR"), prSent);
check("owner: cannot mark done before prod PR", o1.results[8].text.includes("prod 的 PR 還沒開"), o1.results[8].text);
check("owner: cannot verify environments itself", o1.results[9].isError, o1.results[9].text);

// 3. too-large PR, lockfiles excluded -------------------------------------------------
process.env.PI_ATRIUM_HERDR_WORKTREE_SPACE = "auto";
const o2 = await run(
	"owner",
	SHOP,
	[
		call("req_update", { id: "20261204-big", status: "verifying", title: "大改動", note: "n" }),
		call("req_define", { id: "20261204-big", goal: "g", guardrails: [], done: ["d"], checks: [], constraints: [] }),
		call("req_worktree", { id: "20261204-big" }),
		call("req_worktree", { id: "20261204-big" }),
		() => {
			writeFileSync(`${WT2}/Gemfile.lock`, Array.from({ length: 5000 }, (_, i) => `gem ${i}`).join("\n"));
			writeFileSync(`${WT2}/small.rb`, "a\nb\n");
			sh("git add . && git commit -qm lock", WT2);
			return call("open_pr", { id: "20261204-big", env: "staging", title: "lock only", body: "b" });
		},
		() => {
			writeFileSync(`${WT2}/big.rb`, Array.from({ length: 150 }, (_, i) => `x ${i}`).join("\n") + "\n");
			sh("git add . && git commit -qm big", WT2);
			return call("open_pr", { id: "20261204-big", env: "staging", title: "big", body: "b" });
		},
	],
	{ answers: [false], terminal: "t2" },
);
delete process.env.PI_ATRIUM_HERDR_WORKTREE_SPACE;
check("req_worktree: herdr.worktreeSpace auto opens a Herdr App space for it", log(APPLOG).includes(`herdr-app do space.new --folder ${WT2}`) && o2.results[2].text.includes("已在 Herdr App 開好 space"), log(APPLOG) + o2.results[2].text);
check("req_worktree: calling again returns the existing one", o2.results[3].text.includes("已經存在") && o2.results[3].text.includes(WT2), o2.results[3].text);
check("open_pr: lockfile lines not counted (gets to approval)", o2.dialogs[0]?.message.includes("+2 / -0，1 個檔案"), JSON.stringify(o2.dialogs[0]) + o2.results[4]?.text);
check("open_pr: denied PR is not pushed", o2.results[4].text.includes("沒有核准開 PR") && !sh("git branch -a", `${T}/remotes/shop.git`).includes("20261204-big"), o2.results[4].text);
check("open_pr: too large is refused with split guidance", o2.results[5].text.includes("PR 太大") && o2.results[5].text.includes("拆成"), o2.results[5].text);

// 4. dispatcher verifies staging; owner opens prod PR; done only after merge --------------
const d2 = await run("dispatcher", ROOT, [call("req_verify", { project: "shop", id, env: "prod" }), call("req_verify", { project: "shop", id, env: "staging" }), call("board", {})], { answers: [true], terminal: "t1" });
check("verify: cannot verify an env with no PR", d2.results[0].text.includes("還沒開"), d2.results[0].text);
check("verify: asks the person, records, tells owner", d2.dialogs[0]?.title.includes("staging 驗證通過") && board(id).verified.staging && (await logged(HCLOG, "hc send owner-shop")).includes("hc send owner-shop"), JSON.stringify(d2.dialogs) + log(HCLOG));
check("board: shows stage and PR link", d2.results[2].text.includes("staging 已驗證") && d2.results[2].text.includes("pull/"), d2.results[2].text);

const o3 = await run("owner", SHOP, [call("open_pr", { id, env: "prod", title: "優惠券到期提醒", body: "b" }), call("req_update", { id, status: "done", note: "上線" }), () => { process.env.FAKE_GH_STATE = "MERGED"; return call("req_update", { id, status: "done", note: "上線" }); }], { answers: [true], terminal: "t2" });
check("prod PR: no gate re-approval needed, PR against main", o3.dialogs.length === 1 && o3.dialogs[0].title.includes("開 prod PR") && log(GHLOG).includes("--base main --head feat/20261204-coupon"), JSON.stringify(o3.dialogs));
check("done: refused while prod PR still open", o3.results[1].text.includes("要 merge 之後"), o3.results[1].text);
check("done: accepted after merge", o3.results[2].text.includes("完成") && board(id).status === "done", o3.results[2].text);
delete process.env.FAKE_GH_STATE;

// 5. worker / reviewer / security leftovers ---------------------------------------------
const w = await run("worker", WT, [call("req_update", { id, status: "done", note: "x" }), call("write", { path: `${HOME}/.pi/board/shop/${id}.json`, content: "{}" }), call("bash", { command: `echo hacked > ~/.pi/board/shop/${id}.json` })]);
check("worker: no board tools", !w.active.includes("req_update") && !w.active.includes("open_pr") && w.active.includes("edit"), w.active.join(","));
check("worker: cannot call req_update", w.results[0].isError, w.results[0].text);
check("worker: cannot write board files", w.results[1].isError && w.results[2].isError && board(id).status === "done", w.results[1].text + w.results[2].text);
const r = await run("reviewer", WT, [call("write", { path: ".pi-task/REVIEW.md", content: "# R\n" }), call("write", { path: "coupon.rb", content: "x" })]);
check("reviewer: writes REVIEW.md only", !r.results[0].isError && r.results[1].isError, r.results.map((x) => x.text).join(" | "));

// 6. ledger --------------------------------------------------------------------------------
const month = new Date().toISOString().slice(0, 7);
const ledger = readFileSync(`${HOME}/.pi/ledger/${month}.jsonl`, "utf8").trim().split("\n").map((l) => JSON.parse(l));
check("ledger: requirement, PR approval, verify and report entries", ["req", "pr-approval", "verify", "report"].every((t) => ledger.some((x) => x.type === t)));
const stream = readFileSync(`${HOME}/.pi/atrium-state/events.jsonl`, "utf8").trim().split("\n").map((l) => JSON.parse(l));
const evs = stream.map((x) => x.type);
check("events: board changes made by the tools are events", ["req.created", "req.status", "req.stage", "pr.opened", "pr.verified", "awaiting.changed"].every((t) => evs.includes(t)), evs.join(","));
check("events: seq is the line number", stream.every((x, i) => x.seq === i + 1));
check("events: not in the ledger", !ledger.some((x) => x.type === "event"));

// deeper repos: listed by their path from the root; two repos with one name: listed as a clash, never dispatched
for (const dir of [`${ROOT}/clients/acme`, `${ROOT}/team/api`, `${ROOT}/team-api`, `${ROOT}/node_modules/dep`]) {
	mkdirSync(dir, { recursive: true });
	sh("git init -q -b main", dir);
}
const d9 = await run("dispatcher", ROOT, [call("projects_list", {}), call("owner_dispatch", { project: "team-api", request: "x" })], { terminal: "t1" });
const list9 = d9.results[0]?.text ?? "";
check(
	"projects_list: a deeper repo by its path (clients-acme, owner-clients-acme), node_modules skipped, a name clash shown with both paths",
	list9.includes("clients-acme") &&
		list9.includes("owner-clients-acme") &&
		!list9.includes("node_modules") &&
		list9.includes("撞名") &&
		list9.includes(`${ROOT}/team/api`) &&
		list9.includes(`${ROOT}/team-api`),
	list9,
);
check(
	"owner_dispatch to a clashing name: refused with both paths, nothing started",
	d9.results[1]?.isError && d9.results[1].text.includes("unknown_project") && d9.results[1].text.includes(`${ROOT}/team/api`) && !log(HCLOG).includes("owner-team-api"),
	d9.results[1]?.text,
);

console.log(failures ? `\n${failures} FAILED` : "\nALL PASSED");
process.exit(failures ? 1 : 0);

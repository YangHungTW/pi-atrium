// Flows: per-project stages instead of the fixed staging -> prod path.
import { execSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";
import { createAgentSession, DefaultResourceLoader, SessionManager } from "@earendil-works/pi-coding-agent";
import { execReady } from "./exec-ready.mjs";

const HOME = process.env.PIKIT_TEST_HOME;
const TMP = process.env.PIKIT_TEST_TMP;
const T = `${TMP}/flow`;
const ROOT = `${T}/projects`;
const SHOP = `${ROOT}/shop`;
const WTS = `${T}/herdr-worktrees`;
const HCLOG = `${T}/hc.log`;
const GHLOG = `${T}/gh.log`;
const HOOKOUT = `${T}/hook.out`;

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
delete process.env.FAKE_GH_STATE;
delete process.env.PI_ATRIUM_MAX_AWAITING;

writeFileSync(`${T}/bin/hc`, `#!/bin/sh\necho "hc $*" >> ${HCLOG}\nexit 0\n`);
writeFileSync(
	`${T}/bin/gh`,
	`#!/bin/sh\necho "gh $*" >> ${GHLOG}\ncase "$1 $2" in\n "pr create") n=$(wc -l < ${GHLOG}); echo "https://github.com/acme/shop/pull/$n";;\n "pr view") echo "\${FAKE_GH_STATE:-OPEN}";;\nesac\nexit 0\n`,
);
writeFileSync(`${T}/bin/herdr-app`, "#!/bin/sh\nexit 0\n");
for (const b of ["hc", "gh", "herdr-app"]) chmodSync(`${T}/bin/${b}`, 0o755);
await execReady(...["hc", "gh", "herdr-app"].map((b) => `${T}/bin/${b}`));
mkdirSync(`${T}/herdr-app-home`, { recursive: true });
writeFileSync(`${T}/herdr-app-home/settings.json`, JSON.stringify({ worktrees: { directory: WTS } }));

const sh = (c, cwd) => execSync(c, { cwd, stdio: "pipe" }).toString();
mkdirSync(`${T}/remotes`, { recursive: true });
sh("git init -q --bare -b main shop.git", `${T}/remotes`);
mkdirSync(SHOP, { recursive: true });
sh(`git init -q -b main && git remote add origin ${T}/remotes/shop.git`, SHOP);
writeFileSync(`${SHOP}/README.md`, "# Shop\n");
sh("git add . && git commit -qm init && git push -q origin main", SHOP);
mkdirSync(`${SHOP}/.pi-task`, { recursive: true });
const setFlow = (flow) =>
	writeFileSync(`${SHOP}/.pi-task/project.json`, JSON.stringify({ provider: "github", gate: { commands: ["test -f README.md"] }, flow }));

// one PR straight to main, plan approval first, a hook to tell QA, done when merged
const FLOW = [
	{ type: "approve", label: "計畫" },
	{ type: "implement" },
	{ type: "gate" },
	{ type: "hook", run: `echo "$PI_ATRIUM_REQ $PI_ATRIUM_STAGE" > ${HOOKOUT}` },
	{ type: "pr", name: "prod", base: "main", maxLines: 50 },
	{ type: "wait", for: "merged", pr: "prod" },
];
setFlow(FLOW);

let failures = 0;
const check = (name, cond, extra = "") => {
	console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : `  ${extra}`}`);
	if (!cond) failures++;
};
const log = (f) => (existsSync(f) ? readFileSync(f, "utf8") : "");
const progressLog = () => { try { return readFileSync(`${HOME}/.pi/atrium-state/progress.jsonl`, "utf8"); } catch { return ""; } };
const reports = () =>
	readdirSync(`${HOME}/.pi/ledger`)
		.filter((f) => f.endsWith(".jsonl"))
		.flatMap((f) => readFileSync(`${HOME}/.pi/ledger/${f}`, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)))
		.filter((e) => e.type === "report");
/**
 * hc sends are fire-and-forget (lib/herdr.ts): the tool returns before hc has run. Wait for the event that hc is
 * done, the ledger's `report` line hcSend writes when hc exits (or when it gives up on hc, after 90 s), then
 * return whether the fake hc logged `hc send <to> …` with `text`. No fixed time: on a busy Mac the first run of
 * a newly written hc alone can take 8 s or more (macOS checks a new executable first).
 */
async function sent(to, text) {
	const done = () => reports().some((e) => e.to === to && e.text.includes(text));
	for (const end = Date.now() + 100_000; !done() && Date.now() < end; ) await new Promise((r) => setTimeout(r, 100));
	return log(HCLOG).split("\n").some((l) => l.startsWith(`hc send ${to} `) && l.includes(text));
}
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

// 0. validation ---------------------------------------------------------------------
const { parseFlow, defaultFlow } = await import(`${process.cwd()}/extensions/lib/flow.ts`);
const err = (raw) => parseFlow(raw).error ?? "";
check("parse: unknown stage type refused", err([{ type: "deploy" }]).includes("不支援"), err([{ type: "deploy" }]));
check("parse: unknown field refused, not ignored", err([{ type: "pr", base: "main", waitApprovals: 2 }]).includes("waitApprovals"), err([{ type: "pr", base: "main", waitApprovals: 2 }]));
check("parse: verify must name an earlier PR", err([{ type: "verify", env: "staging" }, { type: "pr", base: "staging" }]).includes("前面"));
check("parse: wait needs for=merged", err([{ type: "pr", base: "main" }, { type: "wait", for: "deployed", pr: "main" }]).includes("merged"));
check("parse: duplicate ids refused", err([{ type: "approve", id: "a" }, { type: "implement", id: "a" }]).includes("重複"));
check("parse: presets not yet", err("acme").includes("企業預設"));
check("parse: hook needs run", err([{ type: "hook" }]).includes("run"));
check(
	"default flow keeps staging -> verify -> prod -> merged",
	defaultFlow([{ name: "staging", base: "staging" }, { name: "prod", base: "main" }]).map((s) => s.id).join(",") === "staging-pr,staging-verify,prod-pr,prod-merged",
);
const ok = parseFlow(FLOW);
check("parse: valid flow gets ids", ok.stages?.map((s) => s.id).join(",") === "approve-1,implement,gate,hook-4,prod-pr,prod-merged", JSON.stringify(ok));

// 1. owner: create -> flow approval; work cannot start before the plan is approved ---------
const id = "20261207-alpha";
const WT = `${WTS}/shop/feat-${id}`;
const o1 = await run(
	"owner",
	SHOP,
	[
		call("req_update", { id, status: "planning", title: "Alpha", note: "開始規劃" }),
		call("req_define", { id, goal: "Alpha 上線", guardrails: [], done: ["alpha.rb 存在"], checks: ["test -f alpha.rb"], constraints: [] }),
		call("req_update", { id, status: "plan_review", title: "Alpha", note: "計畫好了" }),
		call("req_worktree", { id }),
		call("stage_done", { id }),
	],
	{ answers: [true], terminal: "t2" },
);
check("owner: has stage_done, not stage_approve", o1.active.includes("stage_done") && !o1.active.includes("stage_approve"), o1.active.join(","));
check("written flow asks the person once, showing every stage and hook command", o1.dialogs[0]?.title.includes("第一次使用這個專案的流程") && o1.dialogs[0]?.message.includes("計畫") && o1.dialogs[0]?.message.includes(`> ${HOOKOUT}`), JSON.stringify(o1.dialogs[0]));
check("flow shown to the owner when the requirement is created", o1.results[0].text.includes("這個需求的流程") && o1.results[0].text.includes("▶ 計畫") && !o1.results[2].text.includes("這個需求的流程"), o1.results[0].text + o1.results[2].text);
check("board points at the first stage", board(id).stage?.id === "approve-1" && board(id).stage?.who === "person", JSON.stringify(board(id).stage));
check("worktree refused before the plan is approved", o1.results[3].text.includes("還不能開始實作") && o1.results[3].text.includes("計畫") && !existsSync(WT), o1.results[3].text);
check("owner cannot finish a person's stage", o1.results[4].text.includes("要由使用者決定"), o1.results[4].text);

// 2. dispatcher: sees it waiting, approves the plan ---------------------------------------
const d1 = await run(
	"dispatcher",
	ROOT,
	[call("board", { view: "attention" }), call("req_verify", { project: "shop", id, env: "prod" }), call("stage_approve", { project: "shop", id })],
	{ answers: [true], terminal: "t1" },
);
check("dispatcher: has stage_approve", d1.active.includes("stage_approve"));
check("attention lists the stage waiting for the person", d1.results[0].text.includes("等你核准的關卡") && d1.results[0].text.includes("計畫"), d1.results[0].text);
check("req_verify for a PR not opened is refused", d1.results[1].text.includes("PR 還沒開"), d1.results[1].text);
check("stage_approve asks the person, shows the contract", d1.dialogs[0]?.title.includes("核准「計畫」") && d1.dialogs[0]?.message.includes("alpha.rb 存在"), JSON.stringify(d1.dialogs));
check("approval recorded, owner told the next stage", board(id).stages?.["approve-1"] && board(id).stage?.id === "implement" && (await sent("owner-shop", "下一個關卡：實作")), log(HCLOG));

// 3. owner: worktree, implement, gate, hook, PR, merge --------------------------------------
const o2 = await run(
	"owner",
	SHOP,
	[
		call("req_worktree", { id }),
		call("open_pr", { id, env: "prod", title: "Alpha", body: "b" }),
		() => {
			writeFileSync(`${WT}/alpha.rb`, "puts 1\n");
			writeFileSync(`${WT}/scratch.rb`, "x\n");
			sh("git add scratch.rb", WT);
			return call("stage_done", { id, note: "加了 alpha" });
		},
		() => {
			sh("git add . && git commit -qm alpha", WT);
			return call("stage_done", { id });
		},
		call("stage_done", { id, note: "加了 alpha" }),
		call("stage_done", { id }),
		call("stage_done", { id }),
		call("open_pr", { id, env: "staging", title: "Alpha", body: "b" }),
		call("open_pr", { id, env: "prod", title: "Alpha", body: "做了 alpha" }),
		call("req_update", { id, status: "done", note: "上線" }),
		() => {
			process.env.FAKE_GH_STATE = "MERGED";
			return call("req_update", { id, status: "done", note: "上線" });
		},
	],
	{ answers: [true, true, true, true], terminal: "t2" },
);
delete process.env.FAKE_GH_STATE;
check("worktree allowed once the plan is approved", existsSync(WT), o2.results[0].text);
check("PR refused before the implement stage", o2.results[1].text.includes("還不能開 prod PR") && o2.results[1].text.includes("實作"), o2.results[1].text);
check("implement refused with uncommitted work", o2.results[2].text.includes("未 commit"), o2.results[2].text);
check("implement needs a note", o2.results[3].text.includes("note"), o2.results[3].text);
check("implement done -> gate next", o2.results[4].text.includes("下一個關卡：檢查"), o2.results[4].text);
check("gate stage runs the gate + checks, records evidence", o2.results[5].text.includes("下一個關卡：執行") && board(id).evidence?.reqChecks?.passed === 1, o2.results[5].text);
check("hook runs in the worktree with the requirement in its env", o2.results[6].text.includes("下一個關卡：開 prod PR") && log(HOOKOUT).trim() === `${id} hook-4`, o2.results[6].text + log(HOOKOUT));
check("PR for an environment not in the flow is refused", o2.results[7].text.includes("沒有 staging"), o2.results[7].text);
check("prod PR opened against main, per-stage size limit shown", o2.results[8].text.includes("已開 prod PR") && log(GHLOG).includes(`--base main --head feat/${id}`) && o2.dialogs.some((d) => d.message.includes("上限 50 行")), o2.results[8].text + JSON.stringify(o2.dialogs));
check("dispatcher told: done after merge", await sent("t1", "merge 之後就完成"), log(HCLOG));
check("done refused while the PR is open", o2.results[9].text.includes("要 merge 之後"), o2.results[9].text);
check("done after merge, every stage recorded", o2.results[10].text.includes("完成") && board(id).status === "done" && Object.keys(board(id).stages ?? {}).length === 6, o2.results[10].text + JSON.stringify(board(id).stages));

// 4. the flow changes: asks again; denied or no UI -> nothing runs ---------------------------
setFlow(FLOW.filter((s) => s.type !== "approve"));
const o3 = await run("owner", SHOP, [call("req_update", { id: "20261207-beta", status: "planning", title: "Beta", note: "n" })], { answers: [false], terminal: "t2" });
check("changed flow asks again", o3.dialogs[0]?.title.includes("流程有變更"), JSON.stringify(o3.dialogs));
check("denied flow: requirement not created", o3.results[0].text.includes("沒有核准") && !existsSync(`${HOME}/.pi/board/shop/20261207-beta.json`), o3.results[0].text);
const o4 = await run("owner", SHOP, [call("req_update", { id: "20261207-beta", status: "planning", title: "Beta", note: "n" })], { terminal: "t2" });
check("no UI: unapproved flow refused", o4.results[0].text.includes("還沒經過使用者核准"), o4.results[0].text);

// 5. a risky hook asks every time -----------------------------------------------------------
setFlow([{ type: "hook", run: "git push origin HEAD:refs/heads/x" }, { type: "pr", base: "main" }]);
const o5 = await run(
	"owner",
	SHOP,
	[call("req_update", { id: "20261207-gamma", status: "planning", title: "Gamma", note: "n" }), call("stage_done", { id: "20261207-gamma" })],
	{ answers: [true, false], terminal: "t2" },
);
check("risky hook asks before running", o5.dialogs[1]?.title.includes("有風險") && o5.dialogs[1]?.message.includes("git push"), JSON.stringify(o5.dialogs));
check("denied hook does not run, stage not done", o5.results[1].text.includes("沒有核准這個指令") && !board("20261207-gamma").stages, o5.results[1].text);

// 6. projects without a flow behave as before -----------------------------------------------
writeFileSync(`${SHOP}/.pi-task/project.json`, JSON.stringify({ provider: "github", gate: { commands: ["test -f README.md"] } }));
const o6 = await run("owner", SHOP, [call("req_update", { id: "20261207-delta", status: "planning", title: "Delta", note: "n" })], { terminal: "t2" });
check("default flow needs no approval, starts at the staging PR", o6.dialogs.length === 0 && board("20261207-delta").stage?.id === "staging-pr", o6.results[0].text);

// 7. blocked takes a reason (lib/blocked.ts; test/blocked.test.mjs has the rules) ----------------
const D = "20261207-delta";
const E = "20261207-epsilon";
const upd = (id, status, more = {}) => call("req_update", { id, status, note: `${status} ${more.reason ?? ""}`, ...more });
const ob = await run(
	"owner",
	SHOP,
	[
		upd(E, "planning", { title: "Epsilon" }),
		upd(E, "blocked", { reason: "dependency", waitsOn: "20261207-nothing" }),
		upd(E, "blocked", { reason: "dependency", waitsOn: E }),
		upd(E, "blocked", { reason: "soon" }),
		upd(E, "blocked", { reason: "permission" }),
		upd(E, "blocked", { reason: "dependency", waitsOn: D }),
		upd(D, "blocked", { reason: "dependency", waitsOn: E }),
		call("board", {}),
		upd(D, "blocked", { reason: "permission", terminal: `w-${D}` }),
		call("board", { view: "attention" }),
		upd(D, "cancelled"),
		call("board", { view: "attention" }),
		upd(E, "planning"),
	],
	{ terminal: "t2" },
);
const r7 = ob.results.map((r) => r.text);
check("req_update: a dependency on a missing id, on itself, an unknown reason, a permission without its terminal are refused", r7[1].includes("找不到 shop/20261207-nothing") && r7[2].includes("不能等自己") && r7[3].includes("reason 不對") && r7[4].includes("terminal") && r7[5].includes("已更新"), r7.slice(1, 6).join(" | "));
check("req_update: a cycle is refused", r7[6].includes("互相等待") && r7[6].includes(`${D} → ${E} → ${D}`), r7[6]);
check("req_update: the reason is shown on the board; waiting for another requirement is progress, kept for the dispatcher, not sent", r7[5].includes(`等 ${D}（規劃中），不需要你處理`) && r7[7].includes(`等 ${D}（規劃中），不需要你處理`) && progressLog().includes(`${E}「Epsilon」：等 ${D}（規劃中），不需要你處理。`) && !log(HCLOG).includes(`${E}「Epsilon」：等 ${D}（規劃中）`), r7[5] + log(HCLOG));
check("req_update: permission keeps its terminal", r7[8].includes(`等你處理權限確認：w-${D}`), r7[8]);
check("board attention: waiting for you, apart from waiting on another requirement", r7[9].includes("■ 卡住，需要你決定（1）") && r7[9].includes(`[shop] ${D}　Delta：〔等你處理權限確認：w-${D}〕`) && r7[9].includes(`■ 在等其他需求，不需要你處理（1）\\n  • [shop] ${E}　Epsilon：等 ${D}（卡住，需要你決定`), r7[9]);
check("cancelled: the owner is told in the result, the dispatcher by message, the waiting one now needs the person", r7[10].includes(`${E}「Epsilon」在等的 ${D}「Delta」已取消，不會完成`) && (await sent("t1", `在等的 ${D}「Delta」已取消`)) && r7[11].includes(`〔等的 ${D} 已取消，不會完成〕`) && !r7[11].includes("在等其他需求"), r7[10] + r7[11]);
check("leaving blocked clears the reason", r7[12].includes("規劃中") && !("blocked" in board(E)) && board(E).history.some((h) => h.note.includes("不會完成")), JSON.stringify(board(E).blocked));

// 8. the project's flow changes under an open requirement: said by every tool, moved only by req_realign ----
// (what happened: the first requirement was created before project.json existed, so on the default flow)
rmSync(`${SHOP}/.pi-task/project.json`);
const Z = "20261207-zeta";
const o7 = await run(
	"owner",
	SHOP,
	[
		call("req_update", { id: Z, status: "planning", title: "Zeta", note: "n" }),
		call("req_define", { id: Z, goal: "g", guardrails: [], done: ["d"], checks: [], constraints: [] }),
		call("req_update", { id: Z, status: "plan_review", note: "計畫好了" }),
		call("req_worktree", { id: Z }),
	],
	{ terminal: "t2" },
);
check("no settings file: req_update says the default flow is assumed and to settle project.json", o7.results[0].text.includes("還沒有設定檔") && o7.results[0].text.includes("預設流程（staging → prod）") && !o7.results[2].text.includes("還沒有設定檔"), o7.results[0].text);
await run("dispatcher", ROOT, [call("stage_approve", { project: "shop", id: Z })], { answers: [true], terminal: "t1" });
check("plan approved on the default flow", !!board(Z).plan?.at && board(Z).stage?.id === "staging-pr", JSON.stringify(board(Z)));
// the owner settles the settings afterwards: prod only
writeFileSync(`${SHOP}/.pi-task/project.json`, JSON.stringify({ provider: "github", gate: { commands: ["test -f README.md"] }, environments: [{ name: "prod", base: "main" }] }));
const stale = (t) => t.includes("跟專案現在的流程不一樣") && t.includes("staging-pr → staging-verify → prod-pr → prod-merged") && t.includes("專案現在的流程：prod-pr → prod-merged") && t.includes("req_realign");
const d7 = await run("dispatcher", ROOT, [call("stage_approve", { project: "shop", id: Z }), call("board", {})], { answers: [true], terminal: "t1" });
check("stage_approve and board state the mismatch: what it is on, what the flow is now", stale(d7.results[0].text) && stale(d7.results[1].text) && d7.results[0].text.includes("開 staging PR（staging-pr）"), d7.results[0].text + d7.results[1].text);
const planAt = board(Z).plan.at;
const o8 = await run(
	"owner",
	SHOP,
	[
		call("req_update", { id: Z, status: "implementing", note: "開始" }),
		call("stage_done", { id: Z }),
		call("open_pr", { id: Z, env: "prod", title: "Z", body: "b" }),
		call("req_update", { id: Z, status: "done", note: "x" }),
		() => {
			check("nothing acted on either flow before the move", board(Z).stage?.id === "staging-pr" && !board(Z).stages && !board(Z).prs.prod && board(Z).status === "implementing", JSON.stringify(board(Z)));
			return call("req_realign", { id: Z, note: "專案只有 prod" });
		},
		call("req_realign", { id: Z }),
		call("stage_done", { id: Z }),
	],
	{ answers: [true], terminal: "t2" },
);
check("req_update records the status and states the mismatch", o8.results[0].text.includes("已更新") && stale(o8.results[0].text), o8.results[0].text);
check("stage_done, open_pr and done stop on the mismatch", [1, 2, 3].every((i) => stale(o8.results[i].text)), o8.results.slice(1, 4).map((x) => x.text).join("|"));
const moved = board(Z);
check("req_realign points it at the new flow's first stage not done, plan approval kept", o8.results[4].text.includes("▶ 開 prod PR") && moved.stage?.id === "prod-pr" && moved.flow.map((x) => x.id).join() === "prod-pr,prod-merged" && moved.plan?.at === planAt, o8.results[4].text + JSON.stringify(moved));
const ledger = readdirSync(`${HOME}/.pi/ledger`).flatMap((f) => readFileSync(`${HOME}/.pi/ledger/${f}`, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)));
const lr = ledger.filter((e) => e.type === "flow-realign" && e.id === Z);
check("the move is in the history and the ledger, and the dispatcher is told", moved.history.at(-1).note.includes("流程改為 prod-pr → prod-merged") && moved.history.at(-1).note.includes("專案只有 prod") && lr.length === 1 && lr[0].from.stage === "staging-pr" && lr[0].stage === "prod-pr" && (await sent("t1", "需求已移到新流程")), JSON.stringify(lr) + JSON.stringify(moved.history.at(-1)));
check("a requirement already on the flow: req_realign changes nothing", o8.results[5].text.includes("沒有變動") && board(Z).history.length === moved.history.length && board(Z).updated === moved.updated, o8.results[5].text);
check("after the move the tools work on the new flow", o8.results[6].text.includes("open_pr（env=prod）") && !stale(o8.results[6].text), o8.results[6].text);

process.exit(failures ? 1 : 0);

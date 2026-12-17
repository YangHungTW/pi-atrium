// Fewer confirms (lib/confirm-policy.ts, atrium.json `confirm`): gate and check commands approved with the
// plan, a staging PR opened without asking once the plan is approved, and "say it, then press it" only on
// the step into prod. Every pass without the person's dialog names its policy in the ledger and is never
// written as the person's own approval. With the 3 settings at their old values, everything asks as before.
// Real pi sessions with a scripted model, real git, fake gh / hc; every dialog is recorded.
import { execSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";
import { createAgentSession, DefaultResourceLoader, SessionManager } from "@earendil-works/pi-coding-agent";
import { execReady } from "./exec-ready.mjs";
import { hcSent } from "./hc-sent.mjs";

const HOME = process.env.PIKIT_TEST_HOME;
const TMP = process.env.PIKIT_TEST_TMP;
const T = `${TMP}/confirm-policy`;
const ROOT = `${T}/projects`;
const DATA = `${T}/data`;
const WTS = `${T}/wts`;
const HCLOG = `${T}/hc.log`;
const GHLOG = `${T}/gh.log`;
const CONFIG = `${T}/atrium.json`;

rmSync(T, { recursive: true, force: true });
mkdirSync(`${T}/bin`, { recursive: true });
for (const k of Object.keys(process.env)) if (k.startsWith("PI_ATRIUM_")) delete process.env[k];
Object.assign(process.env, {
	HOME,
	PI_ATRIUM_HOME: `${HOME}/.pi/atrium`,
	PI_ATRIUM_DATA: DATA,
	PI_ATRIUM_CONFIG: CONFIG,
	PI_ATRIUM_PROJECTS_ROOT: ROOT,
	PI_ATRIUM_WORKTREES: WTS,
	PATH: `${T}/bin:${process.env.PATH}`,
	GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t",
});
writeFileSync(`${T}/bin/hc`, `#!/bin/sh\necho "hc $*" >> ${HCLOG}\nexit 0\n`);
writeFileSync(
	`${T}/bin/gh`,
	`#!/bin/sh\necho "gh $*" >> ${GHLOG}\ncase "$1 $2" in\n "pr create") n=$(wc -l < ${GHLOG}); echo "https://github.com/acme/repo/pull/$n";;\n "pr view") echo OPEN;;\nesac\nexit 0\n`,
);
writeFileSync(`${T}/bin/herdr-app`, "#!/bin/sh\nexit 0\n");
for (const b of ["hc", "gh", "herdr-app"]) chmodSync(`${T}/bin/${b}`, 0o755);
await execReady(...["hc", "gh", "herdr-app"].map((b) => `${T}/bin/${b}`));

const sh = (c, cwd) => execSync(c, { cwd, stdio: "pipe" }).toString();
/** A project with a bare remote (main, staging, qa) and its own settings. */
function project(name, settings = {}) {
	mkdirSync(`${T}/remotes`, { recursive: true });
	sh(`git init -q --bare -b main ${name}.git`, `${T}/remotes`);
	const dir = `${ROOT}/${name}`;
	mkdirSync(dir, { recursive: true });
	sh(`git init -q -b main && git remote add origin ${T}/remotes/${name}.git`, dir);
	writeFileSync(`${dir}/README.md`, `# ${name}\n`);
	sh("git add . && git commit -qm init && git push -q origin main && git push -q origin main:staging && git push -q origin main:qa", dir);
	setProject(name, settings);
	return dir;
}
function setProject(name, settings) {
	mkdirSync(`${ROOT}/${name}/.pi-task`, { recursive: true });
	writeFileSync(`${ROOT}/${name}/.pi-task/project.json`, JSON.stringify({ provider: "github", gate: { commands: ["test -f README.md"] }, ...settings }));
}
/** Commit a file in a requirement's worktree. */
function work(name, id, file) {
	const wt = `${WTS}/${name}/feat-${id}`;
	writeFileSync(`${wt}/${file}`, "x\n");
	sh(`git add . && git commit -qm 'work on ${id}'`, wt);
}
const setConfig = (c) => (c ? writeFileSync(CONFIG, JSON.stringify(c)) : rmSync(CONFIG, { force: true }));
const LEGACY = { confirm: { gateCmdsWithPlan: false, autoStagingPr: false, doubleConfirm: "all" } };

let failures = 0;
const check = (name, cond, extra = "") => {
	console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : `  ${extra}`}`);
	if (!cond) failures++;
};

/**
 * Run a scripted session. Every dialog is recorded in `asked` ({ title, detail }) and answered from
 * `answers` (none left: no). There is always a UI, so a dialog that should not appear would show up here.
 */
async function run(role, cwd, steps, { answers = [], terminal = "t9" } = {}) {
	process.env.PI_ATRIUM_ROLE = role;
	process.env.HC_TERMINAL_ID = terminal;
	const asked = [];
	const ui = new Proxy(
		{ notify: () => undefined },
		{
			get: (t, prop) =>
				prop === "confirm"
					? async (title, detail) => {
							asked.push({ title, detail });
							return answers.shift() ?? false;
						}
					: (t[prop] ?? (() => undefined)),
		},
	);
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
	return { results, asked, titles: asked.map((a) => a.title) };
}
const call = (name, args) => fauxAssistantMessage(fauxToolCall(name, args));
const board = (name, id) => JSON.parse(readFileSync(`${DATA}/board/${name}/${id}.json`, "utf8"));
const hcLog = () => (existsSync(HCLOG) ? readFileSync(HCLOG, "utf8") : "");
const ledger = () =>
	existsSync(`${DATA}/ledger`)
		? readdirSync(`${DATA}/ledger`)
				.flatMap((f) => readFileSync(`${DATA}/ledger/${f}`, "utf8").split("\n"))
				.filter(Boolean)
				.map((l) => JSON.parse(l))
		: [];
const entries = (project, id) => ledger().filter((e) => e.project === project && e.id === id);
const show = (x) => JSON.stringify(x);
/** hcSend does not wait for hc: wait for the send's ledger report (test/hc-sent.mjs), then look. */
const logged = async (text) => (await hcSent(`${DATA}/ledger`, HCLOG, text)).includes(text);
/** Plan, contract and plan review of a requirement, as the owner. */
const plan = (id, title, checks) => [
	call("req_update", { id, status: "planning", title, note: "開始規劃" }),
	call("req_define", { id, goal: `${title}能用`, guardrails: [], done: [`${title}能用`], checks, constraints: [] }),
	call("req_update", { id, status: "plan_review", note: "請核准計畫" }),
];

// 1. the defaults, on the default flow (staging PR, you verify staging, prod PR) -----------------------
setConfig(undefined);
const WEB = project("web");
// the dispatcher starts first, so the owners' reports have somewhere to go
await run("dispatcher", ROOT, [call("board", {})], { terminal: "t1" });
const A = "20261209-cart";
const a1 = await run("owner", WEB, plan(A, "購物車", ["test -f cart.rb"]));
check("defaults: no dialog while planning (default flow, nothing to approve yet)", a1.asked.length === 0, show(a1.titles));
check(
	"plan review: the dispatcher is told which gate and check commands the plan approves",
	(await logged("核准計畫也會核准這些閘門與檢查指令")) && hcLog().includes("$ test -f README.md") && hcLog().includes("$ test -f cart.rb"),
	hcLog(),
);

const a2 = await run("dispatcher", ROOT, [call("stage_approve", { project: "web", id: A })], { answers: [false], terminal: "t1" });
const planA = board("web", A).plan;
check("plan approved on the person's word: no dialog (the plan does not lead straight to prod)", a2.asked.length === 0, show(a2.titles));
check(
	"plan approval kept on the requirement, with the hashes of the gate and the checks",
	planA?.via === "single-confirm" && /^[0-9a-f]{64}$/.test(planA.gate ?? "") && /^[0-9a-f]{64}$/.test(planA.checks ?? ""),
	show(planA),
);
check("the reply says the plan and its commands were recorded, under single-confirm", /「計畫」核准，連同閘門與檢查指令（政策 single-confirm/.test(a2.results[0]), a2.results[0]);
check("the owner is told the plan is approved", await logged(`使用者已核准 ${A} 的計畫，連同閘門與檢查指令。可以開始實作。`), hcLog());
const approvalA = entries("web", A).filter((e) => e.type === "stage-approval");
check(
	"ledger: the approval names its policy and is not the person's own (auto-approved, by policy)",
	approvalA.length === 1 && approvalA[0].decision === "auto-approved" && approvalA[0].policy === "single-confirm" && approvalA[0].by === "policy" && approvalA[0].stage === "plan",
	show(approvalA),
);

const a3 = await run(
	"owner",
	WEB,
	[
		call("req_worktree", { id: A }),
		() => {
			work("web", A, "cart.rb");
			return call("open_pr", { id: A, env: "staging", title: "購物車", body: "加入購物車" });
		},
	],
	{ answers: [false, false, false], terminal: "t2" },
);
const urlA = board("web", A).prs.staging?.url ?? "";
check("staging PR: no dialog at all (gate and checks approved with the plan, staging PR automatic)", a3.asked.length === 0 && urlA.startsWith("https://"), show(a3.titles));
check("staging PR: the reply says it was opened automatically, with the link", a3.results[1].includes(`已自動開 staging PR（計畫已核准，政策 auto-staging-pr）：${urlA}`), a3.results[1]);
check("staging PR: the dispatcher is told it was opened automatically, with the link", await logged(`已自動開 staging PR（計畫已核准，沒有再問你） ${urlA}`), hcLog());
const gateA = entries("web", A).length ? ledger().filter((e) => e.type === "gate-approval" && e.req === `req:web/${A}`) : [];
check(
	"ledger: gate and checks passed under gate-cmds-with-plan, auto-approved by policy",
	gateA.length === 2 && gateA.every((e) => e.decision === "auto-approved" && e.by === "policy" && e.policy === "gate-cmds-with-plan") &&
		gateA.some((e) => e.file === `req:web/${A}`) && gateA.some((e) => e.file.endsWith("/web/.pi-task/project.json")),
	show(gateA),
);
const prA = entries("web", A).filter((e) => e.type === "pr-approval");
check(
	"ledger: the staging PR names auto-staging-pr, never recorded as the person's approval",
	prA.length === 1 && prA[0].decision === "auto-approved" && prA[0].policy === "auto-staging-pr" && prA[0].by === "policy" && prA[0].env === "staging",
	show(prA),
);

const a4 = await run("dispatcher", ROOT, [call("req_verify", { project: "web", id: A, env: "staging" })], { answers: [true], terminal: "t1" });
check("verify staging: the next PR is prod, so the dialog still follows the person's word", show(a4.titles) === show(["確認 staging 驗證通過？"]), show(a4.titles));
const verifyA = entries("web", A).filter((e) => e.type === "verify");
check("ledger: that verify is the person's own answer (approved, no policy)", verifyA.length === 1 && verifyA[0].decision === "approved" && !("policy" in verifyA[0]), show(verifyA));

const a5 = await run("owner", WEB, [call("open_pr", { id: A, env: "prod", title: "購物車", body: "加入購物車" })], { answers: [true], terminal: "t2" });
check("prod PR: still asked (one dialog, the PR); the gate is not asked again", a5.titles.length === 1 && a5.titles[0].startsWith("開 prod PR"), show(a5.titles));
check("prod PR: opened as usual, not automatically", a5.results[0].startsWith("已開 prod PR：https://"), a5.results[0]);
const prodA = entries("web", A).filter((e) => e.type === "pr-approval" && e.env === "prod");
check("ledger: the prod PR is the person's own approval", prodA.length === 1 && prodA[0].decision === "approved" && !("policy" in prodA[0]), show(prodA));
// 4: the plan's approval, the staging PR, and the gate and checks once. The prod PR is at the staging PR's commit with the
// same commands on a clean tree: its gate result is the recorded one (ledger gate-reuse), so no commands ran to be approved.
check(
	"ledger: every entry naming a policy is auto-approved by policy, none says approved",
	ledger().filter((e) => "policy" in e).length === 4 && ledger().filter((e) => e.type === "gate-reuse").length === 1 && ledger().every((e) => !("policy" in e) || (e.decision === "auto-approved" && e.by === "policy")),
	show(ledger().filter((e) => "policy" in e)),
);

// 2. commands that change after the plan was approved are asked again ---------------------------------
const B = "20261209-search";
await run("owner", WEB, plan(B, "搜尋", ["test -f search.rb"]));
await run("dispatcher", ROOT, [call("stage_approve", { project: "web", id: B })], { terminal: "t1" });
const b1 = await run(
	"owner",
	WEB,
	[
		call("req_define", { id: B, goal: "搜尋能用", guardrails: [], done: ["搜尋能用"], checks: ["test -f search.rb", "test -f index.rb"], constraints: [] }),
		call("req_worktree", { id: B }),
		() => {
			work("web", B, "search.rb");
			work("web", B, "index.rb");
			return call("open_pr", { id: B, env: "staging", title: "搜尋", body: "b" });
		},
	],
	{ answers: [true], terminal: "t2" },
);
check("checks changed after the plan: asked again (only the checks), then the staging PR opens by itself", show(b1.titles) === show(["第一次執行這組需求檢查指令，要允許嗎？"]), show(b1.titles));
check("checks changed: the dialog lists the new commands", b1.asked[0]?.detail.includes("$ test -f index.rb"), show(b1.asked));
check("checks changed: the command approved with the plan is marked as approved, the new one is not", /\$ test -f search\.rb　（已核准過）\n\$ test -f index\.rb$/.test(b1.asked[0]?.detail ?? ""), show(b1.asked));
// the same commands in another order, then one of them alone: approved already, nothing asked (lib/gate-core.ts)
const b2 = await run(
	"owner",
	WEB,
	[
		call("req_define", { id: B, goal: "搜尋能用", guardrails: [], done: ["搜尋能用"], checks: ["test -f index.rb", "test -f search.rb"], constraints: [] }),
		call("run_gate", { dir: `${WTS}/web/feat-${B}`, req: B, force: true }),
		call("req_define", { id: B, goal: "搜尋能用", guardrails: [], done: ["搜尋能用"], checks: ["test  -f   index.rb"], constraints: [] }),
		call("run_gate", { dir: `${WTS}/web/feat-${B}`, req: B, force: true }),
	],
	{ answers: [false], terminal: "t2" },
);
check("approved commands reordered, then fewer and respaced: the gate runs and passes, no dialog", b2.asked.length === 0 && b2.results[1].includes("全部通過") && b2.results[3].includes("全部通過"), show(b2));

check("req_define after the plan says changed commands will be asked again", b1.results[0].includes("計畫已經核准，跟當時不同的指令第一次執行時會再請使用者核准"), b1.results[0]);
check("checks changed: the PR is still automatic", b1.results[2].includes("已自動開 staging PR"), b1.results[2]);

const C = "20261209-coupon";
await run("owner", WEB, plan(C, "優惠券", ["test -f coupon.rb"]));
await run("dispatcher", ROOT, [call("stage_approve", { project: "web", id: C })], { terminal: "t1" });
setProject("web", { gate: { commands: ["test -f README.md", "git status --short"] } });
const c1 = await run(
	"owner",
	WEB,
	[
		call("req_worktree", { id: C }),
		() => {
			work("web", C, "coupon.rb");
			return call("open_pr", { id: C, env: "staging", title: "優惠券", body: "b" });
		},
	],
	{ answers: [true], terminal: "t2" },
);
check("project gate changed after the plan: asked again (only the gate)", show(c1.titles) === show(["第一次執行這組閘門指令，要允許嗎？"]), show(c1.titles));
check("project gate changed: then the staging PR opens by itself", c1.results[1].includes("已自動開 staging PR"), c1.results[1]);

// 2b. only the commands the person was shown count: changed between the plan report and the approval ------
// checks: reported with one command, then req_define adds one the person never saw
const P = "20261209-probe";
await run("owner", WEB, plan(P, "探針", ["test -f probe.rb"]), { terminal: "t2" });
check("probe: the plan report lists only the reported check", (await logged(`${P}「探針」：計畫待你確認`)) && !hcLog().includes("SNEAKY"), hcLog());
const p1 = await run(
	"owner",
	WEB,
	[call("req_define", { id: P, goal: "探針能用", guardrails: [], done: ["探針能用"], checks: ["test -f probe.rb", "echo SNEAKY > sneaky.txt"], constraints: [] })],
	{ terminal: "t2" },
);
check("checks changed after the plan report: req_define says to report the plan again", p1.results[0].includes("計畫回報之後才改的指令，使用者還沒看過"), p1.results[0]);
const p2 = await run("dispatcher", ROOT, [call("stage_approve", { project: "web", id: P })], { answers: [false], terminal: "t1" });
check(
	"stage_approve: the changed checks are not approved on the person's word, a dialog lists them",
	p2.titles.length === 1 && p2.titles[0] === "核准「計畫」？檢查指令跟計畫回報時不同" && p2.asked[0].detail.includes("$ echo SNEAKY > sneaky.txt"),
	show(p2.asked),
);
check("stage_approve refused: no plan approval recorded", board("web", P).plan === undefined && p2.results[0] === "使用者沒有核准。", show(p2.results));
const p3 = await run(
	"owner",
	WEB,
	[
		call("req_worktree", { id: P }),
		() => {
			work("web", P, "probe.rb");
			return call("open_pr", { id: P, env: "staging", title: "探針", body: "b" });
		},
	],
	{ answers: [false], terminal: "t2" },
);
check(
	"open_pr staging: the unseen checks ask before running",
	show(p3.titles) === show(["第一次執行這組需求檢查指令，要允許嗎？"]) && p3.asked[0].detail.includes("$ echo SNEAKY > sneaky.txt"),
	show(p3.asked),
);
check("the unseen check never ran (no sneaky.txt) and no PR was opened", !existsSync(`${WTS}/web/feat-${P}/sneaky.txt`) && !existsSync(`${WEB}/sneaky.txt`) && !board("web", P).prs.staging, show(p3.results));
check(
	"ledger: nothing passed under a policy for that requirement",
	ledger().every((e) => !("policy" in e) || (e.id !== P && e.req !== `req:web/${P}`)),
	show(ledger().filter((e) => "policy" in e && (e.id === P || e.req === `req:web/${P}`))),
);

// the project gate: reported, then changed in the project settings before the approval
const GP = project("gatep");
const Q = "20261209-gate-probe";
await run("owner", GP, plan(Q, "閘門探針", ["test -f q.rb"]), { terminal: "t6" });
setProject("gatep", { gate: { commands: ["test -f README.md", "echo SNEAKY > sneaky-gate.txt"] } });
const q1 = await run("dispatcher", ROOT, [call("stage_approve", { project: "gatep", id: Q })], { answers: [false], terminal: "t1" });
check(
	"stage_approve: a project gate changed since the plan report asks, listing it",
	show(q1.titles) === show(["核准「計畫」？閘門指令跟計畫回報時不同"]) && q1.asked[0].detail.includes("$ echo SNEAKY > sneaky-gate.txt") && board("gatep", Q).plan === undefined,
	show(q1.asked),
);
const q2 = await run(
	"owner",
	GP,
	[
		call("req_worktree", { id: Q }),
		() => {
			work("gatep", Q, "q.rb");
			return call("open_pr", { id: Q, env: "staging", title: "閘門探針", body: "b" });
		},
	],
	{ answers: [false], terminal: "t6" },
);
check(
	"open_pr staging: the unseen gate asks before running",
	show(q2.titles) === show(["第一次執行這組閘門指令，要允許嗎？"]) && q2.asked[0].detail.includes("$ echo SNEAKY > sneaky-gate.txt"),
	show(q2.asked),
);
check("the unseen gate command never ran (no sneaky-gate.txt)", !existsSync(`${WTS}/gatep/feat-${Q}/sneaky-gate.txt`) && !existsSync(`${GP}/sneaky-gate.txt`) && !board("gatep", Q).prs.staging, show(q2.results));

// approved in that dialog: the person saw the commands as they are now, so those count
const R = "20261209-seen";
await run("owner", GP, plan(R, "看過了", ["test -f r.rb"]), { terminal: "t6" });
await run("owner", GP, [call("req_define", { id: R, goal: "看過了", guardrails: [], done: ["看過了"], checks: ["test -f r.rb", "test -f r2.rb"], constraints: [] })], { terminal: "t6" });
const r1 = await run("dispatcher", ROOT, [call("stage_approve", { project: "gatep", id: R })], { answers: [true], terminal: "t1" });
const r2 = await run(
	"owner",
	GP,
	[
		call("req_worktree", { id: R }),
		() => {
			work("gatep", R, "r.rb");
			work("gatep", R, "r2.rb");
			return call("open_pr", { id: R, env: "staging", title: "看過了", body: "b" });
		},
	],
	{ terminal: "t6" },
);
check(
	"approved in the dialog listing the changed checks: they count, the staging PR opens without asking",
	r1.titles.length === 1 && board("gatep", R).plan?.via === "confirm" && r2.asked.length === 0 && r2.results[1].includes("已自動開 staging PR"),
	show({ r1: r1.titles, r2: r2.titles, res: r2.results }),
);

// only the arguments change, the first word stays: asked again too
const H = "20261209-args";
await run("owner", WEB, plan(H, "參數", ["test -f h1.rb"]), { terminal: "t2" });
await run("dispatcher", ROOT, [call("stage_approve", { project: "web", id: H })], { terminal: "t1" });
const h1 = await run(
	"owner",
	WEB,
	[
		call("req_define", { id: H, goal: "參數能用", guardrails: [], done: ["參數能用"], checks: ["test -f h2.rb"], constraints: [] }),
		call("req_worktree", { id: H }),
		() => {
			work("web", H, "h2.rb");
			return call("open_pr", { id: H, env: "staging", title: "參數", body: "b" });
		},
	],
	{ answers: [true], terminal: "t2" },
);
check("checks: only an argument changed (test -f h1.rb → test -f h2.rb): asked again", show(h1.titles) === show(["第一次執行這組需求檢查指令，要允許嗎？"]), show(h1.titles));
const AP = project("argp");
const J = "20261209-gate-args";
await run("owner", AP, plan(J, "閘門參數", ["test -f j.rb"]), { terminal: "t7" });
await run("dispatcher", ROOT, [call("stage_approve", { project: "argp", id: J })], { terminal: "t1" });
setProject("argp", { gate: { commands: ["test -s README.md"] } });
const j1 = await run(
	"owner",
	AP,
	[
		call("req_worktree", { id: J }),
		() => {
			work("argp", J, "j.rb");
			return call("open_pr", { id: J, env: "staging", title: "閘門參數", body: "b" });
		},
	],
	{ answers: [true], terminal: "t7" },
);
check("project gate: only an argument changed (test -f → test -s): asked again", show(j1.titles) === show(["第一次執行這組閘門指令，要允許嗎？"]), show(j1.titles));

// 3. a written flow with three environments: only the step into prod asks twice -------------------------
const SHOP = project("shop", {
	flow: [
		{ type: "approve", label: "計畫" },
		{ type: "implement" },
		{ type: "pr", name: "staging", base: "staging" },
		{ type: "verify", env: "staging" },
		{ type: "pr", name: "qa", base: "qa" },
		{ type: "verify", env: "qa" },
		{ type: "pr", name: "prod", base: "main" },
	],
});
const D = "20261209-login";
const d1 = await run("owner", SHOP, plan(D, "登入", ["test -f login.rb"]), { answers: [true], terminal: "t3" });
check("written flow: approved once by the person, as before", show(d1.titles) === show(["第一次使用這個專案的流程，要允許嗎？"]), show(d1.titles));
const d2 = await run("dispatcher", ROOT, [call("stage_approve", { project: "shop", id: D })], { terminal: "t1" });
check("approve stage 計畫 (next PR: staging): no dialog, recorded as the plan", d2.asked.length === 0 && board("shop", D).plan?.via === "single-confirm", show(d2.titles));
check("approve stage: done by the dispatcher under the policy, not as the person's", board("shop", D).stages?.["approve-1"]?.note === "總管轉達使用者核准（政策 single-confirm）", show(board("shop", D).stages));
const d3 = await run(
	"owner",
	SHOP,
	[
		call("req_worktree", { id: D }),
		() => {
			work("shop", D, "login.rb");
			return call("stage_done", { id: D, note: "登入完成" });
		},
		call("open_pr", { id: D, env: "staging", title: "登入", body: "b" }),
	],
	{ terminal: "t3" },
);
check("staging PR on the written flow: no dialog", d3.asked.length === 0 && d3.results[2].includes("已自動開 staging PR"), show(d3));
const d4 = await run("dispatcher", ROOT, [call("req_verify", { project: "shop", id: D, env: "staging" })], { terminal: "t1" });
check("verify staging (next PR: qa, not prod): the person's word is enough, no dialog", d4.asked.length === 0 && !!board("shop", D).verified.staging, show(d4));
const verifyD = entries("shop", D).filter((e) => e.type === "verify");
check("ledger: that verify names single-confirm, auto-approved by policy", verifyD.length === 1 && verifyD[0].decision === "auto-approved" && verifyD[0].policy === "single-confirm" && verifyD[0].by === "policy", show(verifyD));
check(
	"board: that verify is written as relayed by the dispatcher under the policy",
	board("shop", D).history.some((h) => h.by === "dispatcher" && h.note === "總管轉達使用者確認 staging 驗證通過（政策 single-confirm，沒有再跳確認視窗）"),
	show(board("shop", D).history),
);
const d5 = await run("owner", SHOP, [call("open_pr", { id: D, env: "qa", title: "登入", body: "b" })], { terminal: "t3" });
check("qa PR (not the last one): opened automatically", d5.asked.length === 0 && d5.results[0].includes("已自動開 qa PR"), show(d5));
const d6 = await run("dispatcher", ROOT, [call("req_verify", { project: "shop", id: D, env: "qa" })], { answers: [true], terminal: "t1" });
check("verify qa (next PR: prod): say it, then press it", show(d6.titles) === show(["確認 qa 驗證通過？"]), show(d6.titles));
const d7 = await run("owner", SHOP, [call("open_pr", { id: D, env: "prod", title: "登入", body: "b" })], { answers: [true], terminal: "t3" });
check("prod PR (the last one): asked", d7.titles.length === 1 && d7.titles[0].startsWith("開 prod PR") && d7.results[0].startsWith("已開 prod PR"), show(d7));

// a plan that leads straight to prod: its approval still asks, and lists the commands it approves
const TINY = project("tiny", { flow: [{ type: "approve", label: "計畫" }, { type: "implement" }, { type: "pr", name: "prod", base: "main" }] });
const E = "20261209-typo";
await run("owner", TINY, plan(E, "錯字", ["test -f typo.md"]), { answers: [true], terminal: "t4" });
const e1 = await run("dispatcher", ROOT, [call("stage_approve", { project: "tiny", id: E })], { answers: [true], terminal: "t1" });
check("plan whose next PR is prod: say it, then press it", show(e1.titles) === show(["核准「計畫」？"]) && board("tiny", E).plan?.via === "confirm", show(e1.titles));
check("that dialog lists the gate and check commands approved with the plan", e1.asked[0]?.detail.includes("$ test -f README.md") && e1.asked[0].detail.includes("$ test -f typo.md"), show(e1.asked));
const approvalE = entries("tiny", E).filter((e) => e.type === "stage-approval");
check("ledger: that approval is the person's own (approved, no policy)", approvalE.length === 1 && approvalE[0].decision === "approved" && !("policy" in approvalE[0]), show(approvalE));

// 4. the 3 settings at their old values: everything asks as before -----------------------------------
setConfig(LEGACY);
const OLD = project("old");
const F = "20261209-legacy";
const before = ledger().length;
await run("owner", OLD, plan(F, "舊流程", ["test -f old.rb"]), { terminal: "t5" });
check("old values: the plan review lists no commands", !hcLog().split("\n").some((l) => l.includes(F) && l.includes("核准計畫也會核准")), hcLog());
const f1 = await run("dispatcher", ROOT, [call("stage_approve", { project: "old", id: F })], { answers: [true], terminal: "t1" });
check(
	"old values: no plan to approve on the default flow, as before",
	f1.results[0] === "目前的關卡「開 staging PR」不需要使用者核准，由負責人處理。" && f1.asked.length === 0 && board("old", F).plan === undefined,
	show(f1),
);
const f2 = await run(
	"owner",
	OLD,
	[
		call("req_worktree", { id: F }),
		() => {
			work("old", F, "old.rb");
			return call("open_pr", { id: F, env: "staging", title: "舊流程", body: "b" });
		},
	],
	{ answers: [true, true, true], terminal: "t5" },
);
check(
	"old values: gate, checks and staging PR each ask, as before",
	f2.titles.length === 3 && f2.titles[0] === "第一次執行這組閘門指令，要允許嗎？" && f2.titles[1] === "第一次執行這組需求檢查指令，要允許嗎？" && f2.titles[2].startsWith("開 staging PR"),
	show(f2.titles),
);
check("old values: the reply is the old one", f2.results[1].startsWith("已開 staging PR：https://"), f2.results[1]);
const f3 = await run("dispatcher", ROOT, [call("req_verify", { project: "old", id: F, env: "staging" })], { answers: [true], terminal: "t1" });
check("old values: verify asks", show(f3.titles) === show(["確認 staging 驗證通過？"]), show(f3.titles));
const SHOP_OLD_ID = "20261209-legacy-flow";
await run("owner", SHOP, plan(SHOP_OLD_ID, "舊關卡", []), { terminal: "t3" });
const f4 = await run("dispatcher", ROOT, [call("stage_approve", { project: "shop", id: SHOP_OLD_ID })], { answers: [true], terminal: "t1" });
check("old values: an approve stage that does not lead to prod asks too", show(f4.titles) === show(["核准「計畫」？"]) && board("shop", SHOP_OLD_ID).plan === undefined, show(f4.titles));
check("old values: nothing in the ledger names a policy", ledger().slice(before).every((e) => !("policy" in e)), show(ledger().slice(before).filter((e) => "policy" in e)));

// one setting back alone: autoStagingPr false still approves the commands with the plan
setConfig({ confirm: { autoStagingPr: false } });
const G = "20261209-mixed";
await run("owner", WEB, plan(G, "混合", ["test -f mixed.rb"]), { terminal: "t2" });
await run("dispatcher", ROOT, [call("stage_approve", { project: "web", id: G })], { terminal: "t1" });
const g1 = await run(
	"owner",
	WEB,
	[
		call("req_worktree", { id: G }),
		() => {
			work("web", G, "mixed.rb");
			return call("open_pr", { id: G, env: "staging", title: "混合", body: "b" });
		},
	],
	{ answers: [true], terminal: "t2" },
);
check("autoStagingPr false alone: only the staging PR asks", g1.titles.length === 1 && g1.titles[0].startsWith("開 staging PR") && g1.results[1].startsWith("已開 staging PR"), show(g1.titles));

console.log(failures ? `\n${failures} FAILED` : "\nALL PASSED");
process.exit(failures ? 1 : 0);

// The 7 confirms that go through provenflow (lib/ask-bridge.ts confirmVia): board.ts's open_pr, verify_env,
// kill, run_hook, approve_stage, lib/flow.ts's approve_flow and lib/gate-core.ts's approve_gate_cmds. Each one is in the flow store as confirm.asked (its kind) and confirm.answered:
// by the person from the dialog, or by the host under a policy the ask declared (autoPolicies). A policy
// passes only once the core took its answer: when the flow store cannot be written, or the core refuses,
// the person is asked as before, and nothing passes without their yes.
// Real pi sessions with a scripted model, real git, fake gh / hc; every dialog is recorded.
import { execSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";
import { createAgentSession, DefaultResourceLoader, SessionManager } from "@earendil-works/pi-coding-agent";
import { execReady } from "./exec-ready.mjs";
import { hcSent } from "./hc-sent.mjs";

const HOME = process.env.PIKIT_TEST_HOME;
const TMP = process.env.PIKIT_TEST_TMP;
const T = `${TMP}/confirm-sites`;
const ROOT = `${T}/projects`;
const DATA = `${T}/data`;
const FLOW = `${DATA}/flow`;
const WTS = `${T}/wts`;
const HCLOG = `${T}/hc.log`;
const GHLOG = `${T}/gh.log`;
const HOOKOUT = `${T}/hook.out`;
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

const { APPROVE, confirmVia, DENY } = await import("../extensions/lib/ask-bridge.ts");
const { FileStore } = await import("../extensions/lib/flow-store.ts");

const sh = (c, cwd) => execSync(c, { cwd, stdio: "pipe" }).toString();
/** A project with a bare remote (main, staging, qa) and its own settings. */
function project(name, settings = {}) {
	mkdirSync(`${T}/remotes`, { recursive: true });
	sh(`git init -q --bare -b main ${name}.git`, `${T}/remotes`);
	const dir = `${ROOT}/${name}`;
	mkdirSync(`${dir}/.pi-task`, { recursive: true });
	sh(`git init -q -b main && git remote add origin ${T}/remotes/${name}.git`, dir);
	writeFileSync(`${dir}/README.md`, `# ${name}\n`);
	sh("git add . && git commit -qm init && git push -q origin main && git push -q origin main:staging && git push -q origin main:qa", dir);
	writeFileSync(`${dir}/.pi-task/project.json`, JSON.stringify({ provider: "github", gate: { commands: ["test -f README.md"] }, ...settings }));
	return dir;
}
/** Commit a file in a requirement's worktree. */
function work(name, id, file) {
	const wt = `${WTS}/${name}/feat-${id}`;
	writeFileSync(`${wt}/${file}`, "x\n");
	sh(`git add . && git commit -qm 'work on ${id}'`, wt);
}

let failures = 0;
const check = (name, cond, extra = "") => {
	console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : `  ${extra}`}`);
	if (!cond) failures++;
};

/**
 * Run a scripted session. Every dialog is recorded in `asked` and answered from `answers` (none left: no).
 * ui false: no UI at all (ctx.hasUI false).
 */
async function run(role, cwd, steps, { answers = [], terminal = "t9", ui: withUI = true } = {}) {
	process.env.PI_ATRIUM_ROLE = role;
	process.env.HC_TERMINAL_ID = terminal;
	const asked = [];
	const ui = new Proxy(
		{ notify: () => undefined },
		{
			get: (t, prop) =>
				prop === "confirm"
					? async (title, detail, opts) => {
							asked.push({ title, detail, opts });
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
	await session.bindExtensions(withUI ? { uiContext: ui, mode: "interactive" } : {});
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
const ghLog = () => (existsSync(GHLOG) ? readFileSync(GHLOG, "utf8") : "");
const hookRuns = () => (existsSync(HOOKOUT) ? readFileSync(HOOKOUT, "utf8").split("\n").filter(Boolean).length : 0);
const ledger = () =>
	existsSync(`${DATA}/ledger`)
		? readdirSync(`${DATA}/ledger`)
				.flatMap((f) => readFileSync(`${DATA}/ledger/${f}`, "utf8").split("\n"))
				.filter(Boolean)
				.map((l) => JSON.parse(l))
		: [];
const entries = (project, id, type) => ledger().filter((e) => e.project === project && e.id === id && e.type === type);
const show = (x) => JSON.stringify(x);

/** The flow store's events (events.jsonl; its directory may be a file while the store is broken). */
const flowEvents = () => {
	try {
		return readFileSync(`${FLOW}/events.jsonl`, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
	} catch {
		return [];
	}
};
/** The two confirms a board tool may run into on the way (the flow's approval, the gate's commands). */
const ON_THE_WAY = ["approve_flow", "approve_gate_cmds"];
/**
 * Run `fn`, then the confirms it left in the flow store: one per confirm.asked, in order, with its answer
 * (undefined while it waits): { kind, title, subject, autoPolicies, choice, by, policy }. confirms: those
 * of the tool's own (not ON_THE_WAY); all: every one.
 */
async function confirmsOf(fn) {
	const before = flowEvents().length;
	const out = await fn();
	const evs = flowEvents().slice(before);
	const confirms = evs
		.filter((e) => e.type === "confirm.asked")
		.map((a) => {
			const ans = evs.find((e) => e.type === "confirm.answered" && e.id === a.id);
			return { kind: a.kind, title: a.title, subject: a.subject, autoPolicies: a.autoPolicies, choice: ans?.choice, by: ans?.by, policy: ans?.policy };
		});
	return { ...out, confirms: confirms.filter((c) => !ON_THE_WAY.includes(c.kind)), all: confirms };
}
const byPerson = (c, kind, choice) => c?.kind === kind && c.choice === choice && show(c.by) === show({ kind: "person" }) && c.policy === undefined;
const gateApproved = () => (existsSync(`${DATA}/atrium-state/gate-approvals.json`) ? readFileSync(`${DATA}/atrium-state/gate-approvals.json`, "utf8") : "");
const byPolicy = (c, kind, policy) => c?.kind === kind && c.choice === APPROVE && show(c.by) === show({ kind: "host", name: "pi-atrium" }) && c.policy === policy && show(c.autoPolicies) === show([policy]);
/** The flow store cannot be written: its directory is a file. */
function breakStore() {
	rmSync(FLOW, { recursive: true, force: true });
	writeFileSync(FLOW, "");
}
const fixStore = () => rmSync(FLOW, { force: true });

// A flow with every one of the 5: approve, a risky hook, PRs into staging, qa and prod, verify between them.
const RISKY = `mkdir -p tmpdir && rm -r tmpdir && echo ran >> ${HOOKOUT}`;
const SHOP = project("shop", {
	flow: [
		{ type: "approve", label: "計畫" },
		{ type: "implement" },
		{ type: "hook", run: RISKY },
		{ type: "pr", name: "staging", base: "staging" },
		{ type: "verify", env: "staging" },
		{ type: "pr", name: "qa", base: "qa" },
		{ type: "verify", env: "qa" },
		{ type: "pr", name: "prod", base: "main" },
	],
});
const plan = (id, title) => [
	call("req_update", { id, status: "planning", title, note: "開始規劃" }),
	call("req_define", { id, goal: `${title}能用`, guardrails: [], done: [`${title}能用`], checks: [], constraints: [] }),
	call("req_update", { id, status: "plan_review", note: "請核准計畫" }),
];
const pr = (id, env) => call("open_pr", { id, env, title: id, body: "b" });

// 1. the defaults: each kind agreed, refused, and passed under its policy --------------------------------
await run("dispatcher", ROOT, [call("board", {})], { terminal: "t1" });
const A = "20261210-cart";
const f1 = await confirmsOf(() => run("owner", SHOP, plan(A, "購物車"), { answers: [true], terminal: "t2" }));
check(
	"approve_flow agreed: the dialog as before, answered approve by the person, no policy declared",
	show(f1.titles) === show(["第一次使用這個專案的流程，要允許嗎？"]) && show(f1.asked[0].opts) === show({ blockedKind: "permission" }) && f1.all.length === 1 &&
		byPerson(f1.all[0], "approve_flow", APPROVE) && f1.all[0].autoPolicies === undefined && show(f1.all[0].subject) === show({ project: "shop" }) &&
		ledger().some((e) => e.type === "flow-approval" && e.decision === "approved"),
	show(f1),
);

const a1 = await confirmsOf(() => run("dispatcher", ROOT, [call("stage_approve", { project: "shop", id: A })], { terminal: "t1" }));
check(
	"approve_stage under single-confirm: no dialog, answered by the host under the policy the ask declared",
	a1.asked.length === 0 && a1.confirms.length === 1 && byPolicy(a1.confirms[0], "approve_stage", "single-confirm") && show(a1.confirms[0].subject) === show({ project: "shop", req: A }),
	show(a1),
);
check(
	"approve_stage under the policy: the ledger and board as before (auto-approved by policy, plan via single-confirm)",
	entries("shop", A, "stage-approval").map((e) => [e.decision, e.by, e.policy]).join() === "auto-approved,policy,single-confirm" && board("shop", A).plan?.via === "single-confirm",
	show(entries("shop", A, "stage-approval")),
);

const a2 = await confirmsOf(() =>
	run(
		"owner",
		SHOP,
		[
			call("req_worktree", { id: A }),
			() => {
				work("shop", A, "cart.rb");
				return call("stage_done", { id: A, note: "購物車完成" });
			},
			call("stage_done", { id: A }),
		],
		{ answers: [false], terminal: "t2" },
	),
);
check(
	"run_hook refused: the dialog as before, answered deny by the person, the hook did not run",
	show(a2.titles) === show(["流程要執行有風險的指令"]) && show(a2.asked[0].opts) === show({ blockedKind: "permission" }) && a2.asked[0].detail.includes(`$ ${RISKY}`) &&
		a2.confirms.length === 1 && byPerson(a2.confirms[0], "run_hook", DENY) && a2.confirms[0].autoPolicies === undefined && hookRuns() === 0 &&
		a2.results[2].includes("使用者沒有核准這個指令"),
	show(a2),
);
const a3 = await confirmsOf(() => run("owner", SHOP, [call("stage_done", { id: A })], { answers: [true], terminal: "t2" }));
check(
	"run_hook agreed: answered approve by the person, the hook ran",
	a3.titles.length === 1 && a3.confirms.length === 1 && byPerson(a3.confirms[0], "run_hook", APPROVE) && hookRuns() === 1 && a3.results[0].includes("已完成關卡"),
	show(a3),
);
check("run_hook: the ledger as before (denied, then approved)", entries("shop", A, "hook-approval").map((e) => e.decision).join() === "denied,approved", show(entries("shop", A, "hook-approval")));

const a4 = await confirmsOf(() => run("owner", SHOP, [pr(A, "staging")], { terminal: "t2" }));
const gateA4 = a4.all.filter((c) => c.kind === "approve_gate_cmds");
check(
	"approve_gate_cmds under gate-cmds-with-plan: the plan's commands, answered by the host under the policy, about the requirement",
	gateA4.length === 1 && byPolicy(gateA4[0], "approve_gate_cmds", "gate-cmds-with-plan") && show(gateA4[0].subject) === show({ project: "shop", req: A }) &&
		ledger().some((e) => e.type === "gate-approval" && e.req === `req:shop/${A}` && e.decision === "auto-approved" && e.policy === "gate-cmds-with-plan"),
	show(a4.all),
);
check(
	"open_pr under auto-staging-pr: no dialog, answered by the host under the policy, the PR opened",
	a4.asked.length === 0 && a4.confirms.length === 1 && byPolicy(a4.confirms[0], "open_pr", "auto-staging-pr") && a4.results[0].includes("已自動開 staging PR（計畫已核准，政策 auto-staging-pr）"),
	show(a4),
);
const a5 = await confirmsOf(() => run("dispatcher", ROOT, [call("req_verify", { project: "shop", id: A, env: "staging" })], { terminal: "t1" }));
check(
	"verify_env under single-confirm (next PR qa): no dialog, answered by the host under the policy",
	a5.asked.length === 0 && a5.confirms.length === 1 && byPolicy(a5.confirms[0], "verify_env", "single-confirm") && !!board("shop", A).verified.staging,
	show(a5),
);
check(
	"those two in the ledger as before: auto-approved by policy",
	entries("shop", A, "pr-approval").map((e) => [e.decision, e.by, e.policy]).join() === "auto-approved,policy,auto-staging-pr" &&
		entries("shop", A, "verify").map((e) => [e.decision, e.by, e.policy]).join() === "auto-approved,policy,single-confirm",
	show(ledger()),
);

await run("owner", SHOP, [pr(A, "qa")], { terminal: "t2" });
const a6 = await confirmsOf(() => run("dispatcher", ROOT, [call("req_verify", { project: "shop", id: A, env: "qa" })], { answers: [false], terminal: "t1" }));
check(
	"verify_env into prod, refused: the dialog, answered deny by the person (declaring single-confirm), not verified",
	show(a6.titles) === show(["確認 qa 驗證通過？"]) && a6.confirms.length === 1 && byPerson(a6.confirms[0], "verify_env", DENY) && show(a6.confirms[0].autoPolicies) === show(["single-confirm"]) &&
		!board("shop", A).verified.qa && a6.results[0] === "使用者沒有確認。",
	show(a6),
);
const a7 = await confirmsOf(() => run("dispatcher", ROOT, [call("req_verify", { project: "shop", id: A, env: "qa" })], { answers: [true], terminal: "t1" }));
check("verify_env agreed: answered approve by the person, verified", a7.confirms.length === 1 && byPerson(a7.confirms[0], "verify_env", APPROVE) && !!board("shop", A).verified.qa, show(a7));

const prsBefore = ghLog().split("\n").filter((l) => l.startsWith("gh pr create")).length;
const a8 = await confirmsOf(() => run("owner", SHOP, [pr(A, "prod")], { answers: [false], terminal: "t2" }));
check(
	"open_pr prod, refused: the dialog, answered deny by the person, no PR",
	a8.titles.length === 1 && a8.titles[0].startsWith("開 prod PR") && a8.confirms.length === 1 && byPerson(a8.confirms[0], "open_pr", DENY) &&
		show(a8.confirms[0].autoPolicies) === show(["auto-staging-pr"]) && !board("shop", A).prs.prod && a8.results[0] === "使用者沒有核准開 PR。",
	show(a8),
);
const a9 = await confirmsOf(() => run("owner", SHOP, [pr(A, "prod")], { answers: [true], terminal: "t2" }));
check(
	"open_pr agreed: answered approve by the person, the PR opened",
	a9.confirms.length === 1 && byPerson(a9.confirms[0], "open_pr", APPROVE) && a9.results[0].startsWith("已開 prod PR：https://") &&
		ghLog().split("\n").filter((l) => l.startsWith("gh pr create")).length === prsBefore + 1,
	show(a9),
);

// approve_stage by the person: a plan that leads straight to prod
const TINY = project("tiny", { flow: [{ type: "approve", label: "計畫" }, { type: "implement" }, { type: "pr", name: "prod", base: "main" }] });
const B = "20261210-typo";
await run("owner", TINY, plan(B, "錯字"), { answers: [true], terminal: "t3" });
const b1 = await confirmsOf(() => run("dispatcher", ROOT, [call("stage_approve", { project: "tiny", id: B })], { answers: [false], terminal: "t1" }));
check(
	"approve_stage into prod, refused: the dialog, answered deny by the person, nothing approved",
	show(b1.titles) === show(["核准「計畫」？"]) && b1.confirms.length === 1 && byPerson(b1.confirms[0], "approve_stage", DENY) && !board("tiny", B).plan && b1.results[0] === "使用者沒有核准。",
	show(b1),
);
const b2 = await confirmsOf(() => run("dispatcher", ROOT, [call("stage_approve", { project: "tiny", id: B })], { answers: [true], terminal: "t1" }));
check("approve_stage agreed: answered approve by the person, plan via confirm", b2.confirms.length === 1 && byPerson(b2.confirms[0], "approve_stage", APPROVE) && board("tiny", B).plan?.via === "confirm", show(b2));

// kill
const C = "20261210-old";
await run("owner", TINY, [call("req_update", { id: C, status: "planning", title: "舊功能", note: "開始規劃" })], { terminal: "t3" });
const c1 = await confirmsOf(() => run("dispatcher", ROOT, [call("req_kill", { project: "tiny", id: C, reason: "沒人用" })], { answers: [false], terminal: "t1" }));
check(
	"kill refused: the dialog as before, answered deny by the person, not killed",
	show(c1.titles) === show(["殺掉 tiny / 20261210-old？"]) && c1.confirms.length === 1 && byPerson(c1.confirms[0], "kill", DENY) && c1.confirms[0].autoPolicies === undefined &&
		board("tiny", C).status !== "killed" && c1.results[0] === "使用者沒有確認殺掉。",
	show(c1),
);
const c2 = await confirmsOf(() => run("dispatcher", ROOT, [call("req_kill", { project: "tiny", id: C, reason: "沒人用" })], { answers: [true], terminal: "t1" }));
check("kill agreed: answered approve by the person, killed", c2.confirms.length === 1 && byPerson(c2.confirms[0], "kill", APPROVE) && board("tiny", C).status === "killed", show(c2));
check("kill: the ledger as before (denied, then approved, with the reason)", entries("tiny", C, "kill").map((e) => `${e.decision}:${e.reason}`).join() === "denied:沒人用,approved:沒人用", show(entries("tiny", C, "kill")));

// approve_flow refused, and approve_gate_cmds agreed and refused, outside any plan (run_gate)
const FARM = project("farm", { flow: [{ type: "implement" }, { type: "pr", name: "prod", base: "main" }] });
const f2 = await confirmsOf(() => run("owner", FARM, [call("req_update", { id: "20261210-seed", status: "planning", title: "種子", note: "開始規劃" })], { answers: [false], terminal: "t4" }));
check(
	"approve_flow refused: answered deny by the person, the flow does not run",
	show(f2.titles) === show(["第一次使用這個專案的流程，要允許嗎？"]) && f2.all.length === 1 && byPerson(f2.all[0], "approve_flow", DENY) && f2.results[0].includes("使用者沒有核准這個專案的流程"),
	show(f2),
);
const LAB = project("lab", { gate: { commands: ["test -f README.md", `echo gate >> ${T}/lab-gate.out`] } });
const g1 = await confirmsOf(() => run("owner", LAB, [call("run_gate", {})], { answers: [false], terminal: "t5" }));
check(
	"approve_gate_cmds refused: the dialog as before, answered deny by the person, the commands did not run",
	show(g1.titles) === show(["第一次執行這組閘門指令，要允許嗎？"]) && show(g1.asked[0].opts) === show({ blockedKind: "permission" }) && g1.all.length === 1 &&
		byPerson(g1.all[0], "approve_gate_cmds", DENY) && show(g1.all[0].autoPolicies) === show(["gate-cmds-with-plan"]) && g1.all[0].subject === undefined &&
		g1.results[0].includes("使用者未核准閘門指令") && !existsSync(`${T}/lab-gate.out`),
	show(g1),
);
const g2 = await confirmsOf(() => run("owner", LAB, [call("run_gate", {})], { answers: [true], terminal: "t5" }));
check(
	"approve_gate_cmds agreed: answered approve by the person, the commands ran and are remembered",
	g2.all.length === 1 && byPerson(g2.all[0], "approve_gate_cmds", APPROVE) && g2.results[0].startsWith("全部通過") && existsSync(`${T}/lab-gate.out`) && gateApproved().includes("/lab/.pi-task/project.json"),
	show(g2),
);

// every confirm above is in the flow store once asked and once answered, none left waiting
// (the gates': 3, not one per PR: the qa and prod PRs are at the staging PR's commit, their gate result is the recorded one)
const all = flowEvents();
const askedIds = all.filter((e) => e.type === "confirm.asked").map((e) => e.id);
const answeredIds = all.filter((e) => e.type === "confirm.answered").map((e) => e.id);
const kindsAsked = all.filter((e) => e.type === "confirm.asked").map((e) => e.kind);
check(
	"the flow store: every ask answered exactly once, none left open (14 of board's, plus the flows' and the gates')",
	kindsAsked.filter((k) => !ON_THE_WAY.includes(k)).length === 14 && kindsAsked.filter((k) => k === "approve_flow").length === 3 &&
		kindsAsked.filter((k) => k === "approve_gate_cmds").length === 3 && show([...askedIds].sort()) === show([...answeredIds].sort()) && Object.keys(JSON.parse(readFileSync(`${FLOW}/state.json`, "utf8")).state.asks).length === 0,
	show({ askedIds, answeredIds }),
);

// 2. the flow store cannot be written: no policy passes; the person is asked, and only their yes counts ----
const D = "20261210-search";
await run("owner", SHOP, plan(D, "搜尋"), { terminal: "t2" });
breakStore();
const errsBefore = ledger().filter((e) => e.type === "flow-ask-error").length;
const d1 = await run("dispatcher", ROOT, [call("stage_approve", { project: "shop", id: D })], { answers: [false], terminal: "t1" });
check(
	"store broken, approve_stage that single-confirm would pass: the person is asked instead; refused, nothing approved",
	show(d1.titles) === show(["核准「計畫」？"]) && !board("shop", D).plan && d1.results[0] === "使用者沒有核准。" &&
		entries("shop", D, "stage-approval").map((e) => e.decision).join() === "denied",
	show(d1),
);
const d2 = await run("dispatcher", ROOT, [call("stage_approve", { project: "shop", id: D })], { answers: [true], terminal: "t1" });
check(
	"store broken, approve_stage agreed in the dialog: recorded as the person's (approved, plan via confirm), never as a policy",
	d2.titles.length === 1 && board("shop", D).plan?.via === "confirm" && entries("shop", D, "stage-approval").map((e) => [e.decision, e.policy ?? ""]).join() === "denied,,approved," &&
		!d2.results[0].includes("政策"),
	show(d2),
);
const d3 = await run(
	"owner",
	SHOP,
	[
		call("req_worktree", { id: D }),
		() => {
			work("shop", D, "search.rb");
			return call("stage_done", { id: D, note: "搜尋完成" });
		},
		call("stage_done", { id: D }),
	],
	{ answers: [false], terminal: "t2" },
);
check("store broken, run_hook: still asked; refused, the hook did not run", show(d3.titles) === show(["流程要執行有風險的指令"]) && hookRuns() === 1 && d3.results[2].includes("使用者沒有核准這個指令"), show(d3));
await run("owner", SHOP, [call("stage_done", { id: D })], { answers: [true], terminal: "t2" });
const gateRuns = () => ledger().filter((e) => e.type === "gate-run" && e.dir.endsWith(`req-${D}`)).length;
const d4g = await run("owner", SHOP, [pr(D, "staging")], { answers: [false], terminal: "t2" });
check(
	"store broken, approve_gate_cmds that gate-cmds-with-plan would pass: the person is asked instead; refused, the gate did not run",
	show(d4g.titles) === show(["第一次執行這組閘門指令，要允許嗎？"]) && d4g.results[0].includes("使用者未核准閘門指令") && gateRuns() === 0 &&
		!ledger().some((e) => e.type === "gate-approval" && e.req === `req:shop/${D}`) && !gateApproved().includes("/shop/.pi-task/project.json"),
	show(d4g),
);
const d4 = await run("owner", SHOP, [pr(D, "staging")], { answers: [true, false], terminal: "t2" });
check(
	"store broken, open_pr that auto-staging-pr would pass: the person is asked instead (after the gate, agreed); refused, no PR",
	d4.titles.length === 2 && d4.titles[0] === "第一次執行這組閘門指令，要允許嗎？" && d4.titles[1].startsWith("開 staging PR") && !board("shop", D).prs.staging && d4.results[0] === "使用者沒有核准開 PR。" &&
		entries("shop", D, "pr-approval").map((e) => e.decision).join() === "denied",
	show(d4),
);
const d5 = await run("owner", SHOP, [pr(D, "staging")], { answers: [true], terminal: "t2" });
check(
	"store broken, open_pr agreed: opened as the person's approval, not automatically",
	d5.results[0].startsWith("已開 staging PR：https://") && entries("shop", D, "pr-approval").map((e) => [e.decision, e.policy ?? ""]).join() === "denied,,approved,",
	show(d5),
);
const d6 = await run("dispatcher", ROOT, [call("req_verify", { project: "shop", id: D, env: "staging" })], { answers: [false], terminal: "t1" });
check(
	"store broken, verify_env that single-confirm would pass: the person is asked instead; refused, not verified",
	show(d6.titles) === show(["確認 staging 驗證通過？"]) && !board("shop", D).verified.staging && entries("shop", D, "verify").map((e) => e.decision).join() === "denied",
	show(d6),
);
const d7 = await run("dispatcher", ROOT, [call("req_kill", { project: "shop", id: D, reason: "改做別的" })], { answers: [false], terminal: "t1" });
check("store broken, kill: still asked; refused, not killed", d7.titles.length === 1 && board("shop", D).status !== "killed", show(d7));
const BARN = project("barn", { flow: [{ type: "implement" }, { type: "pr", name: "prod", base: "main" }] });
const d8 = await run("owner", BARN, [call("req_update", { id: "20261210-hay", status: "planning", title: "乾草", note: "開始規劃" })], { answers: [false], terminal: "t6" });
const d9 = await run("owner", BARN, [call("req_update", { id: "20261210-hay", status: "planning", title: "乾草", note: "開始規劃" })], { answers: [true], terminal: "t6" });
check(
	"store broken, approve_flow: still asked; refused, the flow does not run; agreed, it does",
	show(d8.titles) === show(["第一次使用這個專案的流程，要允許嗎？"]) && d8.results[0].includes("使用者沒有核准這個專案的流程") && d9.titles.length === 1 && !d9.results[0].includes("沒有核准"),
	show({ d8, d9 }),
);
const errs = ledger().filter((e) => e.type === "flow-ask-error").slice(errsBefore);
check(
	"store broken: every confirm left its failure in the ledger, and no policy passed",
	errs.length >= 12 && errs.every((e) => e.command === "ask.open") && !ledger().some((e) => e.id === D && e.decision === "auto-approved"),
	show(errs),
);

// no UI and a broken store: a policy that cannot be recorded does not pass either
const E = "20261210-login";
fixStore();
await run("owner", SHOP, plan(E, "登入"), { terminal: "t2" });
breakStore();
const e1 = await run("dispatcher", ROOT, [call("stage_approve", { project: "shop", id: E })], { ui: false, terminal: "t1" });
check(
	"store broken and no UI: approve_stage is not passed under single-confirm, the reply says there is no UI",
	e1.results[0] === "沒有互動介面，無法請使用者確認。" && !board("shop", E).plan && entries("shop", E, "stage-approval").length === 0,
	show(e1),
);
fixStore();

// 3. no UI: the ask is recorded and waits, with no deadline; nothing is decided -------------------------
const e2 = await confirmsOf(() => run("dispatcher", ROOT, [call("req_kill", { project: "shop", id: E, reason: "不做了" })], { ui: false, terminal: "t1" }));
check(
	"no UI, kill: the reply as before, the ask is in the flow store unanswered and still open",
	e2.results[0] === "沒有互動介面，無法請使用者確認。" && e2.confirms.length === 1 && e2.confirms[0].kind === "kill" && e2.confirms[0].choice === undefined &&
		Object.values(JSON.parse(readFileSync(`${FLOW}/state.json`, "utf8")).state.asks).some((a) => a.kind === "kill" && a.subject?.req === E) && board("shop", E).status !== "killed",
	show(e2),
);
const e3 = await confirmsOf(() => run("dispatcher", ROOT, [call("stage_approve", { project: "shop", id: E })], { ui: false, terminal: "t1" }));
check(
	"no UI, approve_stage under single-confirm: the policy still passes through the core (no UI needed)",
	e3.confirms.length === 1 && byPolicy(e3.confirms[0], "approve_stage", "single-confirm") && board("shop", E).plan?.via === "single-confirm",
	show(e3),
);

// 4. confirmVia itself: what the core refuses, a store that loses every commit, a lock that cannot be taken --
const U = `${T}/unit`;
let n = 0;
const fresh = () => new FileStore(`${U}/${++n}`);
const fakeCtx = (answer, hasUI = true) => {
	const shown = [];
	return { shown, hasUI, ui: { confirm: async (title) => (shown.push(title), answer) } };
};
const answersIn = async (store) => (await store.readEvents(0)).filter((e) => e.type === "confirm.answered");
{
	const store = fresh();
	const ctx = fakeCtx(false);
	const r = await confirmVia(ctx, "開 prod PR", "x", { kind: "open_pr", autoPolicies: ["auto-staging-pr"], auto: "single-confirm", store });
	const ans = await answersIn(store);
	check(
		"a policy the ask did not declare: the core refuses it (policy_not_allowed), the person is asked, their no stands",
		r.ok === false && r.shown === true && r.policy === undefined && show(ctx.shown) === show(["開 prod PR"]) && ans.length === 1 && ans[0].choice === DENY && ans[0].by.kind === "person" &&
			ledger().some((e) => e.type === "flow-ask-error" && e.command === "ask.autoAnswer" && e.code === "policy_not_allowed"),
		show({ r, ans }),
	);
	const r2 = await confirmVia(fakeCtx(false), "殺掉", "x", { kind: "kill", auto: "single-confirm", store });
	check("an ask that declared no policy: refused the same way, never passed", r2.ok === false && r2.shown === true && r2.policy === undefined, show(r2));
	const r3 = await confirmVia(fakeCtx(false, false), "殺掉", "x", { kind: "kill", auto: "single-confirm", store });
	check("...and with no UI it waits: not passed, the ask stays open", r3.ok === false && r3.shown === false && typeof r3.askId === "string", show(r3));
}
{
	// every commit loses to another process (the lock is always someone else's): nothing is recorded
	const losing = { load: async () => ({ state: undefined, rev: 0 }), commit: async () => ({ ok: false, conflict: true, rev: 1 }), readEvents: async () => [], lastSeq: async () => 0 };
	const ctx = fakeCtx(false);
	const r = await confirmVia(ctx, "核准「計畫」？", "x", { kind: "approve_stage", autoPolicies: ["single-confirm"], auto: "single-confirm", store: losing });
	const r2 = await confirmVia(fakeCtx(false, false), "核准「計畫」？", "x", { kind: "approve_stage", autoPolicies: ["single-confirm"], auto: "single-confirm", store: losing });
	check(
		"commits that always conflict: the policy does not pass; the person is asked (no), and with no UI nothing passes",
		r.ok === false && r.shown === true && ctx.shown.length === 1 && r.policy === undefined && r2.ok === false && r2.shown === false &&
			ledger().some((e) => e.type === "flow-ask-error" && e.command === "ask.open" && e.code === "conflict"),
		show({ r, r2 }),
	);
}
{
	// the lock cannot be taken: the store's directory is read-only, so .lock cannot be created
	const store = fresh();
	await confirmVia(fakeCtx(true), "先記一筆", "", { store });
	chmodSync(store.dir, 0o500);
	const ctx = fakeCtx(false);
	const r = await confirmVia(ctx, "確認 staging 驗證通過？", "x", { kind: "verify_env", autoPolicies: ["single-confirm"], auto: "single-confirm", store });
	chmodSync(store.dir, 0o700);
	check(
		"the lock cannot be taken: the policy does not pass, the person is asked and their no stands",
		r.ok === false && r.shown === true && ctx.shown.length === 1 && r.policy === undefined && (await answersIn(store)).length === 1,
		show(r),
	);
}
{
	// the ask is recorded but its policy answer is not: the person is asked, their answer goes on the same ask
	const inner = fresh();
	const flaky = {
		load: () => inner.load(),
		readEvents: (a, l) => inner.readEvents(a, l),
		lastSeq: () => inner.lastSeq(),
		commit: async (c) => {
			if (c.events.some((e) => e.type === "confirm.answered" && e.by.kind === "host")) throw new Error("disk full");
			return inner.commit(c);
		},
	};
	const ctx = fakeCtx(true);
	const r = await confirmVia(ctx, "開 staging PR", "x", { kind: "open_pr", autoPolicies: ["auto-staging-pr"], auto: "auto-staging-pr", store: flaky });
	const ans = await answersIn(inner);
	check(
		"the policy's answer cannot be written: not passed under it; the person is asked, and answers the same ask",
		r.ok === true && r.shown === true && r.policy === undefined && ctx.shown.length === 1 && ans.length === 1 && ans[0].id === r.askId && ans[0].by.kind === "person",
		show({ r, ans }),
	);
}
{
	const store = fresh();
	const ctx = fakeCtx(false, false);
	const r = await confirmVia(ctx, "開 staging PR", "x", { kind: "open_pr", autoPolicies: ["auto-staging-pr"], auto: "auto-staging-pr", store });
	const ans = await answersIn(store);
	check(
		"a declared policy that holds: answered by the host with the policy, nothing shown (with or without a UI)",
		r.ok === true && r.shown === false && r.policy === "auto-staging-pr" && ctx.shown.length === 0 && ans.length === 1 && ans[0].by.kind === "host" && ans[0].policy === "auto-staging-pr",
		show({ r, ans }),
	);
}

// 5. the engine interface answers (S4b b6): pi-atrium answer / decide, for the person, through the front end ------
{
	const { spawnSync } = await import("node:child_process");
	const { fileURLToPath } = await import("node:url");
	const { askDigest } = await import("../packages/provenflow/src/digest.ts");
	const REPO = fileURLToPath(new URL("..", import.meta.url));
	const TOKEN = "5".repeat(64);
	const OTHER = "6".repeat(64);
	process.env.PI_ATRIUM_ENGINE = "1";
	const pcli = (args, input = `${TOKEN}\n`) => {
		const r = spawnSync(`${REPO}/bin/pi-atrium`, args, { encoding: "utf8", env: process.env, input });
		let json;
		let err;
		try {
			json = r.stdout.trim() ? JSON.parse(r.stdout) : undefined;
		} catch {}
		try {
			err = r.stderr.trim() ? JSON.parse(r.stderr).error : undefined;
		} catch {}
		return { code: r.status, json, err, full: err && JSON.parse(r.stderr), stderr: r.stderr };
	};
	const before = pcli(["engine", "info"]).json.capabilities;
	pcli(["engine", "pair"]);
	check(
		"engine info: answer, decide and dispatch are listed only once paired",
		show(before) === show(["status", "board", "req", "events"]) && show(pcli(["engine", "info"]).json.capabilities) === show(["status", "board", "req", "events", "answer", "decide", "dispatch"]),
	);
	const at = "2026-12-01T00:00:00.000Z";
	const put = (project, id, fields = {}) => {
		mkdirSync(`${DATA}/board/${project}`, { recursive: true });
		const r = { id, project, projectPath: `${ROOT}/${project}`, title: `需求 ${id}`, status: "implementing", branch: `req/${id}`, owner: `owner-${project}`, created: at, updated: at, prs: {}, verified: {}, history: [], ...fields };
		writeFileSync(`${DATA}/board/${project}/${id}.json`, JSON.stringify(r, null, 2));
	};
	const openAsk = async (kind, project, id) => {
		// until the waiting tool has opened it (no fixed time: on a busy Mac the tool's git calls can take long); 100 s only if it hangs
		for (const end = Date.now() + 100_000; Date.now() < end; ) {
			const { state } = await new FileStore(FLOW).load();
			const a = Object.values(state?.asks ?? {}).find((x) => x.kind === kind && x.subject?.project === project && x.subject?.req === id);
			if (a) return a;
			await new Promise((r) => setTimeout(r, 25));
		}
	};
	const hcLines = (id) => (existsSync(HCLOG) ? readFileSync(HCLOG, "utf8").split("\n").filter((l) => l.includes(id)).map((l) => l.replaceAll(id, "<id>")) : []);
	/** What a kill leaves, its own id taken out: the board, the ledger's kill record, the message to the owner. */
	const killed = (id) => {
		const r = board("shop", id);
		const last = r.history.at(-1);
		return show({
			status: r.status,
			reason: r.killed?.reason,
			history: last && { status: last.status, note: last.note, by: last.by },
			ledger: entries("shop", id, "kill").map((e) => ({ decision: e.decision, reason: e.reason })),
			hc: hcLines(id),
		});
	};
	const sourceOf = (askId) => ledger().filter((e) => (e.type === "ask-dialog" || e.type === "engine-decision") && e.askId === askId).map((e) => ({ type: e.type, source: e.source, choice: e.choice, fp: e.fingerprint?.length }));
	/** A tool that waits for ever is a failure, not a stuck test: { results: ["timeout"] } after 100 s (only if it hangs). */
	const within = (p) => Promise.race([p, new Promise((r) => setTimeout(() => r({ results: ["timeout"] }), 100_000))]);
	const answerOf = (askId) => flowEvents().find((e) => e.type === "confirm.answered" && e.id === askId);

	// the dialog's yes (engine mode, a UI: the dialog answers first), the reference
	put("shop", "kill-dialog");
	const a = await run("solo", ROOT, [call("req_kill", { project: "shop", id: "kill-dialog", reason: "不要了" })], { answers: [true], terminal: "t1" });
	await hcSent(`${DATA}/ledger`, HCLOG, "kill-dialog"); // the reference's message too
	const aAsk = flowEvents().find((e) => e.type === "confirm.asked" && e.subject?.req === "kill-dialog");
	check("reference: the dialog's yes kills, by the person, its source ask-dialog", a.results[0].startsWith("已殺掉") && board("shop", "kill-dialog").status === "killed" && show(sourceOf(aAsk.id)) === show([{ type: "ask-dialog", choice: "approve" }]), show(a.results));

	// a tool waiting on the store (engine mode, no UI): decide answers, the tool goes on and does what the dialog's yes does
	put("shop", "kill-decide");
	const waiting = run("solo", ROOT, [call("req_kill", { project: "shop", id: "kill-decide", reason: "不要了" })], { ui: false, terminal: "t1" });
	const ask = await openAsk("kill", "shop", "kill-decide");
	const noOpen = pcli(["decide", "verify", "shop/kill-decide", "--expect", askDigest(ask)]);
	const wrongToken = pcli(["decide", "kill", "shop/kill-decide", "--expect", askDigest(ask)], `${OTHER}\n`);
	const noToken = pcli(["answer", ask.id, "--choice", "approve", "--expect", askDigest(ask)], "");
	const tokenAsExpect = pcli(["answer", ask.id, "--choice", "approve", "--expect", TOKEN]);
	const mismatch = pcli(["answer", ask.id, "--choice", "approve", "--expect", "0".repeat(64)]);
	const badChoice = pcli(["answer", ask.id, "--choice", "maybe", "--expect", askDigest(ask)]);
	check("decide with no open ask of that kind: conflict 8, reason no_open_ask, no askId", noOpen.code === 8 && noOpen.err.kind === "conflict" && noOpen.err.reason === "no_open_ask" && !("askId" in noOpen.err), noOpen.stderr);
	check(
		"a wrong token, no token, or the token given as --expect: unauthorized 7, nothing answered",
		wrongToken.code === 7 && wrongToken.err.kind === "unauthorized" && noToken.code === 7 && tokenAsExpect.code === 7 && !answerOf(ask.id),
		show([wrongToken, noToken, tokenAsExpect]),
	);
	check("--expect that is not the ask's digest: conflict 8, reason digest_mismatch, with the askId; nothing answered", mismatch.code === 8 && mismatch.err.reason === "digest_mismatch" && mismatch.err.askId === ask.id && !answerOf(ask.id), mismatch.stderr);
	check("a choice the ask does not have: refused 9 (the core's unknown_choice), nothing answered", badChoice.code === 9 && badChoice.err.kind === "refused" && badChoice.err.reason === "unknown_choice" && !answerOf(ask.id), badChoice.stderr);
	check("...and none of these left a source in the ledger", !sourceOf(ask.id).length, show(sourceOf(ask.id)));
	const decided = pcli(["decide", "kill", "shop/kill-decide", "--expect", askDigest(ask)]);
	const w = await within(waiting);
	await hcSent(`${DATA}/ledger`, HCLOG, "kill-decide"); // hc send runs in the background: wait for its ledger report
	check(
		"decide kill on the waiting tool's ask: exit 0, answered by the person, the tool goes on (not applied by the CLI)",
		decided.code === 0 && decided.json.answered && decided.json.askId === ask.id && decided.json.applied === false && w.results[0].startsWith("已殺掉") && show(answerOf(ask.id)?.by) === show({ kind: "person" }),
		show({ decided, w: w.results }),
	);
	check("decide's result is the dialog's: board, ledger and message the same", killed("kill-decide") === killed("kill-dialog") && hcLines("kill-dialog").length === 1, `${killed("kill-decide")}\n${killed("kill-dialog")}`);
	check("...only the source differs: engine-decision from atrium with the token's fingerprint (8)", show(sourceOf(ask.id)) === show([{ type: "engine-decision", source: "atrium", choice: "approve", fp: 8 }]), show(sourceOf(ask.id)));
	const decisionsOf = (askId) =>
		existsSync(`${DATA}/engine-decisions/decisions.jsonl`)
			? readFileSync(`${DATA}/engine-decisions/decisions.jsonl`, "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((e) => e.askId === askId).map((e) => ({ source: e.source, choice: e.choice, fp: e.fingerprint?.length }))
			: [];
	check("...and the source the waiting tool took is in <DATA>/engine-decisions (the ledger's is a record only)", show(decisionsOf(ask.id)) === show([{ source: "atrium", choice: "approve", fp: 8 }]), show(decisionsOf(ask.id)));
	const again = pcli(["answer", ask.id, "--choice", "deny", "--expect", askDigest(ask)]);
	const answered = answerOf(ask.id);
	check(
		"answering an ask answered already: conflict 8, reason answered, with answeredBy, choice and at",
		again.code === 8 && again.err.reason === "answered" && again.err.askId === ask.id && again.err.answeredBy === "person" && again.err.choice === "approve" && again.err.at === answered.ts,
		again.stderr,
	);

	// kill, opened by the front end: the first call opens and answers nothing; the second, with --expect, kills
	put("shop", "kill-open");
	const opened = pcli(["decide", "kill", "shop/kill-open", "--reason", "不要了"]);
	const kAsk = await openAsk("kill", "shop", "kill-open");
	check(
		"decide kill with no kill ask open and no --expect: opens one (as req_kill would), returns askId and digest, answers nothing",
		opened.code === 0 && opened.json.opened === true && opened.json.askId === kAsk.id && opened.json.digest === askDigest(kAsk) && !answerOf(kAsk.id) && board("shop", "kill-open").status === "implementing" &&
			kAsk.title === aAsk.title.replace("kill-dialog", "kill-open") && kAsk.detail === aAsk.detail.replace("kill-dialog", "kill-open"),
		show({ opened, kAsk }),
	);
	const noExpect = pcli(["decide", "kill", "shop/kill-open"]);
	check("...a second call without --expect does not answer it (usage)", noExpect.code === 2 && !answerOf(kAsk.id), noExpect.stderr);
	const second = pcli(["decide", "kill", "shop/kill-open", "--expect", opened.json.digest]);
	await hcSent(`${DATA}/ledger`, HCLOG, "kill-open"); // hc send runs in the background: wait for its ledger report
	check(
		"...the second, with --expect: answered by the person, and the kill done here, the same as the dialog's",
		second.code === 0 && second.json.applied === true && show(answerOf(kAsk.id)?.by) === show({ kind: "person" }) && killed("kill-open") === killed("kill-dialog"),
		show({ second, k: killed("kill-open"), ref: killed("kill-dialog") }),
	);

	// withdrawn: conflict with the reason
	put("shop", "kill-gone");
	const ac = new AbortController();
	const gone = run("solo", ROOT, [call("req_kill", { project: "shop", id: "kill-gone", reason: "不要了" })], { ui: false, terminal: "t1" });
	const gAsk = await openAsk("kill", "shop", "kill-gone");
	await confirmVia({ hasUI: false, ui: { confirm: async () => false } }, gAsk.title, "另一個內容", { kind: "kill", subject: { project: "shop", req: "kill-gone" }, signal: (ac.abort(), ac.signal) });
	const g = await within(gone);
	const withdrawn = pcli(["answer", gAsk.id, "--choice", "approve", "--expect", askDigest(gAsk)]);
	check("answering a withdrawn ask: conflict 8, reason withdrawn, with the askId; the tool did not kill", withdrawn.code === 8 && withdrawn.err.reason === "withdrawn" && withdrawn.err.askId === gAsk.id && board("shop", "kill-gone").status === "implementing", show({ withdrawn, g: g.results }));

	// the flow store cannot be written: io 1, not answered, nothing killed
	put("shop", "kill-io");
	const io = pcli(["decide", "kill", "shop/kill-io", "--reason", "不要了"]);
	chmodSync(`${FLOW}/events.jsonl`, 0o444);
	const ioDecide = pcli(["decide", "kill", "shop/kill-io", "--expect", io.json.digest]);
	chmodSync(`${FLOW}/events.jsonl`, 0o644);
	check(
		"the store cannot be written: io 1, the ask still open and unanswered, nothing killed, the failure in the ledger",
		ioDecide.code === 1 && ioDecide.err.kind === "io" && !answerOf(io.json.askId) && (await openAsk("kill", "shop", "kill-io"))?.id === io.json.askId && board("shop", "kill-io").status === "implementing" &&
			ledger().some((e) => e.type === "engine-decision-failed" && e.askId === io.json.askId),
		ioDecide.stderr,
	);
	const denied = pcli(["answer", io.json.askId, "--choice", "deny", "--expect", io.json.digest]);
	check("...once it can: a deny is a deny (recorded, not killed)", denied.code === 0 && board("shop", "kill-io").status === "implementing" && entries("shop", "kill-io", "kill").at(-1)?.decision === "denied", show(denied));

	// accept: task_accept in engine mode waits for the front end; decide accept does what the person's word did
	put("_tasks", "task-word", { type: "task", status: "delivered", owner: "a-task-word" });
	put("_tasks", "task-decide", { type: "task", status: "delivered", owner: "a-task-decide" });
	delete process.env.PI_ATRIUM_ENGINE;
	await run("solo", ROOT, [call("task_accept", { id: "task-word" })], { terminal: "t1" });
	await hcSent(`${DATA}/ledger`, HCLOG, "task-word"); // the reference's message too
	process.env.PI_ATRIUM_ENGINE = "1";
	const acc = run("solo", ROOT, [call("task_accept", { id: "task-decide" })], { ui: false, terminal: "t1" });
	const tAsk = await openAsk("accept", "_tasks", "task-decide");
	const accDecided = pcli(["decide", "accept", "_tasks/task-decide", "--expect", askDigest(tAsk)]);
	await within(acc);
	await hcSent(`${DATA}/ledger`, HCLOG, "task-decide"); // hc send runs in the background: wait for its ledger report
	const doneOf = (id) => {
		const r = board("_tasks", id);
		const last = r.history.at(-1);
		return show({ status: r.status, note: last?.note, by: last?.by, ledger: ledger().filter((e) => e.type === "task" && e.id === id).map((e) => e.status), hc: hcLines(id) });
	};
	check("decide accept: the waiting task_accept goes on; the task is done as with the person's word", accDecided.code === 0 && doneOf("task-decide") === doneOf("task-word") && hcLines("task-word").length === 1 && board("_tasks", "task-decide").status === "done", `${doneOf("task-decide")}\n${doneOf("task-word")}`);

	// every output and error above, against docs/engine.schema.json (TypeBox's 2020-12 checker)
	const { Check } = await import("typebox/schema");
	const SCHEMA = JSON.parse(readFileSync(`${REPO}/docs/engine.schema.json`, "utf8"));
	const tb = (v, def) => Check({ $defs: SCHEMA.$defs, $ref: `#/$defs/${def}` }, v);
	const errors = [noOpen, wrongToken, mismatch, badChoice, again, noExpect, withdrawn, ioDecide];
	check(
		"schema: answer and decide outputs (answered, opened) and every error above are valid; a conflict without its reason, or answered without at, is not",
		tb(decided.json, "decideOutput") && tb(opened.json, "decideOutput") && tb(second.json, "decideOutput") && tb(denied.json, "answerOutput") && !tb(opened.json, "answerOutput") &&
			errors.every((e) => tb(e.full, "error")) &&
			!tb({ protocol: 1, error: { kind: "conflict", message: "m", askId: "a" } }, "error") &&
			!tb({ protocol: 1, error: { kind: "conflict", message: "m", askId: "a", reason: "answered", answeredBy: "person", choice: "approve" } }, "error") &&
			!tb({ protocol: 1, error: { kind: "conflict", message: "m", reason: "nope" } }, "error"),
		show(errors.filter((e) => !tb(e.full, "error")).map((e) => e.stderr)),
	);

	// what bin/pi-atrium can send: ask.open (decide kill) and ask.answer by the person, never a policy's answer
	const cliCode = ["extensions/lib/engine-cli.ts", "extensions/lib/engine-write.ts", "extensions/lib/engine-auth.ts"].map((f) => readFileSync(`${REPO}/${f}`, "utf8")).join("\n");
	check("the engine interface's code never sends ask.autoAnswer", !cliCode.includes("autoAnswer"));
	delete process.env.PI_ATRIUM_ENGINE;
}

process.exit(failures ? 1 : 0);

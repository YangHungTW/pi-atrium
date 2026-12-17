// A small fix should not be slowed by the flow itself. Five things, each with its checks here:
//  1. rm -r below the worktree's .pi-task/tmp/ is not asked about even when the line changes folder (lib/routine.ts);
//     nothing else is let through, and `builtin cd` no longer hides a change of folder.
//  2. a gate or check command the person approved is not asked about again (lib/gate-core.ts).
//  3. gate tools and 4. preflight are rules of the owner and the worker (roles/*.md).
//  5. the interruption budget, the friction report and its replay (lib/friction.ts).
// Real git and real commands for 2; the rest are strings.
import "./no-real-remote.mjs"; // first: git and pi sessions kept to the test folders and local remotes
import assert from "node:assert/strict";
import { execSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { test } from "node:test";

const T = `${realpathSync(process.env.PIKIT_TEST_TMP ?? tmpdir())}/simple-fix-${process.pid}`;
const REPO = `${T}/shop`;
const WT = `${T}/wt`;
rmSync(T, { recursive: true, force: true });
mkdirSync(REPO, { recursive: true });
for (const k of Object.keys(process.env)) if (k.startsWith("PI_ATRIUM_")) delete process.env[k];
delete process.env.CDPATH;
Object.assign(process.env, {
	PI_ATRIUM_STATE: `${T}/state`,
	PI_ATRIUM_BOARD: `${T}/board`,
	PI_ATRIUM_LEDGER: `${T}/ledger`,
	PI_ATRIUM_CONFIG: `${T}/atrium.json`,
	PI_ATRIUM_ROLE: "owner",
	GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t",
});
test.after(() => rmSync(T, { recursive: true, force: true }));

const { routineReason, worktreeContext } = await import("../extensions/lib/routine.ts");
const { runGate, sameCommand } = await import("../extensions/lib/gate-core.ts");
const { asksOf, budgetNote, category, frictionReport, interruptBudget, interruptions, ledgerOf, replay, storyOf, timelineOf, totalsOf } = await import("../extensions/lib/friction.ts");
const { loadConfig } = await import("../extensions/lib/config.ts");

const sh = (c, cwd = REPO) => execSync(c, { cwd, stdio: "pipe" }).toString().trim();
sh("git init -q -b main");
writeFileSync(`${REPO}/.git/info/exclude`, ".pi-task/\n");
writeFileSync(`${REPO}/app.rb`, "puts 1\n");
sh("git add . && git commit -qm init");
sh(`git worktree add -q -b req/x ${WT} main`);
mkdirSync(`${WT}/.pi-task/tmp/mut/src`, { recursive: true });
mkdirSync(`${WT}/src`, { recursive: true });

// 1. rm -r in the scratch folder ---------------------------------------------------------------------
const ctx = worktreeContext(WT);
const rm = (command) => routineReason("rm-recursive", command, ctx);

test("1. rm -r below .pi-task/tmp/ is routine though the line changes folder, from every folder the line may be in", () => {
	assert.ok(ctx && ctx.top === WT);
	for (const c of [
		"cd .pi-task/tmp/mut && npm test; rm -rf .pi-task/tmp/x", // cd taken: below the scratch folder too
		"cd .pi-task/tmp/mut && rm -rf .pi-task/tmp/mut/.pi-task/tmp/y",
		"cd .pi-task/tmp/mut; make; cd .pi-task/tmp/other; rm -rf .pi-task/tmp/a .pi-task/tmp/b/c", // two cds, each taken or not: all four folders keep it below scratch
		`cd src && rm -rf ${WT}/.pi-task/tmp/x`, // an absolute path: placed as before
		"rm -rf .pi-task/tmp/x && mkdir -p .pi-task/tmp/x",
	]) assert.ok(rm(c), c);
});

test("1. the path prefix is the limit: outside .pi-task/tmp/, the folder itself, .., a glob or an unreadable cd is asked as before", () => {
	for (const c of [
		"cd .pi-task/tmp && rm -rf x", // the cd may fail: x is then the worktree's x
		"cd src && rm -rf dist", // in the worktree, not in scratch: asked when the line moves
		"cd src && make; rm -rf .pi-task/tmp/a", // from src it is src/.pi-task/tmp/a: not the scratch folder
		"cd .pi-task/tmp/mut; cd src; rm -rf .pi-task/tmp/a", // the first cd may fail: then src is the worktree's src
		"cd .pi-task && rm -rf tmp",
		"cd .pi-task/tmp/mut && rm -rf .pi-task/tmp", // from the start folder: the scratch folder itself
		"cd .pi-task/tmp/mut && rm -rf ../b",
		"cd .pi-task/tmp/mut && rm -rf .pi-task/tmp/../../src",
		"cd / && rm -rf .pi-task/tmp/x",
		"cd .. && rm -rf .pi-task/tmp/x",
		"cd - ; rm -rf .pi-task/tmp/x",
		"cd ~ ; rm -rf .pi-task/tmp/x",
		'cd "$D" && rm -rf .pi-task/tmp/x',
		"cd .pi-task/tmp/mut 2>/dev/null; rm -rf .pi-task/tmp/x",
		"pushd .pi-task/tmp/mut; rm -rf .pi-task/tmp/x",
		"CDPATH=/ cd src; rm -rf .pi-task/tmp/x",
		"export CDPATH=/; cd src; rm -rf .pi-task/tmp/x",
		"cd() { builtin cd /; }; cd src; rm -rf .pi-task/tmp/x",
		"alias cd=true; cd src; rm -rf .pi-task/tmp/x",
		"cd .pi-task/tmp/mut && rm -rf .pi-task/tmp/*",
		"cd .pi-task/tmp/mut && rm -rf .pi-task/tmp/x /etc",
		"cd src && sudo rm -rf .pi-task/tmp/x",
	]) assert.equal(rm(c), undefined, c);
	process.env.CDPATH = "/";
	assert.equal(rm("cd src; rm -rf .pi-task/tmp/x"), undefined, "CDPATH in the environment: cd may go elsewhere");
	delete process.env.CDPATH;
});

test("1. a change of folder behind builtin, command or time is a change of folder: a relative target is asked", () => {
	for (const c of ["builtin cd / ; rm -rf x", "command cd /; rm -rf x", "time cd / && rm -rf src", "builtin cd /; rm -rf .pi-task/tmp/x"]) assert.equal(rm(c), undefined, c);
	assert.ok(rm("rm -rf src/dist"), "no change of folder: in the worktree, as before");
	assert.equal(rm("rm -rf /etc/x"), undefined);
	assert.equal(routineReason("git-push", "cd .pi-task/tmp/mut && git push origin main", ctx), undefined, "other rules are not relaxed");
});

test("1. a cd to the folder the line is in already is no move: agents prefix commands with cd <worktree> &&", () => {
	for (const c of [`cd ${WT} && rm -rf tmp/cache log/x`, `cd ${WT}/ && bundle exec rspec; rm -rf coverage`, "cd . && rm -rf src/dist", `cd ${WT} && make; cd ${WT} && rm -rf tmp/x`]) assert.ok(rm(c), c);
	for (const c of [
		`cd ${WT} && cd src && rm -rf dist`, // a second cd that does move
		`cd ${WT} && rm -rf .git`,
		`cd ${WT} && rm -rf .pi-task`,
		`cd ${WT} && rm -rf ../x`,
		`cd ${WT} && rm -rf $D`,
		`cd ${WT} && rm -rf *`,
		`cd ${T} && rm -rf x`, // another folder
		`cd ${REPO} && rm -rf x`, // the main checkout
		`builtin cd ${WT} && rm -rf src/dist`,
		`cd ${WT} 2>/dev/null && rm -rf src/dist`,
		`cd ${WT} && sudo rm -rf src/dist`,
	]) assert.equal(rm(c), undefined, c);
	const inSrc = { ...ctx, cwd: `${WT}/src` };
	assert.equal(routineReason("rm-recursive", `cd ${WT} && rm -rf dist`, inSrc), undefined, "run from src: the cd moves, and may fail");
	assert.ok(routineReason("rm-recursive", `cd ${WT}/src && rm -rf dist`, inSrc));
});

// 2. approvals are of commands ---------------------------------------------------------------------------
const pi = {
	exec: async (cmd, args, opts = {}) => {
		const r = spawnSync(cmd, args, { cwd: opts.cwd, encoding: "utf8" });
		return { stdout: r.stdout ?? "", stderr: r.stderr ?? "", code: r.status ?? 1, killed: false };
	},
};
const dialogs = [];
let answer = true;
const ui = { hasUI: true, ui: { confirm: async (title, detail) => (dialogs.push({ title, detail }), answer) } };
const gateWith = async (gate, checks) => {
	mkdirSync(`${REPO}/.pi-task`, { recursive: true });
	writeFileSync(`${REPO}/.pi-task/project.json`, JSON.stringify({ gate }));
	const before = dialogs.length;
	const res = await runGate(pi, REPO, ui, undefined, checks ? { key: "req:shop/fix", commands: checks, force: true } : undefined);
	return { res, asked: dialogs.slice(before) };
};
const ledger = (type) => (existsSync(`${T}/ledger`) ? readdirSync(`${T}/ledger`) : []).flatMap((f) => readFileSync(`${T}/ledger/${f}`, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l))).filter((e) => e.type === type);

test("2. sameCommand: spaces at the ends and runs of spaces, never inside a quoted command", () => {
	assert.equal(sameCommand("  npm   test \t"), "npm test");
	assert.equal(sameCommand(` grep "a  b" f `), `grep "a  b" f`);
	assert.notEqual(sameCommand("npm test"), sameCommand("npm test -- --watch"));
});

test("2. commands approved once are not asked about again: reordered, fewer, respaced, another timeout, or used as a requirement's check", async () => {
	let g = await gateWith({ commands: ["test -f app.rb", "true"] });
	assert.equal(g.res.pass, true, g.res.report);
	assert.equal(g.asked.length, 1, "the first run of the gate asks once");
	g = await gateWith({ commands: ["true", "test -f app.rb"] });
	assert.deepEqual([g.res.pass, g.asked.length], [true, 0], "reordered");
	g = await gateWith({ commands: ["test  -f   app.rb"], timeoutSec: 60 });
	assert.deepEqual([g.res.pass, g.asked.length], [true, 0], "fewer, respaced, another timeout");
	g = await gateWith({ commands: ["true"] }, ["test -f app.rb", "true"]);
	assert.deepEqual([g.res.pass, g.asked.length, g.res.reqChecks?.passed], [true, 0, 2], "the requirement's checks are the project's approved commands");
	assert.ok(ledger("gate-approval").some((e) => e.decision === "already-approved" && e.by === "record"));
});

test("2. a command that was not approved is asked once, with the approved ones marked; other arguments are another command; a no keeps it out", async () => {
	let g = await gateWith({ commands: ["true"] }, ["true", "test -d .git"]);
	assert.equal(g.asked.length, 1);
	assert.match(g.asked[0].detail, /\$ true　（已核准過）\n\$ test -d \.git$/);
	g = await gateWith({ commands: ["true"] }, ["test -d .git"]);
	assert.equal(g.asked.length, 0, "approved for this requirement a moment ago");
	g = await gateWith({ commands: ["true"] }, ["test -d .git -a -f app.rb"]);
	assert.equal(g.asked.length, 1, "the same program with other arguments is asked");
	answer = false;
	g = await gateWith({ commands: ["true"] }, ["test -e nowhere || true"]);
	assert.deepEqual([g.res.pass, g.asked.length], [false, 1]);
	g = await gateWith({ commands: ["true"] }, ["test -e nowhere || true"]);
	assert.equal(g.asked.length, 1, "refused: not kept as approved, asked again");
	answer = true;
	g = await gateWith({ commands: ["true", "test -d .git"] });
	assert.equal(g.asked.length, 1, "a requirement's approval does not approve the project's gate");
});

// 3, 4. the rules ------------------------------------------------------------------------------------
const role = (name) => readFileSync(new URL(`../roles/${name}.md`, import.meta.url), "utf8");

test("3. gate tools: no gate script built from nothing inside a requirement; existing CI checks first; self-tests in one command", () => {
	const owner = role("owner");
	const worker = role("worker");
	assert.match(owner, /閘門和檢查用現成的/);
	assert.match(owner, /不要在需求裡從零寫一支新的閘門或檢查腳本/);
	assert.match(owner, /另開一個任務去做，測試完備之後才放進需求的 checks/);
	assert.match(worker, /不要在需求裡從零寫閘門或檢查腳本/);
	assert.match(worker, /合成一個指令、一次跑完/);
	assert.match(worker, /不要一輪一輪拆開跑/);
});

test("credentials: the owner and the worker are told a token in the environment never reaches a command, and what to ask for", () => {
	for (const f of ["owner", "worker"]) {
		const md = readFileSync(new URL(`../roles/${f}.md`, import.meta.url), "utf8");
		assert.match(md, /只拿得到白名單裡的環境變數/, f);
		assert.match(md, /`GH_TOKEN`、`GITHUB_TOKEN`、`SSH_AUTH_SOCK`/, f);
		assert.match(md, /docker login <registry>/, f);
	}
	const owner = readFileSync(new URL("../roles/owner.md", import.meta.url), "utf8");
	assert.match(owner, /改 `~\/\.zshenv`、`atrium\.env` 或重啟 worker 都不會生效/);
});

test("4. preflight: before the worker starts, a smoke run of the gate and the project's list at once; any failure stops and is reported together", () => {
	const owner = role("owner");
	const at = owner.indexOf("開工前檢查（preflight）");
	assert.ok(at > 0 && at < owner.indexOf("`worker_start`（id）派 worker"), "before the worker is started");
	assert.match(owner, /第一次 `worker_start` 時，系統會先在還沒改過的 worktree 跑一次專案的開工前指令/);
	assert.match(owner, /憑證是否有效、Docker 映像能不能建/);
	assert.match(owner, /有任何一條沒過就\*\*不會啟動\*\*/);
	assert.match(owner, /有任何一項失敗就先停/);
	assert.match(owner, /一次列出所有/);
	assert.match(owner, /skipPreflight=使用者的原話/);
	assert.match(role("worker"), /用一個指令跑完整份清單、一次回報所有失敗的項目/);
});

// 5. the budget, the report, the replay -----------------------------------------------------------------------
const P = "shop";
const R = "20261216-basket";
const subject = { project: P, req: R };
let n = 0;
const at = (min) => new Date(Date.parse("2026-12-16T01:00:00Z") + min * 60_000).toISOString();
const ask = (min, kind, detail, by = "person", waitMin = 1, extra = {}) => {
	const id = `ask-${++n}`;
	return [
		{ type: "confirm.asked", ts: at(min), id, kind, title: `t ${kind}`, detail, subject, ...extra },
		{ type: "confirm.answered", ts: at(min + waitMin), id, choice: "approve", by: by === "person" ? { kind: "person" } : { kind: "host", name: "pi-atrium" }, ...(by === "person" ? {} : { policy: by }) },
	];
};
const perm = (command, rule = "rm-recursive") => `w-${R}（worker，終端 t9）　規則 ${rule}　位置 ${WT}\n${command}`;
const FLOW = [
	...ask(1, "approve_stage", "計畫"),
	...ask(3, "approve_gate_cmds", "/p/.pi-task/project.json\n\n$ bin/lint\n$ bin/test"),
	...ask(5, "approve_gate_cmds", `req:${P}/${R}\n\n$ bin/diff-gate\n$ bin/test`),
	...ask(9, "permission", perm("cd .pi-task/tmp/mut && bin/test; rm -rf .pi-task/tmp/x"), "person", 4),
	...ask(15, "approve_gate_cmds", `req:${P}/${R}\n\n$ bin/test\n$ bin/diff-gate`), // the same two, reordered
	...ask(18, "approve_gate_cmds", `req:${P}/${R}\n\n$ bin/diff-gate --strict`),
	...ask(20, "permission", perm("rm -rf .pi-task/tmp/x")),
	...ask(22, "permission", perm("sudo systemctl restart x", "sudo")),
	...ask(25, "approve_gate_cmds", `req:${P}/${R}\n\n$ bin/lint`, "gate-cmds-with-plan", 0),
	...ask(30, "open_pr", "開 prod PR"),
	{ type: "confirm.asked", ts: at(31), id: "ask-open", kind: "permission", title: "t", detail: perm("rm -rf /etc"), subject },
	...ask(2, "open_pr", "another requirement's", "person", 1, { subject: { project: P, req: "other" } }),
];
const EVENTS = [
	{ type: "req.created", ts: at(0), project: P, id: R },
	{ type: "req.status", ts: at(1), project: P, id: R, from: "planning", to: "plan_review" },
	{ type: "req.status", ts: at(2), project: P, id: R, from: "plan_review", to: "implementing", note: "計畫核准" },
	{ type: "req.stage", ts: at(2), project: P, id: R, stage: "implement" },
	{ type: "req.status", ts: at(26), project: P, id: R, from: "implementing", to: "verifying" },
	{ type: "req.status", ts: at(32), project: P, id: R, from: "verifying", to: "in_pr" },
	{ type: "req.status", ts: at(5), project: P, id: "other", from: "planning", to: "done" },
];
const LEDGER = [
	{ type: "gate-run", pass: false, dir: `/w/req-${R}`, failed: "bin/test" },
	{ type: "gate-run", pass: true, dir: `/w/req-${R}` },
	{ type: "gate-reuse", req: `req:${P}/${R}` },
	{ type: "acceptance", project: P, id: R, verdict: "pass" },
	{ type: "dispatch", name: `w-${R}` },
	{ type: "gate", rule: "rm-recursive", decision: "allowed", detail: `cd /w/req-${R} && rm -rf x` },
	{ type: "gate-run", pass: true, dir: "/w/req-other" },
];

test("5. interruptions: the requirement's confirmations the person answered, each with its kind or rule and how long it waited", () => {
	const asks = asksOf(FLOW, P, R);
	assert.equal(asks.length, 11);
	const mine = interruptions(asks);
	assert.equal(mine.length, 9, "not the one a policy answered, the open one, or another requirement's");
	assert.deepEqual(mine.map(category), ["approve_stage", "approve_gate_cmds", "approve_gate_cmds", "permission:rm-recursive", "approve_gate_cmds", "approve_gate_cmds", "permission:rm-recursive", "permission:sudo", "open_pr"]);
	assert.equal(mine[3].command, "cd .pi-task/tmp/mut && bin/test; rm -rf .pi-task/tmp/x");
	assert.equal(mine[3].where, WT);
	assert.deepEqual(timelineOf(EVENTS, P, R).map((p) => [p.status, p.ms / 60_000]), [["created", 1], ["plan_review", 1], ["implementing", 24], ["verifying", 6], ["in_pr", 0]]);
	assert.deepEqual(ledgerOf(LEDGER, P, R), { gateRuns: 2, gateFails: 1, gateReuses: 1, acceptanceRounds: 1, acceptanceFails: 0, agentsStarted: 1, failedCommands: { "bin/test": 1 }, rules: { "allowed rm-recursive": 1 } });
	assert.deepEqual(storyOf(EVENTS, P, R).map((x) => [x.to, x.reason ?? "", x.note]), [["plan_review", "", ""], ["implementing", "", "計畫核准"], ["verifying", "", ""], ["in_pr", "", ""]]);
	assert.deepEqual(totalsOf(timelineOf(EVENTS, P, R)).map((t) => [t.status, t.times, t.ms / 60_000]), [["implementing", 1, 24], ["verifying", 1, 6], ["created", 1, 1], ["plan_review", 1, 1], ["in_pr", 1, 0]]);
});

test("5. the budget: a small change over it is told to explain, with what the interruptions were; a large one, or no budget, is not", () => {
	const asks = asksOf(FLOW, P, R);
	const over = interruptBudget(asks, 125, 3, 200);
	assert.deepEqual([over.count, over.simple, over.over], [9, true, true]);
	assert.deepEqual(over.byCategory, { approve_stage: 1, approve_gate_cmds: 4, "permission:rm-recursive": 2, "permission:sudo": 1, open_pr: 1 });
	const note = budgetNote(over);
	assert.ok(note.includes("插斷預算超標") && note.includes("125 行") && note.includes("9 次") && note.includes("3 次以內") && note.includes("approve_gate_cmds 4 次") && note.includes("說明原因"), note);
	assert.equal(budgetNote(interruptBudget(asks, 200, 3, 200)), "", "200 lines is not small");
	assert.equal(budgetNote(interruptBudget(asks, 125, 9, 200)), "", "at the budget is within it");
	assert.equal(budgetNote(interruptBudget(asks, 125, null, 200)), "");
	assert.equal(budgetNote(interruptBudget(asks, 125, 3, null)), "");
	assert.deepEqual([loadConfig().config.owner.interruptBudget, loadConfig().config.owner.simpleChangeLines], [3, 200]);
	process.env.PI_ATRIUM_INTERRUPT_BUDGET = "none";
	process.env.PI_ATRIUM_SIMPLE_CHANGE_LINES = "50";
	assert.deepEqual([loadConfig().config.owner.interruptBudget, loadConfig().config.owner.simpleChangeLines], [null, 50]);
	process.env.PI_ATRIUM_INTERRUPT_BUDGET = "0";
	assert.match(loadConfig().error ?? "", /PI_ATRIUM_INTERRUPT_BUDGET/);
	delete process.env.PI_ATRIUM_INTERRUPT_BUDGET;
	delete process.env.PI_ATRIUM_SIMPLE_CHANGE_LINES;
});

test("5. replay of the case: scratch cleaning and commands already approved are no longer asked; the plan, a new command, sudo and the prod PR still are", () => {
	const r = replay(asksOf(FLOW, P, R));
	assert.equal(r.length, 9);
	assert.deepEqual(r.map((x) => x.now ?? "asked"), [
		"asked", // the plan
		"asked", // the project's gate, first time
		"asked", // bin/test was approved with the gate, bin/diff-gate was not
		"rm-in-worktree",
		"commands-already-approved",
		"asked", // other arguments
		"rm-in-worktree",
		"asked", // sudo
		"asked", // the prod PR
	]);
	const still = r.filter((x) => !x.now).length;
	assert.equal(still, 6, "9 interruptions, 3 of them gone");
});

test("5. the report: totals, phases, friction points, each interruption, the replay; a requirement with no records says so", () => {
	const text = frictionReport(P, R, EVENTS, FLOW, LEDGER, { replay: true, budget: 3 });
	for (const part of ["插斷使用者：9 次", "等使用者回答合計 12 分", "由政策自動回答、沒有打擾使用者：1 次；還沒回答：1 次", "閘門實際執行 2 次（沒過 1 次），沿用 1 次", "插斷預算 3 次：超過 6 次", "| implementing | 12-16 01:02 | 24 分 | 75% |", "| approve_gate_cmds | 4 | 4 分 |", "| permission:rm-recursive | 2 | 5 分 |", "不會（rm-in-worktree）", "不會（commands-already-approved）", "3 次不會再問，剩 6 次", "| implementing | 1 | 24 分 | 75% |", "| 12-16 01:02 | implementing | 1 分 | 計畫核准 |", "- 1 次：`bin/test`"]) assert.ok(text.includes(part), `${part}\n${text}`);
	assert.match(frictionReport("monaco-rails", "20261216-fop868-basket", EVENTS, FLOW, LEDGER), /找不到 monaco-rails\/20261216-fop868-basket 的紀錄/);
	const full = frictionReport(P, R, EVENTS, FLOW, LEDGER, { replay: true, full: true });
	assert.ok(full.includes("## 完整內容（現在還會問的）") && full.includes("sudo systemctl restart x") && full.includes("$ bin/diff-gate --strict") && full.includes(`位置 ${WT}`), full);
	assert.ok(!full.split("## 完整內容")[1].includes("rm -rf .pi-task/tmp/x"), "what is no longer asked is left out");
	assert.ok(frictionReport(P, R, EVENTS, FLOW, LEDGER, { full: true }).split("## 完整內容")[1].includes("rm -rf .pi-task/tmp/x"), "without the replay: every interruption");
});

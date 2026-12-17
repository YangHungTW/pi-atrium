// owner_report (extensions/report.ts): a worker's or reviewer's report goes to the requirement's current owner
// (lib/herdr.ts reportToOwnerWith: r.owner, else owner-<project>, else the outbox with project / req), saying who
// sends it and for which requirement; anywhere but the board's worktree of a requirement it is refused and nothing
// is sent or kept. Real git repos, a fake hc only: nothing reaches herdr, nothing under the real ~/.pi.
import "./no-real-remote.mjs"; // first: git and pi sessions kept to the test folders and local remotes
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const TMP = process.env.PIKIT_TEST_TMP ?? mkdtempSync(join(tmpdir(), "pi-atrium-owner-report-"));
const T = `${TMP}/owner-report`;
rmSync(T, { recursive: true, force: true });
mkdirSync(T, { recursive: true });
for (const k of Object.keys(process.env)) if (k.startsWith("PI_ATRIUM_") || k.startsWith("HC_")) delete process.env[k];
Object.assign(process.env, { PI_ATRIUM_DATA: `${T}/data`, PI_ATRIUM_CONFIG: `${T}/atrium.json`, PI_ATRIUM_ROLE: "worker", PI_ATRIUM_WATCH_EVERY_MS: "0", HC_TERMINAL_ID: "w-add-login" });

const { writeReq, readReq } = await import("../extensions/lib/board-store.ts");
const { takeOutbox } = await import("../extensions/lib/outbox.ts");
const { LEDGER_DIR } = await import("../extensions/lib/common.ts");

let failures = 0;
function check(name, cond, extra = "") {
	if (!cond) failures++;
	console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : `  ${extra}`}`);
}
const show = (x) => JSON.stringify(x);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const settle = async (until) => {
	for (let i = 0; i < 150 && !until(); i++) await sleep(20);
};
const ledger = () => {
	try {
		return readdirSync(LEDGER_DIR)
			.filter((f) => f.endsWith(".jsonl"))
			.flatMap((f) => readFileSync(join(LEDGER_DIR, f), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)));
	} catch {
		return [];
	}
};
const git = (...args) => {
	const r = spawnSync("git", args, { encoding: "utf8" });
	if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
};

// a project, the requirement's worktree on the board, a worktree the board does not know, one on the wrong branch
const REPO = `${T}/projects/shop`;
mkdirSync(REPO, { recursive: true });
git("init", "-q", "-b", "main", REPO);
git("-C", REPO, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "init");
const WT = `${T}/wt/add-login`;
const STRAY = `${T}/wt/stray`;
const WRONG = `${T}/wt/wrong`;
git("-C", REPO, "worktree", "add", "-q", "-b", "req/add-login", WT);
git("-C", REPO, "worktree", "add", "-q", "-b", "req/stray", STRAY);
git("-C", REPO, "worktree", "add", "-q", "-b", "req/other", WRONG);
const AT = "2026-12-15T10:00:00.000Z";
const req = (id, over = {}) => ({ id, project: "shop", projectPath: REPO, title: `T ${id}`, status: "implementing", branch: `req/${id}`, created: AT, updated: AT, prs: {}, verified: {}, history: [], ...over });
writeReq(req("add-login", { worktree: WT, owner: "t7" }));
writeReq(req("wrong", { worktree: WRONG }));
// who reports: its display name (lib/agent-names.ts) and terminal
const { displayName } = await import("../extensions/lib/agent-names.ts");
const W = `${displayName("w-add-login")} (w-add-login)`;
const R = `${displayName("r-add-login")} (r-add-login)`;
if (!/^worker - [A-Z][a-z]+ · add-login \(w-add-login\)$/.test(W) || !/^reviewer - [A-Z][a-z]+ · add-login \(r-add-login\)$/.test(R)) throw new Error(`display names: ${W} / ${R}`);

// the tool as pi loads it, with a fake hc: `live` says which terminals take a send
let calls = [];
let live = () => true;
const exec = (cmd, args) => {
	if (cmd !== "hc") return Promise.resolve({ code: 1, stdout: "", stderr: "not hc", killed: false });
	calls.push(args);
	return Promise.resolve({ code: live(args[1]) ? 0 : 1, stdout: "", stderr: "", killed: false });
};
const tools = {};
(await import("../extensions/report.ts")).default({ registerTool: (t) => (tools[t.name] = t), exec, on: () => {} });
const report = (cwd, kind, text) => tools.owner_report.execute("id", { kind, text }, undefined, undefined, { cwd, hasUI: false }).then((x) => x.content[0].text);
const fresh = (ok) => {
	calls = [];
	live = ok;
	takeOutbox();
};
const to = () => calls.map((a) => a[1]);

check("owner_report is registered", !!tools.owner_report);

// 1. delivery ------------------------------------------------------------------------------------------
fresh(() => true);
let said = await report(WT, "done", "完成：/wt/.pi-task/SUMMARY.md");
await settle(() => calls.length >= 1);
await sleep(100);
check("r.owner takes it: sent once, only to r.owner", show(to()) === show(["t7"]) && calls[0][0] === "send" && takeOutbox().length === 0, show(calls));
check("… the caller is told where it went", said.includes("t7"), said);
const first = calls[0]?.[2] ?? "";
check("the message starts with who sends it and for which requirement", first.startsWith(`[${W} · shop/add-login · 完成] `) && first.endsWith("完成：/wt/.pi-task/SUMMARY.md"), first);
check("… and is in the ledger", ledger().some((e) => e.type === "owner-report" && e.project === "shop" && e.id === "add-login" && e.kind === "done" && e.from === "w-add-login"));

fresh((t) => t === "owner-shop");
said = await report(WT, "stuck", "卡住：測試環境起不來");
await settle(() => calls.length >= 2);
await sleep(100);
check("r.owner fails: sent to owner-shop instead, nothing kept", show(to()) === show(["t7", "owner-shop"]) && calls[1][2].includes("卡住：測試環境起不來") && takeOutbox().length === 0, show(calls));

fresh(() => false);
await report(WT, "question", "可以改 README 嗎？");
await settle(() => ledger().some((e) => e.type === "report-queued" && String(e.text ?? "").includes("可以改 README 嗎？")));
const kept = takeOutbox();
check(
	"both fail: one entry in the outbox, with project and req (resent to the owner by the dispatcher's round)",
	show(to()) === show(["t7", "owner-shop"]) && kept.length === 1 && kept[0].project === "shop" && kept[0].req === "add-login" && kept[0].why === "send-failed" && kept[0].text.startsWith(`[${W} · shop/add-login · 提問] `),
	show([calls, kept]),
);

// 2. the reviewer, and where it came from ---------------------------------------------------------------
process.env.PI_ATRIUM_ROLE = "reviewer";
process.env.HC_TERMINAL_ID = "r-add-login";
fresh(() => true);
await report(WT, "done", "可以 merge");
await settle(() => calls.length >= 1);
check("a reviewer's report says reviewer and its terminal", calls[0]?.[2]?.startsWith(`[${R} · shop/add-login · 完成] `), show(calls));
// what the review concluded goes to the ledger (lib/review-policy.ts): REVIEW.md missing, then with two things to fix
const reviews = () => ledger().filter((e) => e.type === "review");
check("a reviewer's done without REVIEW.md: recorded as missing", reviews().length === 1 && reviews()[0].verdict === "missing" && reviews()[0].id === "add-login", show(reviews()));
mkdirSync(`${WT}/.pi-task`, { recursive: true });
writeFileSync(`${WT}/.pi-task/REVIEW.md`, "# Review：req/add-login\n結論：需要修改\n## 完成定義逐條對照\n- 1 ok\n## 必須修\n- app.rb:3，沒檢查 nil，會 500\n- app.rb:9，少了權限檢查\n## 建議補上的檢查\n- （無）\n## 建議（不擋 merge）\n- 命名\n## 給記憶的建議\n- x\n");
fresh(() => true);
await report(WT, "done", "需要修改");
await report(WT, "question", "base 是哪個？");
await settle(() => calls.length >= 2);
check(
	"a reviewer's done with REVIEW.md: the verdict, 2 to fix, 1 suggestion; a question records none",
	reviews().length === 2 && show([reviews()[1].verdict, reviews()[1].mustFix, reviews()[1].suggestions, reviews()[1].project]) === show(["fix", 2, 1, "shop"]),
	show(reviews()),
);
rmSync(`${WT}/.pi-task`, { recursive: true, force: true });
process.env.PI_ATRIUM_ROLE = "worker";
process.env.HC_TERMINAL_ID = "w-add-login";

// 3. refused: nothing sent, nothing kept ------------------------------------------------------------------
const refused = async (name, cwd, why, kind = "done", text = "報告") => {
	fresh(() => false);
	const said = await report(cwd, kind, text);
	await sleep(150);
	const left = takeOutbox();
	check(`refused, ${name}: nothing sent, nothing in the outbox`, calls.length === 0 && left.length === 0 && why.test(said) && said.includes("沒有送出"), show([said, calls, left]));
};
await refused("the main checkout", REPO, /主 checkout/);
await refused("a worktree not on the board", STRAY, /看板上沒有/);
git("-C", WRONG, "checkout", "-q", "-b", "req/elsewhere");
await refused("the board's worktree on another branch", WRONG, /不是需求的 req\/wrong/);
await refused("not a git repo", T, /不是 git repo/);
await refused("an unknown kind", WT, /kind/, "whatever");
await refused("a kind that is only on the prototype (toString)", WT, /kind/, "toString");
await refused("an empty report", WT, /空的/, "done", "   ");
for (const role of ["owner", "verifier", "dispatcher", "assistant", "admin"]) {
	process.env.PI_ATRIUM_ROLE = role;
	fresh(() => false);
	const said = await report(WT, "done", "報告");
	await sleep(100);
	check(`refused, role ${role}: nothing sent, nothing in the outbox`, calls.length === 0 && takeOutbox().length === 0 && said.includes("只有 worker 和 reviewer"), show([said, calls]));
}
process.env.PI_ATRIUM_ROLE = "worker";

// 4. the owner changed: the board still has the old, ended terminal ---------------------------------------
writeReq({ ...readReq("shop", "add-login"), owner: "w1:p1" });
const ended = new Set(["w1:p1"]);
fresh((t) => !ended.has(t) && t === "owner-shop");
said = await report(WT, "done", "完成：交接後的回報");
await settle(() => ledger().some((e) => e.type === "report" && e.to === "owner-shop" && String(e.text).includes("交接後的回報")));
await sleep(100);
check(
	"hand-over: the old owner's terminal is gone, the report reaches owner-shop (the owner now), nothing lost or kept",
	show(to()) === show(["w1:p1", "owner-shop"]) && calls[1][2].startsWith(`[${W} · shop/add-login · 完成] `) && takeOutbox().length === 0 && ledger().some((e) => e.type === "report" && e.to === "owner-shop" && e.ok === true),
	show([said, calls]),
);

// 5. the roles: worker and reviewer have it, the role texts send reports with it --------------------------
const active = (role, name) => {
	const res = spawnSync(process.execPath, ["--experimental-strip-types", "--no-warnings", "--input-type=module"], {
		input: `const on = {}; let active = [];
const all = ["read", "bash", "edit", "write", "memory_read", "run_gate", "owner_report", "verify_report", "board"];
(await import(${show(new URL("../extensions/roles.ts", import.meta.url).pathname)})).default({ on: (e, fn) => (on[e] = fn), registerTool() {}, registerCommand() {},
  getAllTools: () => all.map((name) => ({ name })), getActiveTools: () => all, setActiveTools: (t) => (active = t) });
await on.session_start({}, { cwd: ${show(WT)}, hasUI: false });
const blocked = await on.tool_call({ toolName: ${show(name)}, input: {} }, { cwd: ${show(WT)}, hasUI: false });
console.log(JSON.stringify({ active, blocked: !!blocked?.block }));`,
		env: { ...process.env, PI_ATRIUM_ROLE: role },
		encoding: "utf8",
	});
	try {
		return JSON.parse(res.stdout.trim().split("\n").at(-1));
	} catch {
		return { error: res.stderr };
	}
};
for (const role of ["worker", "reviewer"]) {
	const a = active(role, "owner_report");
	check(`${role}: owner_report is active and not blocked`, a.active?.includes("owner_report") && a.blocked === false, show(a));
}
for (const role of ["verifier", "owner"]) {
	const a = active(role, "owner_report");
	check(`${role}: owner_report is not active and is blocked`, a.active && !a.active.includes("owner_report") && a.blocked === true, show(a));
}
for (const role of ["worker", "reviewer"]) {
	const md = readFileSync(new URL(`../roles/${role}.md`, import.meta.url), "utf8");
	check(`roles/${role}.md: reports and questions go with owner_report, not hc send to reach`, md.includes("用 `owner_report`") && md.includes("kind=done") && md.includes("kind=question") && !/用 `hc send` (回報|問)/.test(md), md.slice(-600));
}

// the task message every worker / reviewer gets starts with its herdr template (install.sh copies herdr-templates/*.md)
for (const t of ["pi-worker", "pi-worker-fast", "pi-reviewer"]) {
	const md = readFileSync(new URL(`../herdr-templates/${t}.md`, import.meta.url), "utf8");
	check(`herdr-templates/${t}.md: reports with owner_report, no hc send`, md.includes("owner_report") && !md.includes("hc send"), md);
}

if (!process.env.PIKIT_TEST_TMP) rmSync(TMP, { recursive: true, force: true });
process.exit(failures ? 1 : 0);

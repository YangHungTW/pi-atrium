// A new owner takes over (extensions/lib/board-store.ts claimOwner): the board's owner becomes its terminal, and
// what is meant for the owner (verify_report: lib/herdr.ts reportToOwnerWith) reaches it: the board's address,
// else owner-<project>, else the outbox, which sends it to owner-<project> again before the dispatcher gets it,
// saying whose it was (lib/outbox.ts redeliverToOwners, outboxMessage). Only a fake hc: nothing reaches herdr.
import "./no-real-remote.mjs"; // first: git and pi sessions kept to the test folders and local remotes
import { execFile, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const TMP = process.env.PIKIT_TEST_TMP ?? mkdtempSync(join(tmpdir(), "pi-atrium-owner-handover-"));
const T = `${TMP}/owner-handover`;
rmSync(T, { recursive: true, force: true });
mkdirSync(T, { recursive: true });
for (const k of Object.keys(process.env)) if (k.startsWith("PI_ATRIUM_") || k === "HC_TERMINAL_ID") delete process.env[k];
Object.assign(process.env, { PI_ATRIUM_DATA: `${T}/data`, PI_ATRIUM_CONFIG: `${T}/atrium.json`, PI_ATRIUM_ROLE: "owner", PI_ATRIUM_WATCH_EVERY_MS: "0" });

const { claimOwner, readReq, writeReq } = await import("../extensions/lib/board-store.ts");
const { reportToOwnerWith } = await import("../extensions/lib/herdr.ts");
const { outboxMessage, queueReport, redeliverToOwners, takeOutbox } = await import("../extensions/lib/outbox.ts");
const { LEDGER_DIR } = await import("../extensions/lib/common.ts");

let failures = 0;
function check(name, cond, extra = "") {
	if (!cond) failures++;
	console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : `  ${extra}`}`);
}
const show = (x) => JSON.stringify(x);
const settle = async (until) => {
	for (let i = 0; i < 100 && !until(); i++) await new Promise((r) => setTimeout(r, 20));
};
const ledger = () =>
	readdirSync(LEDGER_DIR)
		.filter((f) => f.endsWith(".jsonl"))
		.flatMap((f) => readFileSync(join(LEDGER_DIR, f), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)));
const AT = "2026-12-15T10:00:00.000Z";
const req = (id, over = {}) => ({ id, project: "shop", projectPath: "/p/shop", title: `T ${id}`, status: "implementing", branch: `req/${id}`, created: AT, updated: AT, prs: {}, verified: {}, history: [], ...over });

// 1. claimOwner ----------------------------------------------------------------------------------
writeReq(req("claim", { owner: "t7" }));
let r = readReq("shop", "claim");
check("not in herdr (no HC_TERMINAL_ID): the owner stays", claimOwner(r) === false && readReq("shop", "claim").owner === "t7");
process.env.HC_TERMINAL_ID = "w2:p3";
check("another owner terminal: the board's owner is now it", claimOwner(r) === true && readReq("shop", "claim").owner === "w2:p3", show(readReq("shop", "claim")));
check("the hand-over is in the ledger", ledger().some((e) => e.type === "owner-handover" && e.id === "claim" && e.from === "t7" && e.to === "w2:p3"));
check("the same owner again: nothing to save", claimOwner(r) === false);
process.env.HC_TERMINAL_ID = "w9:p9";
process.env.PI_ATRIUM_ROLE = "worker";
check("not the owner role: the owner stays", claimOwner(readReq("shop", "claim")) === false && readReq("shop", "claim").owner === "w2:p3");
process.env.PI_ATRIUM_ROLE = "owner";
writeReq(req("a-task", { type: "task", owner: "a-x" }));
check("a task (its assistant is its owner): never taken", claimOwner(readReq("shop", "a-task")) === false && readReq("shop", "a-task").owner === "a-x");
delete process.env.HC_TERMINAL_ID;

// 2. the owner's tools take it over (board.ts), with a real git repo and a fake hc ---------------------
const REPO = `${T}/projects/shop`;
mkdirSync(REPO, { recursive: true });
spawnSync("git", ["init", "-q", REPO]);
const hcCalls = [];
const exec = (cmd, args, opts = {}) => {
	if (cmd === "hc") return hcCalls.push(args), Promise.resolve({ code: 1, stdout: "", stderr: "fake hc", killed: false });
	return new Promise((res) => execFile(cmd, args, { timeout: opts.timeout }, (e, stdout, stderr) => res({ code: e ? (typeof e.code === "number" ? e.code : 1) : 0, stdout, stderr, killed: false })));
};
const tools = {};
const on = {};
(await import("../extensions/board.ts")).default({ registerTool: (t) => (tools[t.name] = t), registerCommand() {}, on: (e, fn) => (on[e] = fn), exec, sendMessage() {} });
const ctx = { cwd: REPO, hasUI: false };
const call = (name, params) => tools[name].execute("id", params, undefined, undefined, ctx).then((x) => x.content[0].text);
process.env.HC_TERMINAL_ID = "t7";
let said = await call("req_update", { id: "add-login", status: "planning", title: "登入", note: "開始" });
check("req_update creates it with its terminal as owner", readReq("shop", "add-login")?.owner === "t7", said);
process.env.HC_TERMINAL_ID = "w3:p1";
said = await call("req_update", { id: "add-login", status: "planning", note: "接手" });
check("req_update from another owner terminal: the owner is it now (t7 → w3:p1)", readReq("shop", "add-login")?.owner === "w3:p1", said);
delete process.env.HC_TERMINAL_ID;
said = await call("req_update", { id: "add-login", status: "planning", note: "不在 herdr" });
check("req_update without HC_TERMINAL_ID: the owner stays", readReq("shop", "add-login")?.owner === "w3:p1", said);
process.env.HC_TERMINAL_ID = "w4:p2";
said = await call("req_define", { id: "add-login", goal: "g", guardrails: [], done: ["d"], checks: [], constraints: [] });
check("req_define takes it over too", readReq("shop", "add-login")?.owner === "w4:p2", said);
process.env.HC_TERMINAL_ID = "w5:p5";
await on.tool_result({ toolName: "verifier_start", input: { id: "add-login" }, isError: true }, ctx);
check("verifier_start that failed: the owner stays", readReq("shop", "add-login")?.owner === "w4:p2");
for (const tool of ["worker_start", "reviewer_start", "verifier_start"]) {
	process.env.HC_TERMINAL_ID = `x-${tool}`;
	await on.tool_result({ toolName: tool, input: { id: "add-login" }, isError: false }, ctx);
	check(`${tool} that went through takes it over`, readReq("shop", "add-login")?.owner === `x-${tool}`, show(readReq("shop", "add-login")?.owner));
}
// only the requirement of the project it was called in: the same id in cafe is cafe's
const CAFE = `${T}/projects/cafe`;
mkdirSync(CAFE, { recursive: true });
spawnSync("git", ["init", "-q", CAFE]);
writeReq(req("add-login", { project: "cafe", projectPath: CAFE, owner: "c1" }));
process.env.HC_TERMINAL_ID = "w-cafe";
await on.tool_result({ toolName: "worker_start", input: { id: "add-login" }, isError: false }, { cwd: CAFE, hasUI: false });
check("worker_start in cafe: cafe's requirement taken, shop's left alone", readReq("cafe", "add-login")?.owner === "w-cafe" && readReq("shop", "add-login")?.owner === "x-verifier_start", show([readReq("cafe", "add-login")?.owner, readReq("shop", "add-login")?.owner]));
// a refused or closed one is not taken
process.env.HC_TERMINAL_ID = "w6:p6";
said = await call("req_update", { id: "add-login", status: "blocked", reason: "waiting", note: "不對的原因" });
check("req_update refused (an unknown reason): the owner stays", said.includes("reason 不對") && readReq("shop", "add-login")?.owner === "x-verifier_start", said);
writeReq(req("gone", { status: "cancelled", owner: "t7" }));
said = await call("req_update", { id: "gone", status: "planning", note: "接手" });
said += await call("req_define", { id: "gone", goal: "g", guardrails: [], done: ["d"], checks: [], constraints: [] });
await on.tool_result({ toolName: "worker_start", input: { id: "gone" }, isError: false }, ctx);
check("a cancelled requirement: no tool takes it over", readReq("shop", "gone")?.owner === "t7" && !ledger().some((e) => e.type === "owner-handover" && e.id === "gone"), said);
delete process.env.HC_TERMINAL_ID;
takeOutbox();

// 3. a report for the owner ---------------------------------------------------------------------------
process.env.PI_ATRIUM_ROLE = "verifier";
const fakeHc = (ok) => {
	const calls = [];
	const run = (cmd, args) => (calls.push([cmd, ...args]), Promise.resolve({ code: ok(args[1]) ? 0 : 1 }));
	return { calls, run };
};
let h = fakeHc((to) => to === "owner-shop");
said = reportToOwnerWith(h.run, { project: "shop", id: "add-login", owner: "t7" }, "驗收通過");
await settle(() => h.calls.length === 2);
await settle(() => ledger().some((e) => e.type === "report" && e.to === "owner-shop" && e.text === "驗收通過"));
check("the board's address fails, owner-shop takes it: sent there", show(h.calls.map((c) => c[2])) === show(["t7", "owner-shop"]) && h.calls[1][3] === "驗收通過", show(h.calls));
check("… and nothing new in the outbox", takeOutbox().length === 0);
check("… the caller is told where it went", said.includes("t7") && said.includes("owner-shop"), said);
h = fakeHc(() => true);
reportToOwnerWith(h.run, { project: "shop", id: "add-login", owner: "t7" }, "第二輪");
await settle(() => h.calls.length === 1);
await new Promise((r) => setTimeout(r, 50));
check("the board's address takes it: sent once, only there", show(h.calls.map((c) => c[2])) === show(["t7"]) && takeOutbox().length === 0, show(h.calls));
h = fakeHc(() => true);
reportToOwnerWith(h.run, { project: "shop", id: "add-login" }, "沒有 owner");
await settle(() => h.calls.length === 1);
check("no owner on the board: owner-shop", show(h.calls.map((c) => c[2])) === show(["owner-shop"]), show(h.calls));
h = fakeHc(() => false);
reportToOwnerWith(h.run, { project: "shop", id: "add-login", owner: "t7" }, "都送不到");
await settle(() => ledger().some((e) => e.type === "report-queued" && e.text === "都送不到"));
const kept = takeOutbox();
check(
	"both fail: kept in the outbox with project, requirement and the original recipient",
	show(h.calls.map((c) => c[2])) === show(["t7", "owner-shop"]) && kept.length === 1 && kept[0].project === "shop" && kept[0].req === "add-login" && kept[0].to === "t7" && kept[0].why === "send-failed" && kept[0].text === "都送不到",
	show([h.calls, kept]),
);

// 4. the dispatcher's round: sent to owner-<project> again first ------------------------------------
process.env.PI_ATRIUM_ROLE = "dispatcher";
const old = { ts: "2026-12-15T09:00:00.000Z", to: "w1:p1", text: "舊格式的回報", why: "send-failed" };
const mine = { ts: "2026-12-15T09:01:00.000Z", to: "t7", text: "驗收沒過", why: "send-failed", project: "shop", req: "add-login" };
h = fakeHc(() => true);
let left = await redeliverToOwners([old, mine], h.run);
check("resent: owner-shop gets it, only the old-format report is left for the dispatcher", show(h.calls.map((c) => c[2])) === show(["owner-shop"]) && h.calls[0][3].includes("驗收沒過") && show(left) === show([old]), show([h.calls, left]));
check("resent: in the ledger", ledger().some((e) => e.type === "report-redelivered" && e.ok === true && e.project === "shop" && e.id === "add-login" && e.to === "owner-shop"));
let msg = outboxMessage(left);
check("the old format shows as before", msg.includes(`- ${old.ts}　舊格式的回報`) && !msg.includes("驗收沒過"), msg);
h = fakeHc(() => false);
left = await redeliverToOwners([old, mine, { ...mine, ts: "2026-12-15T09:02:00.000Z", text: "第二則" }], h.run);
check("resend fails: kept for the dispatcher, marked; one try a project a round, the rest skipped", left.length === 3 && left[1].redelivery === "failed" && left[2].redelivery === "skipped" && h.calls.length === 1, show([h.calls, left]));
check("skipped: in the ledger as skipped", ledger().some((e) => e.type === "report-redelivered" && e.skipped === true && e.text === "第二則"));
msg = outboxMessage(left);
check("skipped: the dispatcher reads that it was not tried", msg.includes("自動重送也失敗：同一個負責人這輪剛送不到，這則沒有再試（原收件人 t7）。請轉給 owner-shop（負責人不在就用 owner_dispatch 交給它）：第二則"), msg);
check(
	"the dispatcher reads whose it was, that the resend failed, and where to pass it on",
	msg.includes("原本要給 shop 的負責人（需求 add-login），自動重送也失敗") && msg.includes("原收件人 t7") && msg.includes("請轉給 owner-shop") && msg.includes("owner_dispatch") && msg.includes("驗收沒過") && msg.includes(`- ${old.ts}　舊格式的回報`),
	msg,
);
h = fakeHc(() => {
	throw new Error("hc gone");
});
left = await redeliverToOwners([mine], h.run);
check("hc does not run: still kept for the dispatcher, never lost", left.length === 1 && left[0].redelivery === "failed", show(left));
// two projects in one round: shop's owner is gone, cafe's takes it
const cafe = { ...mine, ts: "2026-12-15T09:03:00.000Z", text: "cafe 的", project: "cafe" };
h = fakeHc((to) => to === "owner-cafe");
left = await redeliverToOwners([mine, { ...mine, text: "shop 第二則" }, cafe], h.run);
check("two projects: shop fails (its second skipped), cafe still sent", show(h.calls.map((c) => c[2])) === show(["owner-shop", "owner-cafe"]) && show(left.map((e) => [e.project, e.redelivery])) === show([["shop", "failed"], ["shop", "skipped"]]), show([h.calls, left]));
check("nothing left behind in the outbox after a round", takeOutbox().length === 0);
// the dispatcher ends while resending (hc never answers): the next take still has them
const pending = redeliverToOwners([old, mine, cafe], () => new Promise(() => {}));
await new Promise((r) => setTimeout(r, 20));
const after = takeOutbox();
check("ended mid-resend: the next take has the owner reports, none lost", show(after.map((e) => e.text).sort()) === show(["cafe 的", "驗收沒過"]) && after.every((e) => e.project && e.req && !e.redelivery), show(after));
void pending;

// the round itself (board.ts watchRound), as the dispatcher runs it: given to it once, never kept again
const round = (hcOk) =>
	spawnSync(process.execPath, ["--experimental-strip-types", "--no-warnings", "--input-type=module"], {
		input: `const on = {}; const sent = []; const hc = [];
(await import(${show(new URL("../extensions/board.ts", import.meta.url).pathname)})).default({ on: (e, fn) => (on[e] = fn), registerTool() {}, registerCommand() {},
  exec: async (c, a) => (c === "hc" ? (hc.push(a), { code: ${hcOk ? 0 : 1}, stdout: "", stderr: "" }) : { code: 1, stdout: "", stderr: "" }), sendMessage: (m) => sent.push([m.customType, m.content]) });
await on.session_start({}, { cwd: ${show(T)}, hasUI: false });
await new Promise((r) => setTimeout(r, 600));
console.log(JSON.stringify({ sent: sent.filter((m) => m[0] === "atrium-outbox").map((m) => m[1]), hc: hc.filter((a) => a[0] === "send").map((a) => a[1]) }));`,
		env: { ...process.env, PI_ATRIUM_WATCH_EVERY_MS: "50" },
		encoding: "utf8",
	});
const queueBoth = () => {
	queueReport({ to: "w1:p1", text: "舊格式的回報", why: "send-failed" });
	queueReport({ to: "t7", text: "驗收沒過", why: "send-failed", project: "shop", req: "add-login" });
};
queueBoth();
let out = round(true);
let got = JSON.parse(out.stdout || "{}");
check("round, resend works: owner-shop gets it, the dispatcher sees only the old one", show(got.hc) === show(["owner-shop"]) && got.sent?.length === 1 && got.sent[0].includes("舊格式的回報") && !got.sent[0].includes("驗收沒過"), show([got, out.stderr]).slice(0, 600));
queueBoth();
out = round(false);
got = JSON.parse(out.stdout || "{}");
check(
	"round, resend fails: given to the dispatcher once over many rounds, saying whose it was",
	show(got.hc) === show(["owner-shop"]) && got.sent?.length === 2 && got.sent[0].includes("舊格式的回報") && got.sent[1].includes("原本要給 shop 的負責人（需求 add-login），自動重送也失敗"),
	show([got, out.stderr]).slice(0, 600),
);
check("… and nothing left in the outbox", takeOutbox().length === 0);

if (!process.env.PIKIT_TEST_TMP) rmSync(TMP, { recursive: true, force: true });
process.exit(failures ? 1 : 0);

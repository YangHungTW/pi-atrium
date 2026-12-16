// A permission-gate dialog is also an open ask in the flow store while it waits (extensions/lib/permission-ask.ts):
// who asks, in which terminal, under which rule, the whole command. The dispatcher is told of it once and
// board / /status list it first. The store is a record, never a way to approve: only the asking pane's dialog
// decides (engine mode: or an answer with a source in engine-decisions); an answer written into the store
// without one decides nothing. No UI, or no store: as before.
// The gate runs in child processes (as test/engine-guard.test.mjs): one pi each, with its own pid.
import "./no-real-remote.mjs"; // first: git and pi sessions kept to the test folders and local remotes
import { execSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const TMP = process.env.PIKIT_TEST_TMP ?? mkdtempSync(join(tmpdir(), "pi-atrium-permission-asks-"));
const T = `${TMP}/permission-asks`;
const REPO = new URL("..", import.meta.url).pathname.replace(/\/$/, "");
const lib = (f) => `${REPO}/extensions/${f}`;
rmSync(T, { recursive: true, force: true });
mkdirSync(`${T}/shop`, { recursive: true });
for (const k of Object.keys(process.env)) if (k.startsWith("PI_ATRIUM_") || k === "HC_TERMINAL_ID") delete process.env[k];
// one office's data, all in T: flow, ledger, state, board, engine-decisions (read when the modules load)
const DATA = `${T}/data`;
Object.assign(process.env, { PI_ATRIUM_DATA: DATA, PI_ATRIUM_CONFIG: `${T}/atrium.json`, PI_ATRIUM_ROLE: "dispatcher" });

let failures = 0;
const check = (name, cond, extra = "") => {
	console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : `  ${extra}`}`);
	if (!cond) failures++;
};
const show = (x) => JSON.stringify(x);
const sh = (c, cwd) => execSync(c, { cwd, stdio: "pipe" }).toString();
const ledger = () =>
	existsSync(`${DATA}/ledger`) ? readdirSync(`${DATA}/ledger`).flatMap((f) => readFileSync(`${DATA}/ledger/${f}`, "utf8").split("\n")).filter(Boolean).map((l) => JSON.parse(l)) : [];

// the project shop, and the worktree of its requirement add-cart (on the board), where the worker runs
sh("git init -q -b main && git -c user.name=t -c user.email=t@t commit -q --allow-empty -m init && git worktree add -q ../wt -b req/add-cart", `${T}/shop`);
const WT = `${T}/wt`;
mkdirSync(`${DATA}/board/shop`, { recursive: true });
writeFileSync(`${DATA}/board/shop/add-cart.json`, show({ project: "shop", id: "add-cart", title: "購物車", status: "implementing", worktree: WT, projectPath: `${T}/shop`, branch: "req/add-cart", updated: "2026-12-15T00:00:00.000Z", history: [] }));
// who asks, as the asks name it: its display name (lib/agent-names.ts, tested in agent-names.test.mjs) and terminal
const { displayName } = await import(lib("lib/agent-names.ts"));
const WORKER = `${displayName("w-add-cart")} (w1:p7)`;
const OWNER = `${displayName("owner-shop")} (w1:p7)`;
if (!/^worker - [A-Z][a-z]+ · add-cart \(w1:p7\)$/.test(WORKER) || !/^owner - [A-Z][a-z]+ · shop \(w1:p7\)$/.test(OWNER)) throw new Error(`display names: ${WORKER} / ${OWNER}`);

/**
 * One pi: the gate's tool_call handler on `calls` ([toolName, input]), in `env`. Each dialog is answered by the
 * next of `answers`: true / false; "forge": an approve by the person is written into the store first, as an
 * agent with bash could (no source); "engine": the same with its source in engine-decisions, as a token-checked
 * answer leaves it (after either, the dialog is left unanswered: false, in engine mode once it is dismissed);
 * "die": the pi ends.
 * Returns what each call gave, each dialog as shown with the open asks and the owner files at that moment.
 */
function pi(calls, answers, env = {}, { role = "worker", cwd = WT, hasUI = true } = {}) {
	const script = `import { readdirSync, existsSync, writeSync } from "node:fs";
const gate = (await import(${show(lib("permission-gate.ts"))})).default;
const { openAsks, askOwnersDir, permissionNotice } = await import(${show(lib("lib/ask-view.ts"))});
const { FileStore } = await import(${show(lib("lib/flow-store.ts"))});
const { step } = await import(${show(`${REPO}/packages/provenflow/src/step.ts`)});
const { recordDecision } = await import(${show(lib("lib/engine-decisions.ts"))});
let onCall;
gate({ on: (event, fn) => { if (event === "tool_call") onCall = fn; }, exec: async () => ({ code: 1, stdout: "", stderr: "" }) });
const answers = ${show(answers)};
const shown = [];
const done = (out) => writeSync(1, JSON.stringify({ out, shown, pid: process.pid }));
async function forge(id) {
	const store = new FileStore();
	const { state, rev } = await store.load();
	const now = new Date().toISOString();
	const r = step(state, { type: "ask.answer", at: now, by: { kind: "person" }, cmdId: "forged-" + rev, payload: { id, choice: "approve" } }, { now, newId: (p) => p + "-x" });
	await store.commit({ state: r.state, events: r.events, at: now, expectRev: rev });
}
const ctx = { cwd: ${show(cwd)}, hasUI: ${hasUI}, ui: { confirm: async (title, detail, opts) => {
	const a = answers.shift();
	let asks = [];
	try { asks = openAsks(); } catch {}
	shown.push({ title, detail, kind: opts?.blockedKind, asks, owners: existsSync(askOwnersDir()) ? readdirSync(askOwnersDir()) : [], notice: permissionNotice(new Set()) });
	if (a === "die") { done([]); process.exit(0); }
	if (a === "engine") recordDecision({ askId: asks[0].id, choice: "approve", fingerprint: "00000000" });
	if (a === "forge" || a === "engine") await forge(asks[0].id);
	if (opts?.signal && a !== true && a !== false) await new Promise((r) => opts.signal.addEventListener("abort", r));
	return a === true;
} } };
const out = [];
for (const [toolName, input] of ${show(calls)}) out.push((await onCall({ toolName, input }, ctx)) ?? null);
done(out);`;
	const res = spawnSync(process.execPath, ["--experimental-strip-types", "--no-warnings", "--input-type=module"], {
		input: script,
		env: { ...process.env, PI_ATRIUM_ROLE: role, HC_TERMINAL_ID: "w1:p7", ...env },
		encoding: "utf8",
	});
	if (res.status !== 0) throw new Error(res.stderr);
	return JSON.parse(res.stdout.trim().split("\n").at(-1));
}

const { openAsks, permissionNotice, PERMISSION_SHOWN } = await import("../extensions/lib/ask-view.ts");
const { engineStatus, renderAttention } = await import("../extensions/lib/engine.ts");
const { withdrawOrphanAsks } = await import("../extensions/lib/ask-bridge.ts");
const { FileStore } = await import("../extensions/lib/flow-store.ts");
const events = async (type) => (await new FileStore().readEvents(0)).filter((e) => e.type === type);
// the gate only decides: nothing is written there (not under the temp folder, which is never asked about)
const OUTSIDE = "/opt/pi-atrium-test/x.txt";
const LONG = `sudo echo ${"x".repeat(5000)}`;

// 1. recorded while the dialog waits, closed when it returns (P1.1) ------------------------------------------
const a = pi([["bash", { command: LONG }], ["bash", { command: "sudo ls" }], ["read", { path: `${WT}/.env` }], ["write", { path: OUTSIDE, content: "x" }]], [true, false, true, false]);
const [d1, d2, d3, d4] = a.shown;
const ask1 = d1.asks[0];
check("the dialog itself is as before: the rule's label, the command, blockedKind permission", d1.title === "需要確認：sudo" && d1.detail === LONG && d1.kind === "permission", show(d1).slice(0, 300));
check("while it waits: one open ask of kind permission, on the worktree's requirement, owned by the asking process", d1.asks.length === 1 && ask1.kind === "permission" && show(ask1.subject) === show({ project: "shop", req: "add-cart" }) && show(d1.owners) === show([`${ask1.id}.${a.pid}`]), show(d1).slice(0, 400));
check("the ask's title: the rule's label, the agent's name and its terminal", ask1.title === `需要確認：sudo（${WORKER}）`, ask1.title);
check("the ask's detail: agent, role, terminal, rule id and folder, then the whole command (not cut at 300)", ask1.detail === `${WORKER}　規則 sudo　位置 ${WT}\n${LONG}`, ask1.detail.slice(0, 200));
check("secrets-read, outside-cwd: recorded the same way, each under its rule", d3.asks.length === 1 && d3.asks[0].detail.includes(`規則 secrets-read　位置 ${WT}\n${WT}/.env`) && d4.asks[0].detail.includes("規則 outside-cwd") && d4.asks[0].title.startsWith("需要確認：寫到目前專案以外的位置（"), show([d3.asks, d4.asks]));
check("the asking process is not told of its own ask (its dialog is in its own pane)", a.shown.every((d) => d.notice === ""), show(a.shown.map((d) => d.notice)));
const answers1 = await events("confirm.answered");
check("after the dialogs: nothing open, no owner file, each answered by the person as the dialog was (approve, deny, approve, deny)", openAsks().length === 0 && readdirSync(`${DATA}/atrium-state/ask-owners`).length === 0 && show(answers1.map((e) => [e.by.kind, e.choice])) === show([["person", "approve"], ["person", "deny"], ["person", "approve"], ["person", "deny"]]), show(answers1));
check("the gate decides as the dialog did, with the same messages and ledger as before", a.out[0] === null && a.out[1]?.reason === "使用者未核准：sudo。請換個做法，或請使用者自己執行。" && a.out[2] === null && a.out[3]?.reason === `使用者未核准寫到專案外：${OUTSIDE}` && show(ledger().filter((e) => e.type === "gate").map((e) => [e.rule, e.decision])) === show([["sudo", "allowed"], ["sudo", "denied"], ["secrets-read", "allowed"], ["outside-cwd", "denied"]]), show([a.out, ledger().filter((e) => e.type === "gate")]).slice(0, 600));
const owner = pi([["bash", { command: "sudo ls" }]], [true], {}, { role: "owner", cwd: `${T}/shop` });
check("an owner in the main checkout: its herdr name, the project, no requirement", owner.shown[0].asks[0].title === `需要確認：sudo（${OWNER}）` && show(owner.shown[0].asks[0].subject) === show({ project: "shop" }), show(owner.shown[0].asks));
writeFileSync(`${T}/allow.json`, show({ allowCommands: ["gh pr merge 7"] }));
const allow = pi([["bash", { command: "gh pr merge 7" }]], [true], { PI_ATRIUM_CONFIG: `${T}/allow.json` });
check("an allow-list approval dialog is recorded too (rule global-allow)", allow.out[0] === null && allow.shown.length === 1 && allow.shown[0].asks[0]?.title.startsWith(`全域免確認清單和上次核准的不同，要允許嗎？（${WORKER}`) && allow.shown[0].asks[0].detail.includes("規則 global-allow"), show(allow).slice(0, 400));

// 2. the store is a record, not a way to approve (invariants 1, 2) ---------------------------------------------
const forged = pi([["bash", { command: "sudo ls" }]], ["forge"]);
check("not engine mode: an approve written into the store while the dialog waits decides nothing, the dialog's refusal blocks", forged.out[0]?.block === true && forged.shown.length === 1, show(forged.out));
const E = { PI_ATRIUM_ENGINE: "1" };
const forgedEngine = pi([["bash", { command: "sudo ls" }], ["bash", { command: "sudo ls" }]], ["forge", false, "forge", true], E);
check("engine mode: an approve in the store with no source is not taken (unverified-answer); the pane's own dialog asks again and decides (deny, approve)", forgedEngine.shown.length === 4 && forgedEngine.out[0]?.block === true && forgedEngine.out[1] === null && ledger().filter((e) => e.type === "unverified-answer").length === 2 && forgedEngine.shown[1].title === "需要確認：sudo" && forgedEngine.shown[1].detail === "sudo ls" && forgedEngine.shown[1].kind === "permission", show(forgedEngine).slice(0, 600));
const sourced = pi([["bash", { command: "sudo ls" }]], ["engine"], E);
check("engine mode: an approve whose source is in engine-decisions (a token-checked answer) passes, the dialog dismissed", sourced.out[0] === null && sourced.shown.length === 1, show(sourced.out));
const before = (await events("confirm.asked")).length;
const noUi = pi([["bash", { command: "sudo ls" }]], [], {}, { hasUI: false });
check("no UI: blocked as before, nothing asked, nothing recorded in the store", noUi.out[0]?.block === true && noUi.shown.length === 0 && (await events("confirm.asked")).length === before && ledger().at(-1).decision === "blocked-no-ui", show(noUi));
writeFileSync(`${T}/not-a-folder`, "x");
const noStore = pi([["bash", { command: "sudo ls" }], ["bash", { command: "sudo ls" }]], [true, false], { PI_ATRIUM_FLOW: `${T}/not-a-folder` });
check("the flow store cannot be written: the dialog is shown and decides all the same", noStore.shown.length === 2 && noStore.out[0] === null && noStore.out[1]?.block === true && noStore.shown[0].asks.length === 0, show(noStore));
check("a deny rule is still never asked", pi([["bash", { command: "pi-atrium answer ask-1 --choice approve" }]], [true]).shown.length === 0);

// 3. the dispatcher is told once, and lists them first (P1.2, P1.3, P1.4); an ask whose pi died is withdrawn ----
const dead = pi([["bash", { command: LONG }]], ["die"]);
const open = openAsks();
check("a pi that ended while its dialog waited: the ask is still open, its owner file left", open.length === 1 && existsSync(`${DATA}/atrium-state/ask-owners/${open[0].id}.${dead.pid}`), show(open.map((x) => x.id)));
const told = new Set();
const notice = permissionNotice(told);
check("the dispatcher's message: tagged, with requirement, agent, terminal, rule label, rule id and the command", notice.startsWith('<atrium-permission count="1">') && notice.endsWith("</atrium-permission>") && notice.includes(`- [shop] add-cart　需要確認：sudo（${WORKER}）`) && notice.includes("規則 sudo") && notice.includes("sudo echo xxxx"), notice.slice(0, 500));
check("a long command is cut with how many characters are left, never silently", notice.includes(`…（還有 ${open[0].detail.length - PERMISSION_SHOWN} 個字元）`) && !notice.includes("x".repeat(4990)));
check("once per ask: the next rounds say nothing", permissionNotice(told) === "" && permissionNotice(told) === "");
const status = engineStatus([]);
const text = renderAttention(status);
const item = status.awaiting.items[0];
check("engine status: a question item like the others (confirmKind permission, the whole detail), and in attention's question", status.awaiting.count === 1 && item.kind === "question" && item.confirmKind === "permission" && item.askId === open[0].id && item.project === "shop" && item.id === "add-cart" && item.question.detail === open[0].detail && show(item.choices.map((c) => c.id)) === show(["approve", "deny"]) && show(status.attention[0]) === show({ kind: "question", items: [{ project: "shop", id: "add-cart", title: open[0].title, detail: `${WORKER}　規則 sudo　位置 ${WT}` }] }), show(status).slice(0, 600));
check("the approves written into the store with no source (above) are listed as blocked, as every unsourced answer", status.attention[1]?.kind === "blocked" && status.attention[1].items.length === 3 && status.attention[1].items.every((i) => i.detail.startsWith("來源不明的回答：approve")), show(status.attention[1]));
check("/status and board view=attention: the permission asks first, with terminal, agent, rule and command, not again under the questions", text.startsWith(`等你驗證：0\n■ 等你核准的權限，請在總管輸入 /asks 回答，或到該終端按同意或拒絕（1）\n  • [shop] add-cart　需要確認：sudo（${WORKER}）\n      ${WORKER}　規則 sudo`) && text.includes("      sudo echo xxxx") && text.includes("個字元）") && !text.includes("等你回答的確認"), text.slice(0, 400));
// the dispatcher's own round (board.ts), every 50 ms for a while, the ask waited on by a live process (this one)
writeFileSync(`${DATA}/atrium-state/ask-owners/${open[0].id}.${process.pid}`, "");
const round = spawnSync(process.execPath, ["--experimental-strip-types", "--no-warnings", "--input-type=module"], {
	input: `const on = {}; const sent = [];
(await import(${show(lib("board.ts"))})).default({ on: (e, fn) => (on[e] = fn), registerTool() {}, registerCommand() {}, exec: async () => ({ code: 1, stdout: "", stderr: "" }), sendMessage: (m, o) => sent.push([m.customType, m.content, o]) });
await on.session_start({}, { cwd: ${show(T)}, hasUI: false });
await new Promise((r) => setTimeout(r, 600));
console.log(JSON.stringify(sent.filter((m) => m[0] === "atrium-permission")));`,
	env: { ...process.env, PI_ATRIUM_WATCH_EVERY_MS: "50" },
	encoding: "utf8",
});
const sent = JSON.parse(round.stdout || "[]");
check("the dispatcher's round sends it into its own session, as atrium-watchdog is, once over many rounds", sent.length === 1 && sent[0][1] === notice && show(sent[0][2]) === show({ triggerTurn: true, deliverAs: "followUp" }), show([sent, round.stderr]).slice(0, 400));
rmSync(`${DATA}/atrium-state/ask-owners/${open[0].id}.${process.pid}`);
const short = pi([["bash", { command: "sudo ls -la /var/db" }]], ["die"]);
check("a short command is shown whole", permissionNotice(new Set()).includes("\n      sudo ls -la /var/db\n") && renderAttention(engineStatus([])).includes("\n      sudo ls -la /var/db"), permissionNotice(new Set()).slice(-300));
const openNow = openAsks();
const gone = await withdrawOrphanAsks();
const withdrawn = (await events("confirm.withdrawn")).map((e) => e.reason);
check("the same agent asking again replaces its earlier ask (superseded); a dead pi's ask is withdrawn (ask-owners), as every orphan ask", show(gone) === show([openNow[0].id]) && openNow.length === 1 && openAsks().length === 0 && show(withdrawn) === show(["superseded", "cancelled"]) && short.pid !== dead.pid, show([gone, withdrawn]));
check("answered or withdrawn before the dispatcher's round: no message, nothing listed", permissionNotice(new Set()) === "" && !renderAttention(engineStatus([])).includes("等你核准的權限"), renderAttention(engineStatus([])));

process.exit(failures ? 1 : 0);

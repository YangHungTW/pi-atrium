// Away mode (extensions/lib/away.ts, extensions/away.ts): the person is not there, so nothing waits for them.
// A permission dialog is not shown: the action is refused, the agent is told it is not a denial, and the ask is
// kept. A confirm of the flow stays open as with no UI. A report for the person is kept in the outbox and the
// dispatcher's round leaves it there. Nothing is ever approved in the person's place. Back (/away off): one list
// for the dispatcher, and each agent that was refused is told to try again. The dispatcher, a solo pi and
// engine mode are never away. The gate runs in child processes (as test/permission-asks.test.mjs).
import "./no-real-remote.mjs"; // first: git and pi sessions kept to the test folders and local remotes
import { execSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const TMP = process.env.PIKIT_TEST_TMP ?? mkdtempSync(join(tmpdir(), "pi-atrium-away-"));
const T = `${TMP}/away`;
const REPO = new URL("..", import.meta.url).pathname.replace(/\/$/, "");
const lib = (f) => `${REPO}/extensions/${f}`;
rmSync(T, { recursive: true, force: true });
mkdirSync(`${T}/shop`, { recursive: true });
for (const k of Object.keys(process.env)) if (k.startsWith("PI_ATRIUM_") || k === "HC_TERMINAL_ID") delete process.env[k];
const DATA = `${T}/data`;
Object.assign(process.env, { PI_ATRIUM_DATA: DATA, PI_ATRIUM_CONFIG: `${T}/atrium.json`, PI_ATRIUM_ROLE: "dispatcher", HC_TERMINAL_ID: "t1" });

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
sh("git init -q -b main && git -c user.name=t -c user.email=t@t commit -q --allow-empty -m init && git worktree add -q ../wt -b feat/add-cart", `${T}/shop`);
const WT = `${T}/wt`;
mkdirSync(`${DATA}/board/shop`, { recursive: true });
writeFileSync(`${DATA}/board/shop/add-cart.json`, show({ project: "shop", id: "add-cart", title: "購物車", status: "implementing", worktree: WT, projectPath: `${T}/shop`, branch: "feat/add-cart", updated: "2026-12-15T00:00:00.000Z", history: [], prs: {} }));

/** One pi: the gate's tool_call handler on `calls` ([toolName, input]); each dialog shown is answered by the next of `answers`. */
function pi(calls, answers, env = {}, { role = "worker", cwd = WT } = {}) {
	const script = `import { writeSync } from "node:fs";
const gate = (await import(${show(lib("permission-gate.ts"))})).default;
const { openAsks } = await import(${show(lib("lib/ask-view.ts"))});
let onCall;
gate({ on: (event, fn) => { if (event === "tool_call") onCall = fn; }, exec: async () => ({ code: 1, stdout: "", stderr: "" }) });
const answers = ${show(answers)};
const shown = [];
const ctx = { cwd: ${show(cwd)}, hasUI: true, ui: { confirm: async (title) => { shown.push(title); return answers.shift() === true; } } };
const out = [];
for (const [toolName, input] of ${show(calls)}) out.push((await onCall({ toolName, input }, ctx)) ?? null);
let asks = [];
try { asks = openAsks(); } catch {}
writeSync(1, JSON.stringify({ out, shown, asks }));`;
	const res = spawnSync(process.execPath, ["--experimental-strip-types", "--no-warnings", "--input-type=module"], {
		input: script,
		env: { ...process.env, PI_ATRIUM_ROLE: role, HC_TERMINAL_ID: "w1:p7", ...env },
		encoding: "utf8",
	});
	if (res.status !== 0) throw new Error(res.stderr);
	return JSON.parse(res.stdout.trim().split("\n").at(-1));
}

const away = await import("../extensions/lib/away.ts");
const { awayState, awayNow, startAway, endAway, readDeferred, awayHint, noAskWhy, awayReport, deferAsk } = away;
const OUTSIDE = "/opt/pi-atrium-test/x.txt";

// 1. off: everything as before -------------------------------------------------------------------------------
check("not away to begin with: no state, no hint, the no-UI words", awayState() === undefined && !awayNow("worker") && awayHint("worker") === "" && noAskWhy("owner") === "沒有互動介面");
const before = pi([["bash", { command: "sudo ls" }]], [false]);
check("off: the dialog is shown and decides, the message has no away hint", before.shown.length === 1 && before.out[0]?.reason === "使用者未核准：sudo。請換個做法，或請使用者自己執行。", show(before));
check("endAway when it is not on: undefined, nothing happens", endAway() === undefined);

// 2. on: who is away, and who never is -----------------------------------------------------------------------
const started = startAway();
check("startAway: the state is on file with when it began, and in the ledger", awayState()?.since === started.since && ledger().some((e) => e.type === "away" && e.on === true), show(awayState()));
check("startAway again: the first beginning stays", startAway().since === started.since);
check("the agents are away: worker, owner, reviewer, verifier, researcher, assistant, admin", ["worker", "owner", "reviewer", "verifier", "researcher", "assistant", "admin"].every((r) => awayNow(r)));
check("never away: the dispatcher (the person's own pane) and a solo pi", !awayNow("dispatcher") && !awayNow("solo"));
process.env.PI_ATRIUM_ENGINE = "1";
check("never away in engine mode (its front end answers)", !awayNow("worker"));
delete process.env.PI_ATRIUM_ENGINE;

// 3. on: a permission ask is refused, not shown, kept; nothing is approved ----------------------------------------
const a = pi([["bash", { command: "sudo ls" }], ["bash", { command: "sudo ls" }], ["write", { path: OUTSIDE, content: "x" }], ["read", { path: `${WT}/.env` }], ["bash", { command: "ls" }]], [true, true, true, true]);
check("away: no dialog is shown, though each would have been approved", a.shown.length === 0, show(a.shown));
check("away: every action that needs the person is blocked (bash rule, write outside, secrets), none let through", a.out.slice(0, 4).every((o) => o?.block === true), show(a.out));
check("away: what needs no approval runs as always", a.out[4] === null, show(a.out[4]));
check(
	"away: the agent is told it is not a denial, what to do instead (a worker: owner_report), and not to go around it",
	a.out[0].reason.startsWith("使用者未核准：sudo。") && a.out[0].reason.includes("離開模式") && a.out[0].reason.includes("這不是拒絕") && a.out[0].reason.includes("owner_report（kind=stuck）") && a.out[0].reason.includes("不要換個寫法繞過"),
	a.out[0].reason,
);
check("away: no ask is opened in the flow store (/asks would press keys in a dialog that is not there)", a.asks.length === 0, show(a.asks));
const kept = readDeferred();
check(
	"away: each refused ask is kept with who asked, its terminal, the rule, the requirement and the whole command",
	kept.length === 4 && kept[0].who.startsWith("worker - ") && kept[0].terminal === "w1:p7" && kept[0].rule === "sudo" && kept[0].project === "shop" && kept[0].req === "add-cart" && kept[0].detail === "sudo ls" && kept[2].rule === "outside-cwd" && kept[3].rule === "secrets-read",
	show(kept),
);
check("away: the ledger says the gate did not allow them, and has each kept ask (away-deferred)", ledger().filter((e) => e.type === "away-deferred").length === 4 && !ledger().some((e) => e.type === "gate" && e.decision === "allowed" && e.rule === "sudo"), show(ledger().slice(-6)));
const owner = pi([["bash", { command: "sudo ls" }]], [true], {}, { role: "owner", cwd: `${T}/shop` });
check("away: an owner is told to mark the requirement blocked (req_update)", owner.out[0]?.block === true && owner.out[0].reason.includes("req_update（status=blocked，reason=permission）"), show(owner.out));
const assistant = pi([["write", { path: OUTSIDE, content: "x" }]], [true], {}, { role: "assistant", cwd: T });
check("away: an assistant is told task_update", assistant.out[0]?.block === true && assistant.out[0].reason.includes("task_update（status=blocked，reason=permission）"), show(assistant.out));
const solo = pi([["bash", { command: "sudo ls" }]], [true], {}, { role: "solo" });
check("away: the person's own pi (solo) is asked as always and decides", solo.shown.length === 1 && solo.out[0] === null, show(solo));
const hard = pi([["bash", { command: "pi-atrium answer ask-1 --choice approve" }]], [true]);
check("away: a deny rule is blocked as always, with its own message", hard.out[0]?.block === true && !hard.out[0].reason.includes("離開模式"), show(hard.out));

// 4. on: a confirm of the flow stays open, as with no UI; a policy's answer still passes -------------------------
const { confirmVia } = await import("../extensions/lib/ask-bridge.ts");
const { openAsks } = await import("../extensions/lib/ask-view.ts");
let dialogs = 0;
const ctx = { hasUI: true, ui: { confirm: async () => (dialogs++, true) } };
process.env.PI_ATRIUM_ROLE = "owner";
const prod = await confirmVia(ctx, "開 prod PR：shop", "feat/add-cart → main", { kind: "open_pr", subject: { project: "shop", req: "add-cart" }, dialog: { blockedKind: "permission" } });
check("away: an owner's confirm is not shown and not approved; the ask stays open for the person", !prod.ok && !prod.shown && dialogs === 0 && openAsks().some((x) => x.id === prod.askId), show(prod));
check("away: the tool says why nobody was asked", noAskWhy("owner").includes("離開模式") && noAskWhy("owner").includes("留著"));
check("away: that confirm is kept for the list too, with its requirement", readDeferred().some((d) => d.kind === "open_pr" && d.req === "add-cart" && d.title === "開 prod PR：shop"), show(readDeferred().at(-1)));
const { POLICY, SITE_POLICIES } = await import("../extensions/lib/confirm-policy.ts");
const staging = await confirmVia(ctx, "開 staging PR：shop", "feat/add-cart → staging", { kind: "open_pr", subject: { project: "shop", req: "add-cart" }, dialog: { blockedKind: "permission" }, autoPolicies: SITE_POLICIES.open_pr, auto: POLICY.autoStagingPr });
check("away: what a policy answers (a staging PR with an approved plan) goes on, nobody asked", staging.ok && staging.policy === POLICY.autoStagingPr && dialogs === 0, show(staging));
process.env.PI_ATRIUM_ROLE = "dispatcher";
const mine = await confirmVia(ctx, "殺掉需求？", "shop/add-cart", { kind: "kill", subject: { project: "shop", req: "old" }, dialog: { blockedKind: "permission" } });
check("away: a confirm in the dispatcher's own pane is shown and decides (whoever types there is there)", mine.ok && mine.shown && dialogs === 1, show(mine));

// 5. on: a report for the person is kept, not sent; progress stays quiet; an owner's report goes on ----------------
const { reportToDispatcherWith, AWAY_NOTE, DISPATCHER_FILE } = await import("../extensions/lib/herdr.ts");
const { takeOutbox, keepOutbox, outboxMessage, queueReport } = await import("../extensions/lib/outbox.ts");
mkdirSync(`${DATA}/atrium-state`, { recursive: true });
writeFileSync(DISPATCHER_FILE, show({ address: "t1" }));
const sent = [];
const exec = async (cmd, args) => (sent.push([cmd, ...args].join(" ")), { code: 0 });
process.env.PI_ATRIUM_ROLE = "owner";
process.env.HC_TERMINAL_ID = "t2";
const r1 = reportToDispatcherWith(exec, "[shop] add-cart「購物車」：staging PR 已開 https://x/1");
const r2 = reportToDispatcherWith(exec, "[shop] add-cart「購物車」：實作中", undefined, { quiet: true });
await new Promise((r) => setTimeout(r, 50));
check("away: a report for the person is not sent: kept, and the agent is told to go on", r1 === AWAY_NOTE && sent.length === 0, show([r1, sent]));
check("away: progress is quiet as always", r2.includes("只是進度") && sent.length === 0, r2);
process.env.PI_ATRIUM_ROLE = "dispatcher";
process.env.HC_TERMINAL_ID = "t1";
queueReport({ text: "給負責人的", why: "send-failed", project: "shop", req: "add-cart" });
// the dispatcher's round while away (board.ts): it takes the outbox, puts back what is for the person, owners' go on
const round = takeOutbox();
const held = round.filter((e) => !(e.project && e.req));
keepOutbox(held);
check("away: the kept report says why (away), and the round keeps it for later while an owner's report is still taken", held.length === 1 && held[0].why === "away" && held[0].from === "t2" && round.length === 2, show(round));
const again = takeOutbox();
check("keepOutbox: the report comes back as it was (its time and sender), once", again.length === 1 && again[0].ts === held[0].ts && again[0].text === held[0].text && again[0].from === "t2", show(again));
keepOutbox(again);

// 6. back: one list, everything kept is given once, the state is gone ---------------------------------------------
deferAsk({ who: "worker - Mina · add-cart (w1:p7)", terminal: "w1:p7", kind: "permission", rule: "sudo", project: "shop", req: "add-cart", title: "需要確認：sudo", detail: "sudo ls" });
const ended = endAway();
const reports = outboxMessage(takeOutbox());
const list = awayReport(ended.state, ended.deferred, reports);
check("endAway: the state that ended and every kept ask; both files gone, the agents are asked as before", ended.state.since === started.since && ended.deferred.length === readDeferred().length + ended.deferred.length && awayState() === undefined && readDeferred().length === 0 && !awayNow("worker"), show(ended.state));
check("the list: since when, and that nothing was approved in the person's place", list.startsWith(`<atrium-away since="${started.since}"`) && list.includes("沒有任何一個被代為核准") && list.endsWith("</atrium-away>"), list.slice(0, 300));
check("the list: each kept ask with its requirement, who, the rule and the command; the same ask said once with how often", list.includes("[shop/add-cart] worker - ") && list.includes("（規則 sudo），試了") && list.includes("sudo ls") && list.includes("開 prod PR：shop"), list);
check("the list: the kept reports, with who sent them", list.includes("staging PR 已開 https://x/1") && list.includes("離開期間要給使用者的回報"), list);
check("the list of a quiet absence says so", awayReport({ since: "2026-12-18T00:00:00.000Z" }, [], "").includes("沒有被擋下的確認") && awayReport({ since: "x" }, [], "").includes("沒有要給使用者的回報"));
const many = Array.from({ length: 30 }, (_, i) => ({ ts: "t", who: "w", kind: "permission", rule: "sudo", title: "需要確認：sudo", detail: `sudo cmd-${i}` }));
const cut = awayReport({ since: "x" }, many, "");
check("the list shows the newest 20 and counts the rest", cut.includes("還有 10 筆更早的沒列出") && cut.includes("sudo cmd-29") && !cut.includes("sudo cmd-9\n"), cut.slice(0, 200));
const after = pi([["bash", { command: "sudo ls" }]], [true]);
check("back: the same action is asked again and the person's answer decides", after.shown.length === 1 && after.out[0] === null && readDeferred().length === 0, show(after));
process.env.PI_ATRIUM_ROLE = "owner";
process.env.HC_TERMINAL_ID = "t2";
const r3 = reportToDispatcherWith(exec, "[shop] add-cart「購物車」：完成");
await new Promise((r) => setTimeout(r, 50));
check("back: a report for the person is sent to the dispatcher again", r3 === "已回報給 t1" && sent.some((s) => s.startsWith("hc send t1 [shop] add-cart")), show([r3, sent]));

// 7. /away: the command, in the dispatcher's session only ----------------------------------------------------------
process.env.PI_ATRIUM_ROLE = "dispatcher";
process.env.HC_TERMINAL_ID = "t1";
function session(role) {
	process.env.PI_ATRIUM_ROLE = role;
	const commands = {};
	const messages = [];
	const hc = [];
	const notes = [];
	const statuses = [];
	const on = {};
	const piApi = {
		on: (e, fn) => (on[e] = fn),
		registerCommand: (name, c) => (commands[name] = c),
		sendMessage: (m, o) => messages.push({ ...m, ...o }),
		exec: async (cmd, args) => (hc.push([cmd, ...args].join(" ")), { code: 0 }),
	};
	const ui = { notify: (m, level) => notes.push([m, level]), setStatus: (k, v) => statuses.push([k, v]) };
	return { piApi, commands, messages, hc, notes, statuses, on, ctx: { hasUI: true, ui } };
}
// a fresh copy of the module for each role (it reads the role when it loads the extension, not at import)
const awayExt = (await import("../extensions/away.ts")).default;
const w = session("worker");
awayExt(w.piApi);
check("/away is not there for an agent: no command, no tool", Object.keys(w.commands).length === 0);
const d = session("dispatcher");
awayExt(d.piApi);
await d.commands.away.handler("", d.ctx);
check("/away: says it is not on", d.notes.at(-1)[0].includes("沒有開著"), show(d.notes));
await d.commands.away.handler("on", d.ctx);
check("/away on: away from now, said to the person with what it does and does not do, and in the status bar", awayState() !== undefined && d.notes.at(-1)[0].includes("不會代你核准任何事") && d.statuses.at(-1)[0] === "pi-atrium-away" && d.statuses.at(-1)[1].startsWith("離開模式 · "), show([d.notes.at(-1), d.statuses.at(-1)]));
pi([["bash", { command: "sudo ls" }]], [true]);
pi([["bash", { command: "sudo ls" }]], [true], { HC_TERMINAL_ID: "w2:p1" });
process.env.PI_ATRIUM_ROLE = "owner";
process.env.HC_TERMINAL_ID = "t2";
reportToDispatcherWith(exec, "[shop] add-cart「購物車」：卡住，要你決定");
process.env.PI_ATRIUM_ROLE = "dispatcher";
process.env.HC_TERMINAL_ID = "t1";
queueReport({ text: "給負責人的", why: "send-failed", project: "shop", req: "add-cart" });
await d.commands.away.handler("", d.ctx);
check("/away while on: since when and how many asks are kept", d.notes.at(-1)[0].includes("離開模式開著") && d.notes.at(-1)[0].includes("2 筆"), d.notes.at(-1)[0]);
const d2 = session("dispatcher");
awayExt(d2.piApi);
await d2.on.session_start({}, d2.ctx);
check("a dispatcher started while away mode is on says so (a warning, and the status bar)", d2.notes.some(([m, level]) => level === "warning" && m.includes("離開模式還開著")) && d2.statuses.some(([k, v]) => k === "pi-atrium-away" && v), show(d2.notes));
await d.commands.away.handler("off", d.ctx);
await new Promise((r) => setTimeout(r, 50));
const msg = d.messages.at(-1);
check("/away off: the list goes to the dispatcher's own session as one message that starts a turn", d.messages.length === 1 && msg.customType === "atrium-away" && msg.triggerTurn === true && msg.content.includes("sudo ls") && msg.content.includes("卡住，要你決定"), show(msg));
check("/away off: each agent that was refused is told once it may try again; nobody else", d.hc.length === 2 && d.hc.every((c) => c.includes("使用者回來了")) && d.hc.some((c) => c.startsWith("hc send w1:p7 ")) && d.hc.some((c) => c.startsWith("hc send w2:p1 ")), show(d.hc));
check("/away off: an owner's kept report is left for the round that sends it again", (() => { const left = takeOutbox(); return left.length === 1 && left[0].project === "shop" && left[0].text === "給負責人的"; })());
check("/away off: away mode is over, the status bar cleared", awayState() === undefined && d.statuses.at(-1)[1] === undefined && d.notes.at(-1)[0].includes("離開模式結束"), show(d.notes.at(-1)));
await d.commands.away.handler("off", d.ctx);
check("/away off again: says it is not on, nothing sent", d.messages.length === 1 && d.notes.at(-1)[0] === "離開模式沒有開著。");
await d.commands.away.handler("later", d.ctx);
check("/away with anything else: the usage, nothing changes", d.notes.at(-1)[0].startsWith("用法：") && awayState() === undefined);
process.env.PI_ATRIUM_MANAGER = "0";
const off = session("dispatcher");
awayExt(off.piApi);
check("/away is not there with the manager off", Object.keys(off.commands).length === 0);
delete process.env.PI_ATRIUM_MANAGER;

process.exit(failures ? 1 : 0);

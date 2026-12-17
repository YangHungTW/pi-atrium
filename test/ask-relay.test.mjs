// /asks (extensions/asks.ts, lib/ask-relay.ts): the person answers an agent's permission dialog from the
// dispatcher's pane; extension code presses the keys in the asking pane with `hc keys`, after every guard.
// The asking agents are real askPermission calls in this process, each waiting on its dialog; `hc` is a fake
// (get, read, keys) that draws each dialog as pi does (a list, Yes then No, wrapped at the pane's width) and
// answers it on `enter`, as pi would. Nothing here reaches a real herdr.
import "./no-real-remote.mjs"; // first: git and pi sessions kept to the test folders and local remotes
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const TMP = process.env.PIKIT_TEST_TMP ?? mkdtempSync(join(tmpdir(), "pi-atrium-ask-relay-"));
const T = `${TMP}/ask-relay`;
const REPO = new URL("..", import.meta.url).pathname.replace(/\/$/, "");
rmSync(T, { recursive: true, force: true });
mkdirSync(T, { recursive: true });
for (const k of Object.keys(process.env)) if (k.startsWith("PI_ATRIUM_") || k === "HC_TERMINAL_ID") delete process.env[k];
const DATA = `${T}/data`;
const ENV = { PI_ATRIUM_DATA: DATA, PI_ATRIUM_CONFIG: `${T}/atrium.json`, PI_ATRIUM_ROLE: "dispatcher", HC_TERMINAL_ID: "t3" };
Object.assign(process.env, ENV);

let failures = 0;
const check = (name, cond, extra = "") => {
	console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : `  ${extra}`}`);
	if (!cond) failures++;
};
const show = (x) => JSON.stringify(x);
const relays = () =>
	(existsSync(`${DATA}/ledger`) ? readdirSync(`${DATA}/ledger`).flatMap((f) => readFileSync(`${DATA}/ledger/${f}`, "utf8").split("\n")) : []).filter(Boolean).map((l) => JSON.parse(l)).filter((e) => e.type === "ask-relay");

const { askPermission } = await import("../extensions/lib/permission-ask.ts");
const { openAsks, permissionNotice } = await import("../extensions/lib/ask-view.ts");
const { answerAsks, relayAnswer, paneSelection } = await import("../extensions/lib/ask-relay.ts");
const { engineStatus, renderAttention } = await import("../extensions/lib/engine.ts");

// the fake herdr: one dialog per terminal ----------------------------------------------------------------------
const W = 40;
const world = {};
let calls = [];
const wrap = (s) => s.split("\n").flatMap((l) => l.match(new RegExp(`.{1,${W - 2}}`, "gu")) ?? [""]).map((l) => ` ${l.trim()}`);
const draw = (d) =>
	[" $ earlier output", "─".repeat(W), "", ...wrap(`${d.title}\n${d.detail}`), "", d.arrow === "yes" ? " → Yes" : "   Yes", d.arrow === "no" ? " → No" : "   No", "", " ↑↓ navigate  enter select  esc cancel", "", "─".repeat(W), "~/wt (req/add-cart)", "WORKER · t7"].join("\n");
const hc = async (args) => {
	calls.push(args);
	const [cmd, t, key] = args;
	const d = world[t];
	if (!d || d.gone) return { code: 1, stdout: "" };
	if (cmd === "get") return { code: 0, stdout: show({ address: t, state: "live", pid: d.pid, foreground: { pid: d.pid }, status: d.status }) };
	if (cmd === "read") return { code: 0, stdout: d.garbled ? "not json" : show({ text: d.shows ?? draw(d), complete: true, how: "screen" }) };
	if (key === "k" && !d.stuck) d.arrow = "yes";
	if (key === "j" && !d.stuck) d.arrow = "no";
	if (key === "enter" && !d.deaf) d.resolve(d.flip ? d.arrow !== "yes" : d.arrow === "yes");
	return { code: 0, stdout: "{}" };
};
const keys = () => calls.filter((c) => c[0] === "keys").map((c) => c.slice(1).join(" "));

/** An agent in `terminal` asks (the gate's askPermission); resolves once the ask is open in the store. */
async function asking(terminal, command, { role = "worker", label = "sudo" } = {}) {
	const d = { arrow: "yes", title: `需要確認：${label}`, detail: command, status: { app: "pi", state: "blocked", kind: "permission" }, pid: process.pid };
	Object.assign(process.env, { HC_TERMINAL_ID: terminal, PI_ATRIUM_ROLE: role });
	d.done = askPermission({ cwd: T, hasUI: true, ui: { confirm: () => new Promise((r) => (d.resolve = r)) } }, d.title, command, "sudo");
	Object.assign(process.env, ENV);
	while (!d.resolve) await new Promise((r) => setTimeout(r, 10));
	d.id = openAsks().find((a) => a.title.endsWith(` (${terminal})）`) && a.title.startsWith(d.title)).id;
	return (world[terminal] = d);
}
/** A person at the dispatcher's dialog: each select is answered by the next of `picks` (an option's index, or undefined: esc). */
const person = (picks) => {
	const ui = { titles: [], said: [], select: async (title, options) => (ui.titles.push(title), options[picks.shift()]), notify: (text, level) => ui.said.push([level, text]) };
	return ui;
};
const FAST = { dwellMs: 0, settleMs: 0, waitMs: 3000, pollMs: 20 };

// 1. nothing open ----------------------------------------------------------------------------------------------
let ui = person([]);
await answerAsks(ui, hc, FAST);
check("no open permission asks: it says so, shows no dialog, calls hc for nothing", ui.said[0]?.[1] === "目前沒有 agent 在等權限確認。" && ui.titles.length === 0 && calls.length === 0, show(ui));

// 2. approve, deny: oldest first, the whole command shown, the right keys in the right terminal (R1, R2, R4, R5) -
const LONG = `sudo  cp -R "/opt/my app/α β"\t/etc/target && echo ${"x".repeat(300)} done`;
const a1 = await asking("t7", LONG);
const a2 = await asking("t9", "sudo ls");
ui = person([0, 1, 2]);
await answerAsks(ui, hc, FAST);
check(
	"two or more: all of them listed first (in order, or one), then each in its own dialog",
	ui.titles[0] === "等你核准的權限（2 筆）：依序處理，或選一筆" && ui.titles.length === 3,
	show(ui.titles),
);
ui.titles.shift();
check("each ask in its own dialog, oldest first: who asks, role, terminal, rule, folder and the whole command, not cut", ui.titles.length === 2 && ui.titles[0] === `權限確認 1/2　需要確認：sudo（worker (t7)）\nworker (t7)　規則 sudo　位置 ${T}\n${LONG}` && ui.titles[1].startsWith("權限確認 2/2　需要確認：sudo（worker (t9)）"), show(ui.titles));
check("approve: the arrow is already on Yes, so enter alone, once, in the asker's terminal; deny: j, then enter once the arrow is seen on No", show(keys()) === show(["t7 enter", "t9 j", "t9 enter"]), show(keys()));
check("the asking dialogs decided as the person chose: approve true, deny false", (await a1.done) === true && (await a2.done) === false);
check("every other hc call only reads (get, read --json --lines), the guards run again after the arrow moved", calls.every((c) => ["get", "read", "keys"].includes(c[0])) && calls.filter((c) => c[0] === "read" && c[1] === "t9").length === 2 && show(calls[1]) === show(["read", "t7", "--json", "--lines", "200"]), show(calls));
check("success is reported, and one ledger record per attempt: askId, terminal, choice, outcome and the recorded answer", ui.said.every(([level, text]) => level === "info" && text.includes("相符")) && show(relays().map((e) => [e.askId, e.terminal, e.choice, e.outcome, e.recorded, e.role])) === show([[a1.id, "t7", "approve", "answered", "approve", "dispatcher"], [a2.id, "t9", "deny", "answered", "deny", "dispatcher"]]), show([ui.said, relays()]));
check("nothing left open", openAsks().length === 0);

// 2b. two open, one picked from the list: only that one gets its dialog and its keys; esc on the list: nothing -----
const b1 = await asking("t7", "sudo ls /a");
const b2 = await asking("t9", "sudo ls /b");
calls = [];
const lister = { titles: [], said: [], options: [], select: async (title, options) => (lister.titles.push(title), lister.options.push(options), options[[2, 1][lister.titles.length - 1]]), notify: (text, level) => lister.said.push([level, text]) };
await answerAsks(lister, hc, FAST);
check(
	"the list names each ask with its first command line; picking the second opens only its dialog, and only its terminal gets keys",
	lister.options[0][0] === "依序處理全部（2 筆）" && lister.options[0][2].startsWith("2. ") && lister.options[0][2].includes("sudo ls /b") && lister.titles.length === 2 && lister.titles[1].startsWith("權限確認 1/1") && lister.titles[1].includes("sudo ls /b") && show(keys()) === show(["t9 enter"]),
	show([lister.titles, lister.options, keys()]),
);
check("the picked one decided, the other still open", (await b2.done) === true && openAsks().length === 1 && openAsks()[0].id === b1.id);
const quit = person([undefined]);
const b3 = await asking("t9", "sudo ls /c");
calls = [];
await answerAsks(quit, hc, FAST);
check("esc on the list: stops, nothing pressed, both still open", calls.length === 0 && quit.said[0][1].includes("沒有處理任何一筆") && openAsks().length === 2, show(quit.said));
await answerAsks(person([0, 2, 2]), hc, FAST); // deny both, in order, to leave nothing open for what follows
check("cleared for the next steps", (await b1.done) === false && (await b3.done) === false && openAsks().length === 0);

// 3. skip, esc, an answer no person had time to give: nothing pressed -----------------------------------------------
const a3 = await asking("t7", "sudo rm -rf /var/db/x");
const relayed = relays().length;
calls = [];
ui = person([0]);
await answerAsks(ui, hc, FAST);
const esc = person([undefined]);
await answerAsks(esc, hc, FAST);
check("skip (the first option, what enter alone takes) and esc: no hc call at all, the ask stays open, no ledger record", calls.length === 0 && openAsks().length === 1 && relays().length === relayed && esc.said[0][1].includes("已停止"), show([calls, esc.said]));
ui = person([1]);
await answerAsks(ui, hc); // the default dwell: answered the instant it is shown
check("an approve given the instant the dialog appears (keys typed ahead) presses nothing: too-fast, logged", calls.length === 0 && ui.said[0][0] === "error" && ui.said[0][1].includes("too-fast") && relays().at(-1).stopped === "too-fast", show(ui.said));

// 4. each guard failing: nothing pressed, the guard named and logged (R3) ------------------------------------------
async function stopped(guard, change, { id = a3.id, d = a3, choice = "approve", pressed = [] } = {}) {
	const before = { ...d };
	Object.assign(d, change);
	calls = [];
	const r = await relayAnswer(id, choice, hc, FAST);
	const log = relays().at(-1);
	for (const k of Object.keys(d)) if (!(k in before)) delete d[k];
	Object.assign(d, before);
	check(`guard ${guard}: no enter pressed, the person told which guard and to go to the pane, ledger stopped=${guard}`, show(keys()) === show(pressed) && !r.ok && r.text.includes(`檢查 ${guard}`) && r.text.includes("請到該終端處理") && log.stopped === guard && log.choice === choice && log.outcome === undefined, show([keys(), r, log]));
}
await stopped("ask-open", {}, { id: "ask-00000000" });
await stopped("terminal", { gone: true });
await stopped("blocked-permission", { status: { app: "pi", state: "working" } });
await stopped("blocked-permission", { status: { app: "pi", state: "blocked", kind: "question" } });
await stopped("owner-pid", { pid: 1 });
await stopped("pane", { shows: draw({ ...a3, detail: "sudo rm -rf /var/db" }) });
await stopped("pane", { shows: draw(a3).split("\n").slice(4).join("\n") });
await stopped("pane", { shows: `${draw(a3)}\n${"─".repeat(W)}\n another dialog\n${"─".repeat(W)}` });
await stopped("pane", { shows: " $ sudo rm -rf /var/db/x\n → Yes\n   No" });
await stopped("hc", { garbled: true });
await stopped("selection", { stuck: true }, { choice: "deny", pressed: ["t7 j"] });
const owner = `${DATA}/atrium-state/ask-owners/${a3.id}.${process.pid}`;
renameSync(owner, `${DATA}/atrium-state/ask-owners/${a3.id}.2147483646`);
await stopped("owner-alive", {});
renameSync(`${DATA}/atrium-state/ask-owners/${a3.id}.2147483646`, owner);
const second = await asking("t7", "git push origin main", { label: "git push" });
await stopped("ambiguous", {});
second.resolve(false);
await second.done;
world.t7 = a3;
const remote = await asking("box/t7", "sudo ls");
await stopped("remote", {}, { id: remote.id, d: remote });
check("a terminal on another machine: refused before any hc call", calls.length === 0 && relays().at(-1).terminal === "box/t7", show(calls));
const admin = await asking("t8", "sudo ls", { role: "admin" });
await stopped("admin", {}, { id: admin.id, d: admin });
for (const d of [remote, admin]) d.resolve(false), await d.done;
check("the pane check: white space and wrapping aside, the arrow's place; a deny never reads as Yes", paneSelection(draw(a3), a3.title, a3.detail) === "yes" && paneSelection(draw({ ...a3, arrow: "no" }), a3.title, a3.detail) === "no" && paneSelection(draw(a1), a1.title, LONG) === "yes" && paneSelection(draw(a3), a3.title, "sudo rm") === undefined);

// 5. after enter: a different answer recorded, or none (R4) -----------------------------------------------------------
a3.flip = true;
calls = [];
const mismatch = await relayAnswer(a3.id, "approve", hc, FAST);
check("mismatch: the asker recorded deny for an approve: said loudly, logged with what was recorded, not pressed again", !mismatch.ok && mismatch.text.startsWith("【注意】") && mismatch.text.includes("deny") && show(keys()) === show(["t7 enter"]) && show([relays().at(-1).outcome, relays().at(-1).recorded]) === show(["mismatch", "deny"]) && (await a3.done) === false, show([mismatch, keys(), relays().at(-1)]));
const a4 = await asking("t7", "sudo ls");
a4.deaf = true;
calls = [];
const timeout = await relayAnswer(a4.id, "deny", hc, { ...FAST, waitMs: 200 });
check("timeout: no answer recorded within the wait: said loudly, logged, enter pressed once and never again", !timeout.ok && timeout.text.startsWith("【注意】") && timeout.text.includes("不會自動再按") && show(keys()) === show(["t7 j", "t7 enter"]) && relays().at(-1).outcome === "timeout" && openAsks().length === 1, show([timeout, keys(), relays().at(-1)]));

// 6. what the dispatcher and the person are told (R6) ------------------------------------------------------------------
const own4 = `${DATA}/atrium-state/ask-owners/${a4.id}.`;
renameSync(own4 + process.pid, `${own4}1`); // as when another pi asks: the notice leaves out this process's own
const notice = permissionNotice(new Set());
renameSync(`${own4}1`, own4 + process.pid);
check("the dispatcher's notice, its role file and the attention header name /asks, and say the dispatcher cannot answer or start it", notice.includes("輸入 /asks") && notice.includes("你不能代為核准") && renderAttention(engineStatus([])).includes("■ 等你核准的權限，請在總管輸入 /asks 回答，或到該終端按同意或拒絕（1）") && /你\*\*絕對不能\*\*代為回應，也不能啟動 `\/asks`/.test(readFileSync(`${REPO}/roles/dispatcher.md`, "utf8")), notice.slice(0, 300));
a4.resolve(false);
await a4.done;

// 7. a slash command of the dispatcher only, and no tool anywhere (R1, R7) ---------------------------------------------
const TOOLS = "projects_list board req_update owner_reply req_define req_worktree req_branch open_pr req_verify req_kill stage_done req_realign stage_approve owner_dispatch agent_send worker_start reviewer_start verifier_start terminals run_gate impossible memory_read memory_propose metrics bash task_start task_update task_accept verify_report owner_report research_start research_report".split(" ");
/** Every extension loaded as pi loads them (extensions/*.ts), in one pi with this environment: what it registered. */
function registered(env) {
	const res = spawnSync(process.execPath, ["--experimental-strip-types", "--no-warnings", "--input-type=module"], {
		input: `import { readdirSync } from "node:fs";
const tools = [], commands = [];
const pi = new Proxy({}, { get: (_t, k) => k === "registerTool" ? (t) => tools.push(t.name) : k === "registerCommand" ? (n) => commands.push(n) : k === "getAllTools" || k === "getActiveTools" ? () => [] : k === "exec" ? async () => ({ code: 1, stdout: "", stderr: "" }) : () => undefined });
for (const f of readdirSync(${show(`${REPO}/extensions`)}).filter((f) => f.endsWith(".ts"))) (await import(${show(`${REPO}/extensions/`)} + f)).default(pi);
console.log(JSON.stringify({ tools, commands }));
process.exit(0);`,
		env: { ...process.env, ...env },
		encoding: "utf8",
	});
	if (res.status !== 0) throw new Error(res.stderr);
	return JSON.parse(res.stdout.trim().split("\n").at(-1));
}
const ROLES = ["dispatcher", "owner", "worker", "reviewer", "verifier", "researcher", "assistant", "admin", "solo"];
const by = Object.fromEntries(ROLES.map((r) => [r, registered({ PI_ATRIUM_ROLE: r })]));
check("/asks is a command of the dispatcher", by.dispatcher.commands.includes("asks"), show(by.dispatcher.commands));
check("no other role has it", ROLES.slice(1).every((r) => !by[r].commands.includes("asks") && by[r].commands.includes("status")), show(by));
check("manager off (PI_ATRIUM_MANAGER=0), engine mode: the dispatcher has no /asks either", !registered({ PI_ATRIUM_MANAGER: "0" }).commands.includes("asks") && !registered({ PI_ATRIUM_ENGINE: "1" }).commands.includes("asks"));
check("no tool came with it, for any role: the registered tools are the ones there were, none named for asks, keys or relaying", ROLES.every((r) => show([...by[r].tools].sort()) === show([...TOOLS].sort())) && !TOOLS.some((t) => /(^|_)asks?(_|$)|relay|keys|answer|permission/.test(t)), show(by.dispatcher.tools));
const src = (dir) => readdirSync(`${REPO}/${dir}`).filter((f) => f.endsWith(".ts")).map((f) => [`${dir}/${f}`, readFileSync(`${REPO}/${dir}/${f}`, "utf8")]);
const all = [...src("extensions"), ...src("extensions/lib")];
check("hc keys is run by lib/ask-relay.ts alone, and only extensions/asks.ts (the command) uses that", show(all.filter(([, s]) => /\["keys"/.test(s)).map(([f]) => f)) === show(["extensions/lib/ask-relay.ts"]) && show(all.filter(([, s]) => /from "\.\/(lib\/)?ask-relay\.ts"/.test(s)).map(([f]) => f)) === show(["extensions/asks.ts"]));
const cmd = {};
Object.assign(process.env, { HC_TERMINAL_ID: "t3" });
(await import("../extensions/asks.ts")).default({ registerCommand: (name, c) => (cmd[name] = c), registerTool: () => check("asks.ts registers no tool", false), exec: async (c, args) => (calls.push([c, ...args]), { code: 1, stdout: "", stderr: "" }) });
calls = [];
ui = person([]);
await cmd.asks.handler("approve t7", { hasUI: false, ui });
await cmd.asks.handler("approve t7", { hasUI: true, ui });
check("the command itself: nothing without a UI; its arguments choose nothing (no ask open: it says so)", ui.said.length === 1 && ui.said[0][1].includes("目前沒有") && calls.length === 0, show(ui.said));

process.exit(failures ? 1 : 0);

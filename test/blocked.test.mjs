// Why a requirement is blocked (extensions/lib/blocked.ts): decision, permission, dependency. The reason is
// kept, shown and cleared; what waits for the person is told apart from what only waits for another
// requirement (board, /status text, engine status and events); owners are told, once, when that one closes.
import "./no-real-remote.mjs";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const TMP = process.env.PIKIT_TEST_TMP ?? mkdtempSync(join(tmpdir(), "pi-atrium-blocked-"));
const T = `${TMP}/blocked`;
rmSync(T, { recursive: true, force: true });
mkdirSync(`${T}/state`, { recursive: true });
for (const k of Object.keys(process.env)) if (k.startsWith("PI_ATRIUM_")) delete process.env[k];
delete process.env.HC_TERMINAL_ID;
// every file these modules touch stays in T (read when the modules load)
Object.assign(process.env, {
	PI_ATRIUM_STATE: `${T}/state`,
	PI_ATRIUM_BOARD: `${T}/board`,
	PI_ATRIUM_LEDGER: `${T}/ledger`,
	PI_ATRIUM_CONFIG: `${T}/atrium.json`,
	PI_ATRIUM_EVENTS: `${T}/events.jsonl`,
	PI_ATRIUM_ROLE: "owner",
});
const REPO = new URL("..", import.meta.url).pathname;
const { awaitingNow, awaitingReminder, listReqs, readReq, renderBoard, stageText, STATUS_LABEL, statusText, writeReq } = await import("../extensions/lib/board-store.ts");
const { blockFor, releaseWaiters } = await import("../extensions/lib/blocked.ts");
const { engineReq, engineStatus, renderAttention, toEngineEvent } = await import("../extensions/lib/engine.ts");
const { takeOutbox } = await import("../extensions/lib/outbox.ts");
const { DISPATCHER_FILE } = await import("../extensions/lib/herdr.ts");
const { Check } = await import("typebox/schema");
const SCHEMA = JSON.parse(readFileSync(join(REPO, "docs/engine.schema.json"), "utf8"));
const valid = (v, def) => Check({ $defs: SCHEMA.$defs, $ref: `#/$defs/${def}` }, v);

let failures = 0;
function check(name, cond, extra = "") {
	if (!cond) failures++;
	console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : `  ${extra}`}`);
}
const show = (x) => JSON.stringify(x);
const tick = () => new Promise((r) => setTimeout(r, 20));
const AT = "2026-12-14T10:00:00.000Z";
const req = (id, over = {}) => ({
	id, project: "shop", projectPath: "/p/shop", title: `T ${id}`, status: "implementing", branch: `req/${id}`, created: AT, updated: AT, prs: {}, verified: {},
	history: [{ ts: AT, status: "planning", note: "開始", by: "owner" }], ...over,
});
/** A board file written as it is, as an older or a newer pi-atrium would have left it. */
const raw = (r) => (mkdirSync(`${T}/board/${r.project}`, { recursive: true }), writeFileSync(`${T}/board/${r.project}/${r.id}.json`, JSON.stringify(r)), r);
const events = () => readFileSync(`${T}/events.jsonl`, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
const block = (id, p, note = "卡住了") => {
	const r = readReq("shop", id);
	const why = blockFor(r, p);
	if ("error" in why) return why.error;
	Object.assign(r, { status: "blocked", blocked: why.blocked, updated: AT });
	if (!why.blocked) delete r.blocked;
	r.history.push({ ts: AT, status: "blocked", note, by: "owner" });
	writeReq(r);
	return "";
};

// 1. the reason a move to blocked keeps, and what is refused -------------------------------------
for (const id of ["part-1", "part-2", "part-3", "ask", "perm", "old-done", "old-killed"]) writeReq(req(id));
writeReq(req("old-done", { status: "done" }));
writeReq(req("old-killed", { status: "killed" }));
const a = readReq("shop", "ask");
check("no reason: nothing kept (read as a decision)", show(blockFor(a, {})) === show({ blocked: undefined }));
check("decision: kept", show(blockFor(a, { reason: "decision" })) === show({ blocked: { reason: "decision" } }));
check("permission: with its terminal", show(blockFor(a, { reason: "permission", terminal: "w-perm" })) === show({ blocked: { reason: "permission", terminal: "w-perm" } }));
check("permission without a terminal: refused", (blockFor(a, { reason: "permission" }).error ?? "").includes("terminal"));
check("a task's permission: its own terminal by default", blockFor({ ...a, type: "task", owner: "a-x" }, { reason: "permission" }).blocked?.terminal === "a-x");
check("an unknown reason: refused, the reasons listed", (blockFor(a, { reason: "waiting" }).error ?? "").includes("decision, permission, dependency"));
check("terminal or waitsOn without a reason: refused", "error" in blockFor(a, { waitsOn: "part-1" }) && "error" in blockFor(a, { terminal: "w-x" }));
check("dependency: with the requirement's id", show(blockFor(a, { reason: "dependency", waitsOn: "part-1" })) === show({ blocked: { reason: "dependency", waitsOn: "part-1" } }));
check("dependency without an id: refused", (blockFor(a, { reason: "dependency" }).error ?? "").includes("waitsOn"));
check("dependency on a missing id: refused", (blockFor(a, { reason: "dependency", waitsOn: "no-such-req" }).error ?? "").includes("找不到 shop/no-such-req"));
check("dependency on itself: refused", (blockFor(a, { reason: "dependency", waitsOn: "ask" }).error ?? "").includes("不能等自己"));
check("dependency on a done requirement: refused, nothing to wait for", (blockFor(a, { reason: "dependency", waitsOn: "old-done" }).error ?? "").includes("不用等"));
check("dependency on a killed requirement: refused, it will never come", (blockFor(a, { reason: "dependency", waitsOn: "old-killed" }).error ?? "").includes("不會完成"));
check("a chain is fine: 2 waits on 1, 3 waits on 2", block("part-2", { reason: "dependency", waitsOn: "part-1" }) === "" && block("part-3", { reason: "dependency", waitsOn: "part-2" }) === "");
const circle = block("part-1", { reason: "dependency", waitsOn: "part-3" });
check("a cycle (1 waits on 3 waits on 2 waits on 1): refused, the circle named", circle.includes("part-1 → part-3 → part-2 → part-1") && readReq("shop", "part-1").status === "implementing", circle);
check("a cycle of two (1 waits on 2 waits on 1): refused", block("part-1", { reason: "dependency", waitsOn: "part-2" }).includes("互相等待"));

// 2. kept, shown, cleared ------------------------------------------------------------------------
block("ask", { reason: "decision" }, "PR 太大，要拆");
block("perm", { reason: "permission", terminal: "w-perm" }, "worker 想跑 npm publish");
check("kept on the board file", show(readReq("shop", "perm").blocked) === show({ reason: "permission", terminal: "w-perm" }) && readReq("shop", "part-2").blocked.waitsOn === "part-1");
check("decision reads as before", statusText(readReq("shop", "ask")) === STATUS_LABEL.blocked && stageText(readReq("shop", "ask")) === "卡住，需要你決定");
check("permission: the label names the terminal", statusText(readReq("shop", "perm")) === "卡住，需要你決定（等你處理權限確認：w-perm）", statusText(readReq("shop", "perm")));
check("dependency: the label names the requirement and its status, nothing for the person", statusText(readReq("shop", "part-2")) === "等 part-1（實作中），不需要你處理", statusText(readReq("shop", "part-2")));
check("the board shows it", renderBoard(listReqs()).includes("part-3　T part-3\n  等 part-2（卡住，需要你決定），不需要你處理") && renderBoard(listReqs()).includes("（等你處理權限確認：w-perm）"), renderBoard(listReqs()));
{
	const r = readReq("shop", "perm");
	Object.assign(r, { status: "implementing" });
	writeReq(r);
	check("cleared when it leaves blocked", !("blocked" in readReq("shop", "perm")) && !readFileSync(`${T}/board/shop/perm.json`, "utf8").includes("w-perm"));
	block("perm", { reason: "permission", terminal: "w-perm" }, "worker 想跑 npm publish");
	check("blocked again with no reason: the old reason is gone", block("ask", {}) === "" && !("blocked" in readReq("shop", "ask")));
}

// 3. older files with no reason, and a reason this version does not know ---------------------------
raw(req("legacy", { status: "blocked", history: [{ ts: AT, status: "blocked", note: "規格有兩種讀法", by: "owner" }] }));
raw(req("newer", { status: "blocked", blocked: { reason: "weather", waitsOn: "part-1" }, history: [{ ts: AT, status: "blocked", note: "等天氣", by: "owner" }] }));
raw(req("lost", { status: "blocked", blocked: { reason: "dependency", waitsOn: "not-on-board" } }));
const st = engineStatus(listReqs());
const blockedIds = () => (engineStatus(listReqs()).attention.find((x) => x.kind === "blocked")?.items ?? []).map((i) => i.id).sort();
const heldIds = () => (engineStatus(listReqs()).onHold ?? []).map((i) => `${i.id}>${i.waitsOn}:${i.waitsOnStatus}`).sort();
const detail = (id) => engineStatus(listReqs()).attention.find((x) => x.kind === "blocked")?.items.find((i) => i.id === id)?.detail;
check("a file with no reason: needs the person, shown as before", blockedIds().includes("legacy") && detail("legacy") === "規格有兩種讀法" && statusText(readReq("shop", "legacy")) === STATUS_LABEL.blocked, show(detail("legacy")));
check("an unknown reason: needs the person, the reason shown", blockedIds().includes("newer") && detail("newer") === "〔原因：weather〕等天氣" && stageText(readReq("shop", "newer")) === "卡住，需要你決定（原因：weather）", show(detail("newer")));
check("a dependency that is not on the board: needs the person", blockedIds().includes("lost") && detail("lost").startsWith("〔等的 not-on-board 不在看板上〕"), show(detail("lost")));

// 4. waiting for you, apart from waiting on another requirement -----------------------------------
check("attention blocked: decision, permission, no reason, unknown, lost; not the dependencies", show(blockedIds()) === show(["ask", "legacy", "lost", "newer", "perm"]), show(blockedIds()));
check("onHold: the dependencies, with what they wait on and its status", show(heldIds()) === show(["part-2>part-1:implementing", "part-3>part-2:blocked"]), show(heldIds()));
check("permission in attention: the terminal, then the note", detail("perm") === "〔等你處理權限確認：w-perm〕worker 想跑 npm publish", show(detail("perm")));
const text = renderAttention(st);
check(
	"/status text: the count and the blocked group leave the dependencies out; they are their own group, last",
	text.startsWith("等你驗證：0\n■ 卡住，需要你決定（5）\n") && text.includes("\n■ 在等其他需求，不需要你處理（2）\n") && text.includes("  • [shop] part-2　T part-2：等 part-1（實作中）") && text.indexOf("在等其他需求") > text.indexOf("[shop] perm"),
	text,
);
check("/status text: nothing waits for you, the other group is still shown", renderAttention({ awaiting: { items: [] }, attention: [], onHold: st.onHold }).startsWith("等你驗證：0\n目前沒有在等你的事。\n■ 在等其他需求，不需要你處理（2）"));
check("/status text: no dependencies, as before", renderAttention({ awaiting: { items: [] }, attention: [] }) === "等你驗證：0\n目前沒有在等你的事。");
check("counters: awaiting counts PRs and questions only, no blocked requirement of any reason", st.awaiting.count === 0 && awaitingNow(0).count === 0 && awaitingReminder(listReqs(), 1) === "", show(st.awaiting));

// 5. the engine interface: with and without the fields -----------------------------------------
const er = (id) => engineReq("shop", id).requirement;
check("status passes the schema", valid(st, "statusOutput") && valid(engineReq("shop", "part-2"), "reqGetOutput"));
check("requirement.blocked: dependency", show(er("part-2").blocked) === show({ reason: "dependency", needsPerson: false, waitsOn: "part-1", waitsOnStatus: "implementing" }) && er("part-2").statusLabel === "等 part-1（實作中），不需要你處理", show(er("part-2").blocked));
check("requirement.blocked: permission", show(er("perm").blocked) === show({ reason: "permission", needsPerson: true, terminal: "w-perm" }));
check("requirement.blocked: no reason on file is a decision, statusLabel as before", show(er("legacy").blocked) === show({ reason: "decision", needsPerson: true }) && er("legacy").statusLabel === STATUS_LABEL.blocked);
check("requirement.blocked: only while blocked; status.onHold: only when there are any", !("blocked" in er("part-1")) && er("part-1").statusLabel === STATUS_LABEL.implementing && !("onHold" in engineStatus(listReqs("_tasks"))));
{
	const { blocked: _b, ...before } = er("part-2");
	const { onHold: _h, ...old } = st;
	check("schema: an engine without the fields is still valid", valid(before, "requirement") && valid(old, "statusOutput"));
	check("schema: refuses a wrong blocked or onHold", !valid({ ...before, blocked: { reason: "dependency" } }, "requirement") && !valid({ ...before, blocked: null }, "requirement") && !valid({ ...old, onHold: [{ project: "shop", id: "part-2" }] }, "statusOutput") && !valid({ ...old, onHold: [] }, "statusOutput"));
}
const statusEvents = (id) => events().filter((e) => e.type === "req.status" && e.id === id).map(({ seq, ts, project, id: _id, type, ...rest }) => rest);
check("req.status to blocked: reason and waitsOn", show(statusEvents("part-2")) === show([{ from: "implementing", to: "blocked", note: "卡住了", reason: "dependency", waitsOn: "part-1" }]), show(statusEvents("part-2")));
check(
	"req.status: permission with its terminal; leaving blocked and a move to blocked with no reason carry none",
	show(statusEvents("perm")) ===
		show([
			{ from: "implementing", to: "blocked", note: "worker 想跑 npm publish", reason: "permission", terminal: "w-perm" },
			{ from: "blocked", to: "implementing", note: "worker 想跑 npm publish" },
			{ from: "implementing", to: "blocked", note: "worker 想跑 npm publish", reason: "permission", terminal: "w-perm" },
		]),
	show(statusEvents("perm")),
);
check("req.status: the reason changed while blocked (decision, then none): one event, no reason field", show(statusEvents("ask").at(-1)) === show({ from: "blocked", to: "blocked", note: "卡住了" }) && statusEvents("ask").length === 2, show(statusEvents("ask")));
check("events pass the schema, with and without the fields", events().length > 0 && events().every((e) => valid(toEngineEvent(e), "event")) && valid({ protocol: 1, seq: 1, ts: AT, type: "req.status", project: "shop", id: "ask", from: "planning", to: "blocked", note: "" }, "event"));
check("schema: refuses a reason that is not a string", !valid({ protocol: 1, seq: 1, ts: AT, type: "req.status", project: "shop", id: "ask", from: "planning", to: "blocked", note: "", reason: 3 }, "event"));

// 6. what it waited for is done: its owner is told, once ----------------------------------------
writeFileSync(DISPATCHER_FILE, JSON.stringify({ address: "w1:disp" }));
const calls = [];
const execWith = (code) => (cmd, args) => (calls.push([cmd, ...args]), Promise.resolve({ code }));
const close = (id, status) => {
	const r = readReq("shop", id);
	Object.assign(r, { status, updated: AT });
	r.history.push({ ts: AT, status, note: status, by: "owner" });
	writeReq(r);
	return r;
};
takeOutbox();
const seqBefore = events().length;
process.env.PI_ATRIUM_ROLE = "dispatcher";
let told = releaseWaiters(close("part-1", "done"), "dispatcher", execWith(0));
await tick();
check("done: the waiting requirement's owner is told it can continue, both named", show(calls) === show([["hc", "send", "owner-shop", told]]) && told.includes("part-2「T part-2」在等的 part-1「T part-1」已經完成") && told.includes("可以繼續"), show(calls));
check("done: only the one that waits on it (not part-3, which waits on part-2)", !told.includes("part-3"));
check("done: on the board, still not the person's (its owner continues)", show(heldIds()) === show(["part-2>part-1:done", "part-3>part-2:blocked"]) && readReq("shop", "part-2").history.at(-1).note === "在等的 part-1 已經完成，可以繼續" && statusText(readReq("shop", "part-2")).includes("part-1 已完成"), show(heldIds()));
check("done: telling makes no req.status event", events().slice(seqBefore).filter((e) => e.id === "part-2").length === 0);
calls.length = 0;
check("told once: a second close, or any later write, tells nobody", releaseWaiters(close("part-1", "done"), "dispatcher", execWith(0)) === "" && (writeReq(readReq("shop", "part-2")), calls.length === 0) && takeOutbox().length === 0);
check("an owner closing it is the one told: in the tool's result, no message to itself", (() => {
	writeReq(req("x-1"));
	writeReq(req("x-2"));
	block("x-2", { reason: "dependency", waitsOn: "x-1" });
	const said = releaseWaiters(close("x-1", "done"), "owner", execWith(0), true);
	return said.includes("x-2") && calls.length === 0;
})());
// the owner's terminal is gone: hc send fails, the dispatcher learns of it from the outbox
writeReq(req("y-1"));
writeReq(req("y-2"));
block("y-2", { reason: "dependency", waitsOn: "y-1" });
told = releaseWaiters(close("y-1", "done"), "dispatcher", execWith(1));
await tick();
const kept = takeOutbox();
check("owner's terminal gone: kept in the outbox for the dispatcher", kept.length === 1 && kept[0].to === "owner-shop" && kept[0].text.includes(told) && kept[0].why === "send-failed", show(kept));

// 7. what it waited for is killed or cancelled -------------------------------------------------
calls.length = 0;
process.env.PI_ATRIUM_ROLE = "owner";
told = releaseWaiters(close("part-2", "killed"), "dispatcher", execWith(0));
await tick();
check(
	"killed: the owner and the dispatcher are told it will never come, both named",
	show(calls) === show([["hc", "send", "owner-shop", told], ["hc", "send", "w1:disp", told]]) && told.includes("part-3「T part-3」在等的 part-2「T part-2」已殺掉，不會完成"),
	show(calls),
);
check("killed: the waiting requirement now needs the person", blockedIds().includes("part-3") && !heldIds().some((x) => x.startsWith("part-3")) && detail("part-3").startsWith("〔等的 part-2 已殺掉，不會完成〕") && er("part-3").blocked.needsPerson === true, show(detail("part-3")));
check("killed: the board says so", stageText(readReq("shop", "part-3")) === "卡住，需要你決定（等的 part-2 已殺掉，不會完成）", stageText(readReq("shop", "part-3")));
calls.length = 0;
check("killed: told once", releaseWaiters(readReq("shop", "part-2"), "dispatcher", execWith(0)) === "" && calls.length === 0);
writeReq(req("z-1"));
writeReq(req("z-2"));
block("z-2", { reason: "dependency", waitsOn: "z-1" });
told = releaseWaiters(close("z-1", "cancelled"), "owner", execWith(0), true);
await tick();
check("cancelled by the owner: the dispatcher is told, the owner by the result", show(calls) === show([["hc", "send", "w1:disp", told]]) && told.includes("已取消，不會完成") && blockedIds().includes("z-2"), show(calls));
check("an open requirement releases nobody", releaseWaiters(readReq("shop", "ask"), "owner", execWith(0)) === "");

console.log(failures ? `\n${failures} FAILED` : "\nALL PASSED");
process.exit(failures ? 1 : 0);

// Every result reaches the dispatcher: reports that could not be sent are kept (lib/outbox.ts) and taken by the
// dispatcher, and the watch (lib/watchdog.ts) reports owners or workers that are gone and work that stalled.
import "./no-real-remote.mjs";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const TMP = process.env.PIKIT_TEST_TMP ?? mkdtempSync(join(tmpdir(), "pi-atrium-watchdog-"));
const T = `${TMP}/watchdog`;
rmSync(T, { recursive: true, force: true });
mkdirSync(T, { recursive: true });
for (const k of Object.keys(process.env)) if (k.startsWith("PI_ATRIUM_") && k !== "PI_ATRIUM_CONFIG") delete process.env[k];
delete process.env.HC_TERMINAL_ID;
// every file these modules touch stays in T (read when the modules load)
Object.assign(process.env, {
	PI_ATRIUM_STATE: `${T}/state`,
	PI_ATRIUM_BOARD: `${T}/board`,
	PI_ATRIUM_LEDGER: `${T}/ledger`,
	PI_ATRIUM_CONFIG: `${T}/atrium.json`,
});

const { OUTBOX_FILE, outboxMessage, queueReport, takeOutbox } = await import("../extensions/lib/outbox.ts");
const { reportToDispatcherWith } = await import("../extensions/lib/herdr.ts");
const { duration, findProblems, newFindings, watchOnce, workerFinished, readWatchState } = await import("../extensions/lib/watchdog.ts");
const { loadConfig } = await import("../extensions/lib/config.ts");

let failures = 0;
function check(name, cond, extra = "") {
	if (!cond) failures++;
	console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : `  ${extra}`}`);
}
const show = (x) => JSON.stringify(x);
const tick = () => new Promise((r) => setTimeout(r, 20));

// 1. the outbox ----------------------------------------------------------------------------
check("outbox: lives in the state folder", OUTBOX_FILE === `${T}/state/outbox.jsonl`, OUTBOX_FILE);
check("outbox: nothing kept, nothing taken", takeOutbox().length === 0);
process.env.PI_ATRIUM_TEST_CLOCK = "2026-12-14T01:00:00.000Z";
queueReport({ text: "第一則", why: "no-dispatcher" });
process.env.PI_ATRIUM_TEST_CLOCK = "2026-12-14T01:05:00.000Z";
queueReport({ to: "w1:p1", text: "第二則", why: "send-failed" });
delete process.env.PI_ATRIUM_TEST_CLOCK;
const taken = takeOutbox();
check("outbox: both taken, oldest first", show(taken.map((e) => e.text)) === show(["第一則", "第二則"]), show(taken));
check("outbox: keeps why and address", taken[1]?.why === "send-failed" && taken[1]?.to === "w1:p1" && taken[0]?.to === undefined, show(taken));
check("outbox: taken once", takeOutbox().length === 0);
check("outbox: no files left behind", readdirSync(`${T}/state`).filter((f) => f.startsWith("outbox")).length === 0, show(readdirSync(`${T}/state`)));
// a take that ended between its rename and its read leaves a .taking file: the next take gets it
writeFileSync(`${OUTBOX_FILE}.taking-1-1`, `${show({ ts: "2026-12-14T00:00:00.000Z", text: "上次沒讀完", why: "send-failed" })}\nnot json\n`);
queueReport({ text: "新的", why: "no-dispatcher" });
const left = takeOutbox();
check("outbox: a leftover is taken too, an unreadable line skipped", show(left.map((e) => e.text)) === show(["上次沒讀完", "新的"]), show(left));
check("outbox message: none, no message", outboxMessage([]) === "");
const msg = outboxMessage(taken);
check("outbox message: tagged, every report listed", msg.startsWith('<atrium-outbox count="2">') && msg.includes("第一則") && msg.includes("第二則") && msg.endsWith("</atrium-outbox>"), msg);
const many = Array.from({ length: 25 }, (_, i) => ({ ts: `2026-12-14T00:${String(i).padStart(2, "0")}:00.000Z`, text: `回報${i}`, why: "send-failed" }));
const capped = outboxMessage(many);
check("outbox message: the newest 20, and how many more", capped.includes("回報24") && capped.includes("回報5") && !capped.includes("回報4\n") && capped.includes("還有 5 則"), capped);

// 2. reports to the dispatcher ---------------------------------------------------------------
process.env.PI_ATRIUM_ROLE = "owner";
const calls = [];
const execWith = (result) => (cmd, args) => {
	calls.push([cmd, ...args]);
	return result instanceof Error ? Promise.reject(result) : Promise.resolve(result);
};
let said = reportToDispatcherWith(execWith({ code: 0 }), "沒有總管", undefined);
check("report: no dispatcher, kept and said so", said.includes("先存起來") && calls.length === 0, said);
check("report: no dispatcher, in the outbox", show(takeOutbox().map((e) => [e.text, e.why])) === show([["沒有總管", "no-dispatcher"]]));
said = reportToDispatcherWith(execWith({ code: 0 }), "送到了", "w1:p9");
await tick();
check("report: sent with hc send", said === "已回報給 w1:p9" && show(calls.at(-1)) === show(["hc", "send", "w1:p9", "送到了"]), show(calls));
check("report: sent, nothing kept", takeOutbox().length === 0);
reportToDispatcherWith(execWith({ code: 1 }), "hc 失敗", "w1:p9");
await tick();
check("report: hc send failed, kept", show(takeOutbox().map((e) => [e.text, e.why, e.to])) === show([["hc 失敗", "send-failed", "w1:p9"]]));
reportToDispatcherWith(execWith(new Error("ENOENT")), "hc 不在", "w1:p9");
await tick();
check("report: hc did not run, kept", show(takeOutbox().map((e) => e.text)) === show(["hc 不在"]));
process.env.HC_TERMINAL_ID = "w1:p9";
check("report: to itself, nothing sent or kept", reportToDispatcherWith(execWith({ code: 0 }), "自己", "w1:p9") === "" && takeOutbox().length === 0);
delete process.env.HC_TERMINAL_ID;
process.env.PI_ATRIUM_ENGINE = "1";
said = reportToDispatcherWith(execWith({ code: 1 }), "引擎模式", undefined);
reportToDispatcherWith(execWith({ code: 1 }), "引擎模式失敗", "w1:p9");
await tick();
check("report: engine mode keeps nothing (events.jsonl reports)", said.includes("沒有可回報的對象") && takeOutbox().length === 0, said);
delete process.env.PI_ATRIUM_ENGINE;
delete process.env.PI_ATRIUM_ROLE;
said = reportToDispatcherWith(execWith({ code: 1 }), "solo", undefined);
check("report: a solo pi keeps nothing", said.includes("沒有可回報的對象") && takeOutbox().length === 0, said);

// 3. what the watch finds --------------------------------------------------------------------
const NOW = new Date("2026-12-14T12:00:00.000Z");
const ago = (min) => new Date(NOW.getTime() - min * 60_000).toISOString();
const req = (over) => ({ id: "add-login", project: "shop", projectPath: "/p/shop", title: "登入", status: "planning", branch: "req/add-login", created: ago(600), updated: ago(20), prs: {}, verified: {}, history: [], ...over });
const OPTS = { stallMinutes: 120, goneMinutes: 10 };
const kinds = (found) => found.map((f) => `${f.kind}:${f.project}/${f.id}`).join(",");
const never = () => false;

check("duration", duration(45) === "45 分鐘" && duration(120) === "2 小時" && duration(190) === "3 小時 10 分鐘", [duration(45), duration(120), duration(190)].join("|"));
check("owner gone: reported", kinds(findProblems([req()], [], NOW, OPTS, never)) === "owner-gone:shop/add-login");
const ownerText = findProblems([req()], [], NOW, OPTS, never)[0]?.text ?? "";
check("owner gone: says who, where and what to do", ownerText.includes("[shop] add-login「登入」") && ownerText.includes("owner-shop") && ownerText.includes("owner_dispatch"), ownerText);
check("owner alive by name: nothing", kinds(findProblems([req()], [{ name: "owner-shop", address: "w1:p2" }], NOW, OPTS, never)) === "");
check("owner alive by address (renamed pane): nothing", kinds(findProblems([req({ owner: "w1:p2" })], [{ name: "x", address: "w1:p2" }], NOW, OPTS, never)) === "");
check("owner gone, board changed just now: not yet", kinds(findProblems([req({ updated: ago(5) })], [], NOW, OPTS, never)) === "");
const alive = [{ name: "owner-shop", address: "w1:p2" }];
const impl = (over) => req({ status: "implementing", worktree: `${T}/wt`, ...over });
check("worker gone: reported", kinds(findProblems([impl()], alive, NOW, OPTS, never)) === "worker-gone:shop/add-login");
check("worker gone: says worker_start", (findProblems([impl()], alive, NOW, OPTS, never)[0]?.text ?? "").includes("worker_start"));
check("worker alive: nothing", kinds(findProblems([impl()], [...alive, { name: "w-add-login" }], NOW, OPTS, never)) === "");
check("worker gone after writing SUMMARY.md: nothing", kinds(findProblems([impl()], alive, NOW, OPTS, () => true)) === "");
check("implementing without a worktree yet: no worker check", kinds(findProblems([impl({ worktree: undefined })], alive, NOW, OPTS, never)) === "");
check("owner gone while implementing: the owner is reported, not the worker", kinds(findProblems([impl()], [], NOW, OPTS, never)) === "owner-gone:shop/add-login");
const ver = (over) => req({ status: "verifying", worktree: `${T}/wt`, verifyStarted: ago(15), ...over });
check("verifier gone: reported", kinds(findProblems([ver()], alive, NOW, OPTS, never)) === "verifier-gone:shop/add-login");
const verText = findProblems([ver()], alive, NOW, OPTS, never)[0];
check("verifier gone: says verifier_start, keyed by when it was started", (verText?.text ?? "").includes("v-add-login") && (verText?.text ?? "").includes("verifier_start") && verText?.updated === ago(15), show(verText));
check("verifier alive: nothing", kinds(findProblems([ver()], [...alive, { name: "v-add-login" }], NOW, OPTS, never)) === "");
check("verifier just started: not yet", kinds(findProblems([ver({ verifyStarted: ago(5) })], alive, NOW, OPTS, never)) === "");
check("verifier gone after reporting: nothing", kinds(findProblems([ver({ acceptance: { at: ago(3), verdict: "pass" } })], alive, NOW, OPTS, never)) === "");
check("an older report does not count for a new round", kinds(findProblems([ver({ acceptance: { at: ago(30), verdict: "fail" } })], alive, NOW, OPTS, never)) === "verifier-gone:shop/add-login");
check("verifying with no verifier started: no verifier check", kinds(findProblems([ver({ verifyStarted: undefined })], alive, NOW, OPTS, never)) === "");
check("owner gone while verifying: the owner is reported, not the verifier", kinds(findProblems([ver()], [], NOW, OPTS, never)) === "owner-gone:shop/add-login");
check("verifier gone and stalled: only gone", kinds(findProblems([ver({ updated: ago(600) })], alive, NOW, OPTS, never)) === "verifier-gone:shop/add-login");
check("stalled: reported", kinds(findProblems([req({ updated: ago(130) })], alive, NOW, OPTS, never)) === "stalled:shop/add-login");
check("stalled: says how long", (findProblems([req({ updated: ago(130) })], alive, NOW, OPTS, never)[0]?.text ?? "").includes("2 小時 10 分鐘"));
check("stalled: off with stallMinutes null", kinds(findProblems([req({ updated: ago(600) })], alive, NOW, { ...OPTS, stallMinutes: null }, never)) === "");
check("gone and stalled: only gone", kinds(findProblems([req({ updated: ago(600) })], [], NOW, OPTS, never)) === "owner-gone:shop/add-login");
check("terminals unknown (hc ls failed): only stalls", kinds(findProblems([req(), req({ id: "old-one", updated: ago(300) })], undefined, NOW, OPTS, never)) === "stalled:shop/old-one");
const waiting = ["queued", "plan_review", "in_pr", "delivered", "blocked", "done", "killed", "cancelled"].map((status) => req({ id: `r-${status}`, status, updated: ago(900) }));
check("statuses that wait on the person or a queue: nothing", kinds(findProblems(waiting, [], NOW, OPTS, never)) === "");
check("tasks: not watched", kinds(findProblems([req({ type: "task", updated: ago(900) })], [], NOW, OPTS, never)) === "");
// blocked on another requirement (lib/blocked.ts): quiet while that one is open, a stall once it is closed
const held = (over) => req({ id: "part-2", status: "blocked", blocked: { reason: "dependency", waitsOn: "part-1" }, updated: ago(900), ...over });
const dep = (status, min) => req({ id: "part-1", status, updated: ago(min) });
check("waits on an open requirement, however long: nothing", kinds(findProblems([held(), dep("in_pr", 900)], [], NOW, OPTS, never)) === "");
check("waits on one that just closed: not yet", kinds(findProblems([held(), dep("done", 30)], [], NOW, OPTS, never)) === "");
check("waits on one closed for the threshold, nothing moved: stalled", kinds(findProblems([held(), dep("done", 130)], [], NOW, OPTS, never)) === "stalled:shop/part-2");
const heldText = findProblems([held(), dep("killed", 130)], alive, NOW, OPTS, never)[0]?.text ?? "";
check("waits on a closed one: says which, for how long, and that it has not moved", heldText.includes("[shop] part-2「登入」") && heldText.includes("part-1 已殺掉已經 2 小時 10 分鐘") && heldText.includes("使用者決定"), heldText);
check("closed long ago, but the waiting one moved since (its owner was told): timed from then", kinds(findProblems([held({ updated: ago(30) }), dep("done", 900)], [], NOW, OPTS, never)) === "");
check("waits on a closed one: off with stallMinutes null", kinds(findProblems([held(), dep("done", 900)], [], NOW, { ...OPTS, stallMinutes: null }, never)) === "");
check("waits on one in another project or not on the board: nothing", kinds(findProblems([held(), { ...dep("done", 900), project: "blog" }], [], NOW, OPTS, never)) === "");
const others = ["decision", "permission", "weather", undefined].map((reason, i) => req({ id: `b-${i}`, status: "blocked", updated: ago(900), ...(reason ? { blocked: { reason, waitsOn: "part-1", terminal: "w-x" } } : {}) }));
check("blocked for a decision, a permission, an unknown reason or none: as before, nothing", kinds(findProblems([...others, dep("done", 900)], [], NOW, OPTS, never)) === "");

// workerFinished reads SUMMARY.md's time against the board's last change
mkdirSync(`${T}/wt/.pi-task`, { recursive: true });
check("worker finished: no SUMMARY.md", !workerFinished(impl({ updated: ago(20) })));
writeFileSync(`${T}/wt/.pi-task/SUMMARY.md`, "狀態：完成\n");
const at = new Date(Date.parse(ago(30)));
utimesSync(`${T}/wt/.pi-task/SUMMARY.md`, at, at);
check("worker finished: SUMMARY.md older than the board's change does not count", !workerFinished(impl({ updated: ago(20) })));
check("worker finished: SUMMARY.md after the board's change", workerFinished(impl({ updated: ago(40) })));

// 4. reported once ---------------------------------------------------------------------------
const f1 = findProblems([req()], [], NOW, OPTS, never);
let round = newFindings(f1, {}, true);
check("once: first time reported", round.report.length === 1, show(round));
round = newFindings(f1, round.state, true);
check("once: same problem, same board: not again", round.report.length === 0, show(round));
const f2 = findProblems([req({ updated: ago(15) })], [], NOW, OPTS, never);
check("once: board changed and still gone: again", newFindings(f2, round.state, true).report.length === 1);
const cleared = newFindings([], round.state, true);
check("once: problem gone, forgotten", show(cleared.state) === "{}", show(cleared.state));
check("once: and reported when it comes back", newFindings(f1, cleared.state, true).report.length === 1);
const unknown = newFindings([], round.state, false);
check("once: hc ls failed, a gone finding is kept (not reported again later)", Object.keys(unknown.state).length === 1 && newFindings(f1, unknown.state, true).report.length === 0, show(unknown.state));

// 5. one round, as the dispatcher runs it ------------------------------------------------------
const stateFile = `${T}/state/watchdog-round.json`;
const hcLs = (terminals) => async (cmd, args) => (cmd === "hc" && args[0] === "ls" ? { code: 0, stdout: show({ terminals }) } : { code: 1, stdout: "" });
let out = await watchOnce([req(), req({ id: "second-one" })], hcLs([{ name: "w-other" }]), OPTS, NOW, stateFile);
check("round: a message for the dispatcher", out.startsWith('<atrium-watchdog count="2">') && out.includes("add-login") && out.includes("second-one"), out);
check("round: state kept", Object.keys(readWatchState(stateFile)).length === 2, show(readWatchState(stateFile)));
out = await watchOnce([req(), req({ id: "second-one" })], hcLs([{ name: "w-other" }]), OPTS, NOW, stateFile);
check("round: nothing new, no message", out === "", out);
out = await watchOnce([req()], async () => ({ code: 1, stdout: "" }), OPTS, NOW, stateFile);
check("round: not in herdr, no gone report and no error", out === "", out);

// 5b. everyone waits: idle ------------------------------------------------------------------------
const { idleNudge } = await import("../extensions/lib/watchdog.ts");
const IOPTS = { stallMinutes: 120, goneMinutes: 10, idleMinutes: 15 };
const later = (min) => new Date(NOW.getTime() + min * 60_000);
const team = (owner, worker, extra = []) => [{ name: "owner-shop", address: "t2", status: owner }, ...(worker ? [{ name: "w-add-login", address: "t3", status: worker }] : []), ...extra];
const implNow = req({ status: "implementing", worktree: "/wt/add-login", updated: ago(1) });
let idle = {};
const look = (terms, min, opts = IOPTS, r = implNow) => findProblems([r], terms, later(min), opts, () => true, idle);
check("idle: owner and worker both wait, first seen: remembered, nothing reported yet", kinds(look(team("idle", "done"), 0)) === "" && idle["shop/add-login"] === NOW.toISOString(), show(idle));
check("idle: still waiting but not long enough: nothing", kinds(look(team("idle", "done"), 14)) === "");
const found15 = look(team("idle", "done"), 15);
check("idle: waiting for idleMinutes: reported as idle, for the owner's terminal", kinds(found15) === "idle:shop/add-login" && found15[0].to === "t2" && found15[0].updated === NOW.toISOString(), show(found15));
check("idle: the text says who waits and for how long", found15[0].text.includes("負責人、worker - ") && found15[0].text.includes("都閒著 15 分鐘") && found15[0].text.includes("實作中"), found15[0].text);
check("idle: what the owner is told: look, go on or mark it blocked, no reply needed", idleNudge(found15[0]).startsWith("[看門狗] [shop] add-login") && idleNudge(found15[0]).includes("req_update") && idleNudge(found15[0]).includes("不用回覆"));
const found30 = look(team("idle", "done"), 30);
check("idle: twice as long: idle-still, for the dispatcher (no owner address)", kinds(found30) === "idle-still:shop/add-login" && found30[0].to === undefined && found30[0].text.includes("owner_dispatch"), show(found30));
check("idle: someone works again: forgotten", kinds(look(team("idle", "working"), 31)) === "" && show(idle) === "{}", show(idle));
check("idle: and counted anew when they all wait again", kinds(look(team("done", "idle"), 40)) === "" && kinds(look(team("done", "idle"), 54)) === "" && kinds(look(team("done", "idle"), 55)) === "idle:shop/add-login");
idle = {};
look(team("idle", "blocked"), 0);
check("idle: an agent at a permission dialog (blocked) is not idle: the person is told of that another way", kinds(look(team("idle", "blocked"), 60)) === "" && show(idle) === "{}");
check("idle: the owner works, the worker waits: not idle", kinds(look(team("working", "idle"), 60)) === "");
check("idle: a status herdr does not say (unknown) never counts as waiting", kinds(look(team("idle", undefined).concat([{ name: "w-add-login" }]), 60)) === "" && show(idle) === "{}");
look(team("idle", null), 0);
check("idle: only the owner runs and it waits: idle too (it ended its turn with nothing started)", kinds(look(team("idle", null), 15)) === "idle:shop/add-login" && !look(team("idle", null), 15)[0].text.includes("worker"));
idle = {};
look(team("idle", "idle", [{ name: "r-add-login", status: "working" }]), 0);
check("idle: its reviewer or verifier working counts as work", kinds(look(team("idle", "idle", [{ name: "r-add-login", status: "working" }]), 60)) === "" && kinds(look(team("idle", "idle", [{ name: "v-add-login", status: "working" }]), 60)) === "");
check("idle: another requirement's worker working does not", (look(team("idle", "idle", [{ name: "w-other", status: "working" }]), 0), kinds(look(team("idle", "idle", [{ name: "w-other", status: "working" }]), 15)) === "idle:shop/add-login"));
idle = {};
look(team("idle", "idle"), 0);
check("idle: idleMinutes null or left out: not looked for", kinds(look(team("idle", "idle"), 60, { ...IOPTS, idleMinutes: null })) === "" && kinds(findProblems([implNow], team("idle", "idle"), later(60), OPTS, () => true, {})) === "");
check("idle: without a place to remember (no idle state given): not looked for", kinds(findProblems([implNow], team("idle", "idle"), later(60), IOPTS, () => true)) === "");
idle = { "shop/add-login": ago(30) };
check("idle: an hc ls that failed keeps what was remembered", (findProblems([implNow], undefined, later(0), IOPTS, () => true, idle), idle["shop/add-login"] === ago(30)));
idle = { "shop/add-login": ago(300) };
check("idle: never counted from before the board last changed", kinds(look(team("idle", "idle"), 0)) === "" && idle["shop/add-login"] === implNow.updated, show(idle));
idle = {};
for (const status of ["plan_review", "blocked", "awaiting_prod", "done"]) look(team("idle", "idle"), 0, IOPTS, req({ status, worktree: "/wt/add-login" }));
check("idle: only requirements someone of the office should be working on (not one waiting for the person, blocked or closed)", show(idle) === "{}", show(idle));
idle = {};
check("idle: a task is not looked at", kinds(look(team("idle", "idle"), 0, IOPTS, req({ type: "task", status: "implementing" }))) === "" && show(idle) === "{}");
// stalled: the text knows whether someone still works
const old = req({ status: "implementing", worktree: "/wt/add-login", updated: ago(200) });
const stillWorking = findProblems([old], team("idle", "working"), NOW, IOPTS, never, {});
const nobody = findProblems([old], team("working", undefined).slice(0, 1).map((t) => ({ ...t, status: "blocked" })).concat([{ name: "w-add-login", status: "blocked" }]), NOW, IOPTS, never, {});
check("stalled: an agent still working: said so (it may just take long)", kinds(stillWorking) === "stalled:shop/add-login" && stillWorking[0].text.includes("還在工作中") && stillWorking[0].text.includes("/agents"), show(stillWorking));
check("stalled: nobody working: as before", kinds(nobody) === "stalled:shop/add-login" && nobody[0].text.includes("可能卡住了"), show(nobody));
// one round: the owner is told, not the dispatcher
const idleFile = `${T}/state/watchdog-idle-round.json`;
const stateFile2 = `${T}/state/watchdog-round2.json`;
const hcSent = [];
const hcWith = (terminals, sendCode = 0) => async (cmd, args) => {
	if (cmd === "hc" && args[0] === "ls") return { code: 0, stdout: show({ terminals }) };
	if (cmd === "hc" && args[0] === "send") return (hcSent.push(args), { code: sendCode, stdout: "" });
	return { code: 1, stdout: "" };
};
out = await watchOnce([implNow], hcWith(team("idle", "done")), IOPTS, later(0), stateFile2, idleFile);
check("round: first seen waiting: nothing sent, since when is on file", out === "" && hcSent.length === 0 && readWatchState(idleFile)["shop/add-login"] === NOW.toISOString(), show(readWatchState(idleFile)));
out = await watchOnce([implNow], hcWith(team("idle", "done")), IOPTS, later(15), stateFile2, idleFile);
check("round: idle for idleMinutes: the owner is told by hc send, the dispatcher gets no message", out === "" && hcSent.length === 1 && hcSent[0][1] === "t2" && hcSent[0][2].startsWith("[看門狗] [shop] add-login"), show([out, hcSent]));
out = await watchOnce([implNow], hcWith(team("idle", "done")), IOPTS, later(20), stateFile2, idleFile);
check("round: told once, not every minute", out === "" && hcSent.length === 1);
out = await watchOnce([implNow], hcWith(team("idle", "done")), IOPTS, later(30), stateFile2, idleFile);
check("round: still idle twice as long: now the dispatcher is told, the owner not again", out.startsWith('<atrium-watchdog count="1">') && out.includes("提醒過負責人也沒有動") && hcSent.length === 1, out);
out = await watchOnce([implNow], hcWith(team("working", "done")), IOPTS, later(31), stateFile2, idleFile);
check("round: work goes on: forgotten", out === "" && show(readWatchState(idleFile)) === "{}" && show(readWatchState(stateFile2)) === "{}");
await watchOnce([implNow], hcWith(team("idle", "done"), 1), IOPTS, later(40), stateFile2, idleFile);
out = await watchOnce([implNow], hcWith(team("idle", "done"), 1), IOPTS, later(55), stateFile2, idleFile);
check("round: the owner cannot be told (hc send fails): the dispatcher is told instead", hcSent.length === 2 && out.startsWith('<atrium-watchdog count="1">') && out.includes("都閒著 15 分鐘"), out);

// 6. settings --------------------------------------------------------------------------------
const cfg = (content, env = {}) => {
	const file = `${T}/cfg-${Math.random().toString(36).slice(2)}.json`;
	if (content !== undefined) writeFileSync(file, JSON.stringify(content));
	return loadConfig({ PI_ATRIUM_CONFIG: file, ...env });
};
const d = cfg(undefined);
check("settings: defaults 120 and 10", d.config.watchdog.stallMinutes === 120 && d.config.watchdog.goneMinutes === 10 && !d.error, show(d));
check("settings: idleMinutes defaults to 15", d.config.watchdog.idleMinutes === 15);
check("settings: idleMinutes from the file (null: off) and from the environment (none: off)", cfg({ watchdog: { idleMinutes: null } }).config.watchdog.idleMinutes === null && cfg({ watchdog: { idleMinutes: 5 } }).config.watchdog.idleMinutes === 5 && cfg({ watchdog: { idleMinutes: 5 } }, { PI_ATRIUM_IDLE_MINUTES: "none" }).config.watchdog.idleMinutes === null && cfg(undefined, { PI_ATRIUM_IDLE_MINUTES: "30" }).config.watchdog.idleMinutes === 30);
check("settings: a wrong idleMinutes is an error", !!cfg({ watchdog: { idleMinutes: 0 } }).error?.includes("watchdog.idleMinutes") && !!cfg(undefined, { PI_ATRIUM_IDLE_MINUTES: "soon" }).error?.includes("PI_ATRIUM_IDLE_MINUTES"));
const f = cfg({ watchdog: { stallMinutes: null, goneMinutes: 3 } });
check("settings: from the file, null turns stalls off", f.config.watchdog.stallMinutes === null && f.config.watchdog.goneMinutes === 3 && !f.error, show(f));
const e = cfg({ watchdog: { stallMinutes: 60 } }, { PI_ATRIUM_STALL_MINUTES: "none", PI_ATRIUM_GONE_MINUTES: "7" });
check("settings: the environment wins", e.config.watchdog.stallMinutes === null && e.config.watchdog.goneMinutes === 7 && !e.error, show(e));
const bad = cfg({ watchdog: { stallMinutes: 0 } });
check("settings: a wrong value is an error, the file left out", !!bad.error?.includes("watchdog.stallMinutes") && bad.config.watchdog.stallMinutes === 120, show(bad));
const unknownField = cfg({ watchdog: { every: 1 } });
check("settings: an unknown field is an error", !!unknownField.error?.includes("不認得"), show(unknownField));
const badEnv = cfg(undefined, { PI_ATRIUM_GONE_MINUTES: "soon" });
check("settings: a wrong variable is an error, left out", !!badEnv.error?.includes("PI_ATRIUM_GONE_MINUTES") && badEnv.config.watchdog.goneMinutes === 10, show(badEnv));

process.exit(failures ? 1 : 0);

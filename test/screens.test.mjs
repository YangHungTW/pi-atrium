// /board and /agents (extensions/screens.ts) on the list screen (lib/list-screen.ts): the list moves, wraps, pages and
// scrolls; enter opens an entry's content, escape goes back, then closes; lines fit the width. /board lists open
// requirements (the owner: its project's, no tasks) and opens the contract and reports; /agents lists pi-atrium's live
// agents (the owner: its requirements' and its researchers) and opens the terminal's last output.
// Runs alone (node --test test/screens.test.mjs): its own HOME and data, no inherited PI_ATRIUM_* or HC_*.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import "./no-real-remote.mjs";

const T = realpathSync(mkdtempSync(join(tmpdir(), "screens-")));
for (const k of Object.keys(process.env)) if (k.startsWith("PI_ATRIUM_") || k.startsWith("HC_")) delete process.env[k];
Object.assign(process.env, { HOME: `${T}/home`, PI_ATRIUM_DATA: `${T}/data` });
after(() => rmSync(T, { recursive: true, force: true }));

const { ListScreen } = await import("../extensions/lib/list-screen.ts");
const { agentEntries, boardEntries, reqDetail } = await import("../extensions/screens.ts");
const { visibleWidth } = await import("@earendil-works/pi-tui");

const screen = (entries, rows = 6) => {
	const s = { closed: false, renders: 0 };
	s.ui = new ListScreen("標題", entries, () => (s.closed = true), () => s.renders++, () => rows);
	return s;
};

test("the list: moves and wraps, pages, opens with enter, scrolls, escape back then closed; every line fits", async () => {
	const long = Array.from({ length: 30 }, (_, i) => `第 ${i + 1} 行`);
	const entries = Array.from({ length: 8 }, (_, i) => ({ label: `項目 ${i}`, hint: "實作中", open: () => (i === 6 ? long : ["\x1b[31m紅字\x1b[0m"]) }));
	const s = screen(entries);
	assert.deepEqual(s.ui.render(40), ["標題", "> 項目 0 實作中", "  項目 1 實作中", "  項目 2 實作中", "  項目 3 實作中", "↑↓ 選擇　enter 打開　esc 關閉"]);
	await s.ui.handle("up");
	assert.equal(s.ui.render(40)[4], "> 項目 7 實作中", "up from the first wraps to the last, and the list scrolls to it");
	await s.ui.handle("pageUp");
	await s.ui.handle("down");
	await s.ui.handle("confirm");
	assert.ok(s.ui.opened);
	// a page is the rows less the title, the footer and one line of context: 7 - 3 = 4, then down: 5
	assert.deepEqual(s.ui.render(40), ["項目 5", "紅字", "↑↓ 捲動　PgUp/PgDn 翻頁　esc 回清單"], "control sequences in the content are removed");
	await s.ui.handle("cancel");
	assert.ok(!s.ui.opened && !s.closed, "escape from an entry goes back to the list");
	await s.ui.handle("down");
	await s.ui.handle("confirm");
	assert.deepEqual(s.ui.render(40).slice(1, 3), ["第 1 行", "第 2 行"]);
	for (let i = 0; i < 20; i++) await s.ui.handle("pageDown");
	const end = s.ui.render(40);
	assert.equal(end.at(-2), "第 30 行", "scrolling stops at the end");
	assert.match(end.at(-1), /^27-30\/30　/);
	await s.ui.handle("cancel");
	await s.ui.handle("cancel");
	assert.ok(s.closed);
	assert.ok(s.renders > 0);
	const narrow = screen([{ label: "很長的標題".repeat(20), hint: "等你核准" }]).ui.render(12);
	assert.ok(narrow.every((l) => visibleWidth(l) <= 12), JSON.stringify(narrow));
});

test("the list: an entry that fails to open says so; nothing to list says so; an entry without content does nothing", async () => {
	const s = screen([{ label: "a", open: () => Promise.reject(new Error("沒有 hc")) }, { label: "b" }]);
	await s.ui.handle("confirm");
	assert.equal(s.ui.render(40)[1], "讀不到：沒有 hc");
	await s.ui.handle("cancel");
	await s.ui.handle("down");
	await s.ui.handle("confirm");
	assert.ok(!s.ui.opened);
	assert.equal(screen([]).ui.render(40)[1], "（沒有東西）");
});

const req = (id, extra = {}) => ({ id, project: "shop", title: `T ${id}`, status: "implementing", updated: "2026-12-16T00:00:00Z", history: [], ...extra });

test("/board: open requirements only; the owner sees its project's without tasks, the dispatcher all, labeled; enter shows the contract and reports", async () => {
	const shop = `${T}/shop`;
	const wt = `${T}/wt/req-a`;
	mkdirSync(`${shop}/.pi-task/req/20261216-a`, { recursive: true });
	mkdirSync(`${wt}/.pi-task`, { recursive: true });
	writeFileSync(`${shop}/.pi-task/req/20261216-a/REQ.md`, "# 合約\n完成定義\n");
	writeFileSync(`${wt}/.pi-task/SUMMARY.md`, "做完了購物車\n");
	const reqs = [
		req("20261216-a", { worktree: wt }),
		req("20261216-b", { status: "done" }),
		req("20261216-c", { project: "blog" }),
		req("20261216-t", { project: "_tasks", type: "task" }),
	];
	const owner = boardEntries(reqs, "shop", () => shop);
	assert.deepEqual(owner.map((e) => e.label), ["20261216-a　T 20261216-a"]);
	const all = boardEntries(reqs, undefined, () => undefined);
	assert.deepEqual(all.map((e) => e.label), ["[shop] 20261216-a　T 20261216-a", "[blog] 20261216-c　T 20261216-c", "[任務] 20261216-t　T 20261216-t"]);
	const detail = await owner[0].open();
	assert.ok(detail.includes("── REQ.md（合約） ──") && detail.includes("完成定義") && detail.includes("── SUMMARY.md ──") && detail.includes("做完了購物車"), detail.join("\n"));
	assert.ok(!detail.includes("── REVIEW.md ──"), "a report not written yet is left out");
	assert.equal(reqDetail(req("x"), undefined).at(-1), "還沒有合約或報告。");
});

test("/agents: pi-atrium's live agents (office prefix stripped, not the dispatcher); the owner only its own; enter reads the terminal", async () => {
	const ls = [
		{ address: "t1", name: "w-20261216-a", state: "live", status: "working", cwd: `${T}/wt/req-a` },
		{ address: "t2", name: "r-20261216-c", state: "live", status: "idle", cwd: `${T}/wt/req-c` },
		{ address: "t3", name: "q-20261216-scope", state: "live", status: "blocked", cwd: `${T}/shop` },
		{ address: "t4", name: "q-20261216-other", state: "live", status: "idle", cwd: `${T}/blog` },
		{ address: "t5", name: "dispatcher", state: "live", status: "idle", cwd: T },
		{ address: "t6", name: "w-20261216-old", state: "exited", status: "done", cwd: T },
		{ address: "t7", name: "zsh", state: "live", status: "idle", cwd: T },
	];
	const read = async (address) => [`output of ${address}`];
	const all = agentEntries(ls, { "w-20261216-a": "Mina" }, read, undefined, "");
	assert.deepEqual(
		all.map((e) => e.address ?? e.label.match(/\((t\d)\)$/)[1]),
		["t1", "t2", "t3", "t4"],
	);
	assert.ok(all[0].label.includes("Mina"), all[0].label);
	assert.deepEqual(all.map((e) => e.hint), ["工作中", "待命", "等你核准（/asks）", "待命"]);
	const mine = agentEntries(ls, {}, read, { ids: new Set(["20261216-a"]), main: `${T}/shop` }, "");
	assert.deepEqual(mine.map((e) => e.label.match(/\((t\d)\)$/)[1]), ["t1", "t3"]);
	assert.deepEqual(await mine[0].open(), ["output of t1"]);
	// another office's terminals are not ours
	assert.deepEqual(agentEntries(ls, {}, read, undefined, "home-").length, 0);
});

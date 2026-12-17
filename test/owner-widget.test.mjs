// The owner's widget (lib/owner-widget.ts, extensions/role-views.ts): its project's open requirements (not tasks,
// not closed ones, not another project's) with their stage and running agents (brief labels, herdr's status in words),
// at most MAX_REQS and the rest counted, then researchers running in its main checkout; nothing open: no lines.
// The extension only for the owner, only with a UI. Runs alone (node --test test/owner-widget.test.mjs): no
// inherited PI_ATRIUM_* or HC_*.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import "./no-real-remote.mjs";

const T = realpathSync(mkdtempSync(join(tmpdir(), "owner-widget-")));
for (const k of Object.keys(process.env)) if (k.startsWith("PI_ATRIUM_") || k.startsWith("HC_")) delete process.env[k];
Object.assign(process.env, { HOME: `${T}/home`, PI_ATRIUM_DATA: `${T}/data` });
after(() => rmSync(T, { recursive: true, force: true }));

const { MAX_REQS, ownerWidgetLines, statusWord } = await import("../extensions/lib/owner-widget.ts");
const { agentName } = await import("../extensions/lib/common.ts");

const req = (id, status, extra = {}) => ({ id, project: "shop", title: `Title ${id}`, status, updated: "2026-12-16T00:00:00Z", ...extra });
const live = (address, name, status, cwd) => ({ address, name, state: "live", status, ...(cwd ? { cwd } : {}) });

test("ownerWidgetLines: open requirements with their stage and running agents; tasks, closed and other projects' left out", () => {
	const reqs = [
		req("20261216-cart", "implementing"),
		req("20261216-pay", "verifying"),
		req("20261216-old", "done"),
		req("20261216-t", "doing", { type: "task" }),
		req("20261216-blog", "implementing", { project: "blog" }),
	];
	const terms = [
		live("t3", "w-20261216-cart", "working"),
		live("t4", "r-20261216-cart", "blocked"),
		{ address: "t5", name: "v-20261216-cart", state: "finished" },
		live("t6", "w-20261216-pay", "idle"),
		live("t7", "w-20261216-old", "working"),
		live("t8", "q-20261216-scope", "working", "/p/shop"),
		live("t9", "q-20261216-elsewhere", "working", "/p/blog"),
	];
	const reg = { "w-20261216-cart": "Mina", "q-20261216-scope": "Bo" };
	assert.deepEqual(ownerWidgetLines("shop", reqs, terms, reg, "/p/shop", ""), [
		"進行中的需求：2 個",
		"● 20261216-cart　Title 20261216-cart · 實作中",
		"   worker - Mina 工作中　reviewer 等你核准（/asks）",
		"● 20261216-pay　Title 20261216-pay · 驗證中（檢查 / review）",
		"   worker 待命",
		"研究員：researcher - Bo · scope 工作中",
	]);
});

test("ownerWidgetLines: no agent running says so; nothing open and no researcher: no lines; past MAX_REQS the rest are counted", () => {
	assert.deepEqual(ownerWidgetLines("shop", [req("20261216-a", "planning")], [], {}, "/p/shop", ""), ["進行中的需求：1 個", "● 20261216-a　Title 20261216-a · 規劃中", "   沒有 agent 在跑"]);
	assert.deepEqual(ownerWidgetLines("shop", [req("20261216-a", "done")], [], {}, "/p/shop", ""), []);
	const many = Array.from({ length: MAX_REQS + 3 }, (_, i) => req(`20261216-r${i}`, "implementing"));
	const lines = ownerWidgetLines("shop", many, [], {}, "/p/shop", "");
	assert.equal(lines.filter((l) => l.startsWith("● ")).length, MAX_REQS);
	assert.equal(lines.at(-1), "…還有 3 個（board 工具看全部）");
	// a researcher alone still shows
	assert.deepEqual(ownerWidgetLines("shop", [], [live("t8", "q-20261216-x", "idle", "/p/shop")], {}, "/p/shop", ""), ["進行中的需求：0 個", "研究員：researcher · x 待命"]);
});

test("ownerWidgetLines: agents found by their herdr names (a long one cut with a hash, an office prefix)", () => {
	const id = "20261216-a-very-long-requirement-name";
	const terms = [live("t3", agentName(`w-${id}`), "working")];
	assert.deepEqual(ownerWidgetLines("shop", [req(id, "implementing")], terms, {}, "/p/shop", "").slice(-1), ["   worker 工作中"]);
	process.env.PI_ATRIUM_OFFICE = "o1";
	try {
		const office = [live("t3", "o1-w-20261216-cart", "working"), live("t4", "w-20261216-cart", "working")];
		assert.deepEqual(ownerWidgetLines("shop", [req("20261216-cart", "implementing")], office, {}, "/p/shop").slice(-1), ["   worker 工作中"]);
	} finally {
		delete process.env.PI_ATRIUM_OFFICE;
	}
});

test("statusWord: herdr's status in the owner's words", () => {
	assert.equal(statusWord("working"), "工作中");
	assert.equal(statusWord("blocked"), "等你核准（/asks）");
	assert.equal(statusWord("idle"), "待命");
	assert.equal(statusWord("done"), "待命");
	assert.equal(statusWord(undefined), "執行中");
});

test("the extension (role-views.ts) for the owner: not solo; sets the widget, title and footer status from the board on session start, clears it when nothing is open; no UI: nothing", async () => {
	const { default: roleViews, WIDGET_KEY, STATUS_KEY } = await import("../extensions/role-views.ts");
	const reg = (role) => {
		process.env.PI_ATRIUM_ROLE = role;
		process.env.PI_ATRIUM_VIEW_MS = "0";
		const on = {};
		roleViews({ on: (e, fn) => (on[e] = fn), exec: async () => ({ code: 1, stdout: "", stderr: "" }) });
		return on;
	};
	assert.deepEqual(Object.keys(reg("solo")), []);
	const on = reg("owner");
	const shop = join(T, "shop");
	const set = [];
	const titles = [];
	const statuses = [];
	const ctx = (hasUI = true) => ({
		cwd: shop,
		hasUI,
		getContextUsage: () => ({ tokens: 42_000 }),
		ui: { setWidget: (k, v) => set.push([k, v]), setTitle: (t) => titles.push(t), setStatus: (k, v) => statuses.push([k, v]) },
	});
	await on.session_start({}, ctx());
	assert.deepEqual(set, [[WIDGET_KEY, undefined]]);
	mkdirSync(`${T}/data/board/shop`, { recursive: true });
	writeFileSync(`${T}/data/board/shop/20261216-cart.json`, JSON.stringify(req("20261216-cart", "implementing")));
	await on.agent_settled({}, ctx());
	assert.deepEqual(set[1], [WIDGET_KEY, ["進行中的需求：1 個", "● 20261216-cart　Title 20261216-cart · 實作中", "   沒有 agent 在跑"]]);
	// the title and the footer status say the same, with the context against the compact limit (default 80000)
	assert.deepEqual(titles, ["負責人 · shop", "負責人 · shop · 1 進行中"]);
	assert.deepEqual(statuses.at(-1), [STATUS_KEY, "1 個需求進行中 · context 42k／壓縮門檻 80k"]);
	// nothing changed: nothing set again
	await on.agent_settled({}, ctx());
	assert.equal(set.length, 2);
	await on.agent_settled({}, ctx(false));
	assert.equal(set.length, 2);
	// a ctx left stale by a replaced or reloaded session throws on use: the refresh does not, and sets nothing
	const stale = { get hasUI() { throw new Error("This extension ctx is stale"); } };
	await assert.doesNotReject(on.agent_settled({}, stale));
	assert.equal(set.length, 2);
	on.session_shutdown?.();
	delete process.env.PI_ATRIUM_ROLE;
});

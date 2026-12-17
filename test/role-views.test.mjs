// What each agent shows of its work (lib/role-views.ts, extensions/role-views.ts): the dispatcher what waits for the
// person (permission asks first, pointing at /asks; each group counted, its first items listed); a worker, reviewer or
// verifier its requirement's definition of done marked by the last acceptance; a researcher its question; terminal
// titles; the owner's footer status. The extension for the dispatcher, a worker in its worktree and a researcher.
// Runs alone (node --test test/role-views.test.mjs): its own HOME and data, no inherited PI_ATRIUM_* or HC_*.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import "./no-real-remote.mjs";

const T = realpathSync(mkdtempSync(join(tmpdir(), "role-views-")));
for (const k of Object.keys(process.env)) if (k.startsWith("PI_ATRIUM_") || k.startsWith("HC_")) delete process.env[k];
Object.assign(process.env, { HOME: `${T}/home`, PI_ATRIUM_DATA: `${T}/data`, PI_ATRIUM_VIEW_MS: "0" });
after(() => rmSync(T, { recursive: true, force: true }));

const { MAX_ITEMS, cut, dispatcherWidgetLines, ownerStatus, reqWidgetLines, researchWidgetLines, titleText, waitingCount } = await import("../extensions/lib/role-views.ts");
const { PERMISSION } = await import("../extensions/lib/ask-view.ts");

const item = (id, title, detail = "", project = "shop") => ({ project, id, title, detail });

test("dispatcherWidgetLines: permission asks first with /asks, then each group with its count and first items; nothing waiting: no lines", () => {
	const perm = { kind: "question", confirmKind: PERMISSION, project: "shop", id: "20261216-cart", title: "rm -r · worker - Mina (t3)" };
	const status = {
		awaiting: { count: 2, limit: null, items: [perm, { kind: "verify", project: "shop", id: "20261216-pay" }] },
		attention: [
			{ kind: "question", items: [item("20261216-cart", "rm -r · worker - Mina (t3)")] },
			{ kind: "verify", items: [item("20261216-pay", "付款", "PR #4"), ...Array.from({ length: MAX_ITEMS + 1 }, (_, i) => item(`20261216-v${i}`, `V${i}`))] },
			{ kind: "accept", items: [item("20261216-t", "整理", "", "_tasks")] },
		],
	};
	assert.deepEqual(dispatcherWidgetLines(status), [
		"■ 等你核准的權限（1）：輸入 /asks 回答",
		"  • [shop] rm -r · worker - Mina (t3)",
		`■ 等你驗證的 PR（${MAX_ITEMS + 2}）`,
		"  • [shop] 20261216-pay　付款：PR #4",
		"  • [shop] 20261216-v0　V0",
		"  • [shop] 20261216-v1　V1",
		"  …還有 2 個",
		"■ 等你確認收下的任務（1）",
		"  • 20261216-t　整理",
	]);
	assert.equal(waitingCount(status), MAX_ITEMS + 4);
	// without the /asks manager, it is not named
	assert.equal(dispatcherWidgetLines(status, false)[0], "■ 等你核准的權限（1）");
	assert.deepEqual(dispatcherWidgetLines({ awaiting: { count: 0, limit: null, items: [] }, attention: [] }), []);
});

test("reqWidgetLines: the definition of done marked by the last acceptance round; no contract says so", () => {
	const r = { id: "20261216-cart", title: "購物車", spec: { done: ["加入商品", "結帳按鈕", "空車提示"] } };
	assert.deepEqual(reqWidgetLines(r), ["需求 20261216-cart　購物車", "完成定義：", "  □ 1. 加入商品", "  □ 2. 結帳按鈕", "  □ 3. 空車提示"]);
	const failed = { ...r, acceptanceFails: 2, acceptance: { verdict: "fail", round: 2, items: [{ done: 1, pass: true }, { done: 2, pass: false }] } };
	assert.deepEqual(reqWidgetLines(failed), ["需求 20261216-cart　購物車", "驗收第 2 輪沒過（連續 2 輪）：✗ 的要修", "完成定義：", "  ✓ 1. 加入商品", "  ✗ 2. 結帳按鈕", "  □ 3. 空車提示"]);
	assert.equal(reqWidgetLines({ ...r, acceptance: { verdict: "pass", round: 3, items: [] } })[1], "驗收第 3 輪：通過");
	assert.deepEqual(reqWidgetLines({ id: "x", title: "X" }), ["需求 x　X", "還沒有合約（完成定義）"]);
});

test("researchWidgetLines, cut, titleText, ownerStatus", () => {
	assert.deepEqual(researchWidgetLines("20261216-scope", "第一行\n\n第二行\n第三行\n第四行"), ["研究 20261216-scope 的問題：", "  第一行", "  第二行", "  第三行", "  …"]);
	assert.deepEqual(researchWidgetLines("x", undefined), ["研究 x"]);
	assert.equal(cut("a".repeat(150)).length, 100);
	assert.equal(cut("a  b\nc"), "a b c");
	assert.equal(titleText("owner", "shop", "2 進行中"), "負責人 · shop · 2 進行中");
	assert.equal(titleText("dispatcher"), "總管");
	assert.equal(titleText("verifier", "20261216-cart"), "驗收員 · 20261216-cart");
	assert.equal(ownerStatus(2, 1, 61_400, 80_000), "2 個需求進行中 · 1 個等你核准 · context 61k／壓縮門檻 80k");
	assert.equal(ownerStatus(0, 0, null, 80_000), "0 個需求進行中");
	assert.equal(ownerStatus(1, 0, 5000, null), "1 個需求進行中");
});

/** The extension for one role in `cwd`; returns what it set. */
async function viewOf(role, cwd, env = {}) {
	const { default: roleViews, WIDGET_KEY } = await import("../extensions/role-views.ts");
	Object.assign(process.env, { PI_ATRIUM_ROLE: role, ...env });
	const on = {};
	roleViews({ on: (e, fn) => (on[e] = fn), exec: async () => ({ code: 1, stdout: "", stderr: "" }) });
	const got = { widget: [], title: [], status: [] };
	await on.session_start({}, {
		cwd,
		hasUI: true,
		getContextUsage: () => undefined,
		ui: { setWidget: (k, v) => k === WIDGET_KEY && got.widget.push(v), setTitle: (t) => got.title.push(t), setStatus: (k, v) => got.status.push([k, v]) },
	});
	on.session_shutdown?.();
	for (const k of ["PI_ATRIUM_ROLE", ...Object.keys(env)]) delete process.env[k];
	return got;
}

const git = (cwd, ...args) => execFileSync("git", args, { cwd, stdio: "pipe" });

test("the extension: a worker in its worktree shows its requirement's contract; a researcher its question; the dispatcher what waits", async () => {
	const shop = `${T}/projects/shop`;
	mkdirSync(shop, { recursive: true });
	git(shop, "init", "-q", "-b", "main");
	git(shop, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "init");
	git(shop, "worktree", "add", "-q", "-b", "req/20261216-cart", `${T}/wt/req-20261216-cart`);
	mkdirSync(`${T}/data/board/shop`, { recursive: true });
	writeFileSync(
		`${T}/data/board/shop/20261216-cart.json`,
		JSON.stringify({ id: "20261216-cart", project: "shop", title: "購物車", status: "implementing", updated: "2026-12-16T00:00:00Z", worktree: `${T}/wt/req-20261216-cart`, spec: { done: ["加入商品"] } }),
	);
	const w = await viewOf("worker", `${T}/wt/req-20261216-cart`);
	assert.deepEqual(w.widget, [["需求 20261216-cart　購物車", "完成定義：", "  □ 1. 加入商品"]]);
	assert.deepEqual(w.title, ["worker · 20261216-cart"]);
	assert.deepEqual(w.status, [], "only the owner sets a footer status");

	mkdirSync(`${shop}/.pi-task/research/20261216-scope`, { recursive: true });
	writeFileSync(`${shop}/.pi-task/research/20261216-scope/QUESTION.md`, "購物車改動會影響哪些檔案？\n");
	const q = await viewOf("researcher", shop, { PI_ATRIUM_RESEARCH_ID: "20261216-scope" });
	assert.deepEqual(q.widget, [["研究 20261216-scope 的問題：", "  購物車改動會影響哪些檔案？"]]);
	assert.deepEqual(q.title, ["研究員 · 20261216-scope"]);

	const d = await viewOf("dispatcher", `${T}/home`);
	assert.deepEqual(d.widget, [undefined], "nothing waits: no widget");
	assert.deepEqual(d.title, ["總管"]);
});

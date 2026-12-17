// pi-atrium's tool calls in the transcript (lib/tool-views.ts, extensions/tool-views.ts): every tool pi-atrium
// registers is drawn, nothing else; the call line names what it is about; the result shows its first lines and says how
// many are hidden, the whole when expanded; verify_report shows ✓ / ✗ per item; a tool's own renderer is kept.
// Runs alone (node --test test/tool-views.test.mjs).
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import "./no-real-remote.mjs";

const { ATRIUM_TOOLS, COLLAPSED, brief, callSummary, resultView } = await import("../extensions/lib/tool-views.ts");

test("ATRIUM_TOOLS is exactly the tools pi-atrium's extensions register", () => {
	const registered = new Set();
	for (const f of readdirSync(new URL("../extensions/", import.meta.url)).filter((f) => f.endsWith(".ts"))) {
		const src = readFileSync(new URL(`../extensions/${f}`, import.meta.url), "utf8");
		for (const m of src.matchAll(/registerTool\(\{\s*name: "([a-z_]+)"/g)) registered.add(m[1]);
	}
	assert.ok(registered.size > 20, `found ${registered.size}`);
	assert.deepEqual([...ATRIUM_TOOLS].sort(), [...registered].sort());
});

test("callSummary: who a message goes to, which requirement and where it moves, the verdict and how many items hold", () => {
	assert.equal(callSummary("agent_send", { name: "q-20261216-scope", text: "也看一下\n退款" }), "→ q-20261216-scope：也看一下 退款");
	assert.equal(callSummary("owner_dispatch", { project: "shop", request: "x".repeat(100) }), `→ shop：${"x".repeat(59)}…`);
	assert.equal(callSummary("req_update", { id: "20261216-cart", status: "implementing", note: "開工" }), "20261216-cart → implementing （開工）");
	assert.equal(callSummary("verify_report", { verdict: "fail", items: [{ pass: true }, { pass: false }, { pass: true }] }), "沒過，2/3 條成立");
	assert.equal(callSummary("verify_report", { verdict: "pass", items: [] }), "通過");
	assert.equal(callSummary("worker_start", { id: "20261216-cart", tier: "fast", brief: "…" }), "20261216-cart （fast）");
	assert.equal(callSummary("open_pr", { id: "20261216-cart", env: "prod" }), "20261216-cart → prod");
	assert.equal(callSummary("research_start", { id: "20261216-scope", question: "哪些檔案？" }), "20261216-scope：哪些檔案？");
	assert.equal(callSummary("owner_report", { kind: "done", text: "做完了" }), "done：做完了");
	assert.equal(callSummary("stage_approve", { project: "shop", id: "20261216-cart" }), "shop 20261216-cart");
	assert.equal(callSummary("run_gate", { req: "20261216-cart", force: true }), "20261216-cart （重跑）");
	assert.equal(callSummary("projects_list", {}), "");
	assert.equal(callSummary("agent_send", undefined), "→ ?", "args still streaming in");
	assert.equal(brief("a  b\n\tc"), "a b c");
});

test("resultView: the first lines and how many are hidden; all when expanded; errors and refusals stand out; verify_report per item", () => {
	const text = "\n第一行\n第二行\n第三行\n第四行\n第五行\n";
	assert.deepEqual(resultView("board", {}, text, false, false), { lines: ["第一行", "第二行", "第三行"], tone: "muted", hidden: 5 - COLLAPSED });
	assert.deepEqual(resultView("board", {}, text, false, true).lines.length, 5);
	assert.equal(resultView("board", {}, text, true, false).tone, "error");
	assert.equal(resultView("open_pr", {}, "✗ 還沒驗收", false, false).tone, "warning");
	const items = [
		{ done: 1, pass: true, how: "跑了 npm test", evidence: [] },
		{ done: 2, pass: false, how: "點了結帳按鈕", evidence: [] },
	];
	assert.deepEqual(resultView("verify_report", { verdict: "fail", items }, "已記錄", false, false), { lines: ["✓ 1. 跑了 npm test", "✗ 2. 點了結帳按鈕"], tone: "warning", hidden: 0 });
	assert.equal(resultView("verify_report", { verdict: "pass", items }, "已記錄", false, false).tone, "success");
	assert.deepEqual(resultView("verify_report", { verdict: "pass", items }, "已記錄", false, true).lines, ["已記錄"], "expanded: the tool's own text");
});

test("the extension: draws pi-atrium's tools only, keeps a tool's own renderer, renders a call and a result", async () => {
	const { default: toolViews } = await import("../extensions/tool-views.ts");
	let resolver;
	toolViews({ registerToolRenderer: (r) => (resolver = r) });
	assert.equal(resolver("bash", () => undefined), undefined, "not ours: pi's own");
	const ownCall = () => "mine";
	assert.equal(resolver("board", () => ({ renderCall: ownCall })).renderCall, ownCall, "a tool's own renderer is kept");
	const r = resolver("agent_send", () => undefined);
	const theme = { fg: (_c, s) => s, bold: (s) => s };
	assert.deepEqual(r.renderCall({ name: "w-1", text: "hi" }, theme, {}).render(80).map((l) => l.trimEnd()), ["agent_send → w-1：hi"]);
	const ctx = { args: { name: "w-1" }, isError: false, keyText: () => "ctrl+o" };
	const out = r.renderResult({ content: [{ type: "text", text: "1\n2\n3\n4" }] }, { expanded: false, isPartial: false }, theme, ctx).render(80).map((l) => l.trimEnd());
	assert.deepEqual(out, ["1", "2", "3", "…還有 1 行（ctrl+o）"]);
});

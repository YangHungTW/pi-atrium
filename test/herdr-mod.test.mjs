// The pi-atrium mod's logic (herdr-mods/pi-atrium/lib.js): what it lists from `pi-atrium status`, the Dock badge,
// where the dispatcher is and how the layout's pin line is rewritten. The view itself (main.js) needs the Herdr App:
// `herdr-app check ~/.config/herdr-app/mods/pi-atrium` loads and renders it.
import "./no-real-remote.mjs";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
	activeByProject, agentLabels, agentTree, askText, dispatcherLabel, paneRenames, targetLabel, groupAgents, markExited, projectOf, reqSpaceAction, within, worktreeSpace, dispatcherSpaceRename, dispatcherSpaceStep, DISPATCHER_SPACE_NAME, isAgentName, kindLabel, statusWord, topStatus, askTerminal, badgeText, diffMode, diffRows, lineSpan, selectedRows, dispatcherAddress, findTerminal, needsYou, parseChanges, pinnedAddress, pinText, pinVisible, unpinText,
} from "../herdr-mods/pi-atrium/lib.js";

const LAYOUT = readFileSync(fileURLToPath(new URL("../herdr-layouts/pi-atrium.json", import.meta.url)), "utf8");

const status = {
	protocol: 1,
	awaiting: {
		count: 3,
		items: [
			{ project: "shop", id: "add-cart", kind: "verify", title: "購物車", env: "staging", url: "https://github.com/acme/shop/pull/12" },
			{
				project: "shop", id: "add-cart", kind: "question", title: "開 prod PR", askId: "ask-1", confirmKind: "open_pr",
				question: { title: "開 prod PR", detail: "shop add-cart" },
			},
			{
				project: "shop", id: "add-cart", kind: "question", title: "需要確認：刪除與覆寫（w-add-cart t1n）", askId: "ask-2", confirmKind: "permission",
				question: { title: "x", detail: "w-add-cart（worker，終端 t1n）　規則 rm-rf　位置 /w\nrm -rf build\n&& ls" },
			},
		],
	},
	attention: [
		{ kind: "verify", items: [{ project: "shop", id: "add-cart", title: "購物車", detail: "" }] },
		{ kind: "question", items: [{ project: "shop", id: "add-cart", title: "開 prod PR", detail: "" }] },
		{ kind: "blocked", items: [{ project: "blog", id: "rss", title: "RSS", detail: "〔要你決定〕拆成兩個？" }] },
		{ kind: "overdue_experiment", items: [{ project: "_tasks", id: "t-1", title: "試試", detail: "" }] },
	],
	requirements: [
		{ project: "shop", id: "add-cart", title: "購物車", status: "in_pr", statusLabel: "PR 階段", open: true, owner: "owner-shop", index: 0, total: 2, stage: { name: "開 prod PR" } },
		{ project: "_tasks", id: "t-1", title: "試試", status: "implementing", statusLabel: "實作中", open: true, owner: null, index: null, total: 0, stage: null },
		{ project: "blog", id: "rss", title: "RSS", status: "blocked", statusLabel: "卡住", open: true, owner: "t1k", index: 1, total: 3, stage: { name: "驗證" } },
		{ project: "blog", id: "old", title: "舊的", status: "done", open: false },
	],
};

test("needsYou: a waiting dialog first, then questions, PRs, the rest; each kind with what it needs to act", () => {
	const n = needsYou(status);
	assert.deepEqual(n.map((x) => x.kind), ["permission", "question", "verify", "blocked", "overdue_experiment"]);
	const [perm, q, verify, blocked, overdue] = n;
	assert.equal(perm.title, "刪除與覆寫（w-add-cart t1n）");
	assert.equal(perm.terminal, "t1n");
	assert.equal(perm.command, "rm -rf build\n&& ls");
	assert.equal(q.toDispatcher, true);
	assert.equal(verify.url, "https://github.com/acme/shop/pull/12");
	assert.equal(verify.where, "shop / add-cart · staging");
	assert.equal(blocked.detail, "〔要你決定〕拆成兩個？");
	assert.equal(overdue.where, "Task t-1");
	assert.equal(badgeText(status), "5");
	assert.equal(badgeText({ awaiting: { items: [] }, attention: [] }), null);
	assert.deepEqual(needsYou(null), []);
	// a kind this panel does not know is still listed, by its own name
	assert.deepEqual(needsYou({ attention: [{ kind: "land", items: [{ project: "a", id: "b", title: "T" }] }] }).map((x) => x.kind), ["land"]);
});

test("askTerminal: only the first line's 終端, never a word in the command", () => {
	assert.equal(askTerminal("x（worker，終端 t1n）　規則 r"), "t1n");
	assert.equal(askTerminal("x（worker）\necho 終端 t9"), null);
	assert.equal(askTerminal(undefined), null);
	// as written since display names: the id in parentheses after the name, before the rule
	assert.equal(askTerminal("worker - Mina · add-cart (t3p)　規則 rm-rf　位置 /w\nrm x"), "t3p");
	assert.equal(askTerminal("owner (w1:p7)　規則 sudo　位置 /w"), "w1:p7");
	assert.equal(askTerminal("worker - Mina · add-cart　規則 rm-rf　位置 /w (t9)"), null);
	assert.equal(askTerminal("worker　規則 r\necho (t9)　規則 x"), null);
});

test("agentLabels: pi-atrium's agents by address, named from the register the messages use; others left out", () => {
	const reqs = [{ project: "shop", id: "20261201-add-cart", open: true, worktree: "/wt/a" }];
	const reg = { dispatcher: "Kai", "owner-shop": "Ada", "w-20261201-add-cart": "Mina K", "w-20261201-a-very-long-requirement-name": "Bea" };
	const terms = [
		{ address: "t1", name: null },
		{ address: "t2", name: "o7-owner-shop" },
		{ address: "t3", name: "o7-w-20261201-add-cart" },
		{ address: "t4", name: "zsh" },
		{ address: "t5", name: "o7-admin-20261202-disk" },
	];
	const l = agentLabels(terms, reg, { dispatcher: "t1", office: "o7-" });
	assert.deepEqual([...l.keys()], ["t1", "t2", "t3", "t5"]);
	assert.deepEqual([l.get("t1"), l.get("t2"), l.get("t3")], ["dispatcher - Kai (t1)", "owner - Ada · shop (t2)", "worker - Mina K · add-cart (t3)"]);
	// not in the register yet: the role and what it works on
	assert.equal(l.get("t5"), "admin · disk (t5)");
	// each by its own entry: the other terminals change nothing
	assert.equal(agentLabels([terms[2]], reg, { office: "o7-" }).get("t3"), l.get("t3"));
	// a name past 32 characters, cut with a hash, is still found by its entry
	const cut = agentLabels([{ address: "t9", name: "w-20261201-a-very-long-0123abcd" }], reg);
	assert.equal(cut.get("t9"), "worker - Bea · a-very-long-requirement-name (t9)");
	// the tree shows them (the admin under the dispatcher); without a label, the role word as before
	const g = groupAgents({ agents: terms.map((t) => ({ address: t.address })), names: new Map(terms.map((t) => [t.address, t.name])), reqs, dispatcher: "t1", office: "o7-" });
	assert.deepEqual(agentTree(g, new Set(), l).filter((r) => r.agent).map((r) => r.label), [l.get("t1"), l.get("t5"), l.get("t2"), l.get("t3"), null]);
	assert.deepEqual(agentTree(g).filter((r) => r.agent).map((r) => r.label), ["Dispatcher", null, "Owner", "Worker", null]);
	// the pinned dispatcher's heading and Changes' ask list
	assert.equal(dispatcherLabel(Object.fromEntries(l)), l.get("t1"));
	assert.equal(dispatcherLabel(undefined), "Dispatcher");
	assert.equal(targetLabel({ address: "t3" }, "w-x", Object.fromEntries(l)), l.get("t3"));
	assert.equal(targetLabel({ address: "t4", pane_name: "mine" }, null, Object.fromEntries(l)), "mine");
	assert.equal(targetLabel({ address: "toString", app: "pi", tab_name: "x" }, null, {}), "pi · x");
});

test("paneRenames: an agent's pane nobody named, or still named by the panel; never one someone named or cleared", () => {
	const labels = new Map([["t1", "worker - Mina · x (t1)"], ["t2", "owner - Ada · shop (t2)"], ["t3", "reviewer - Bo · x (t3)"], ["t4", "verifier - Cy · x (t4)"]]);
	const panes = [
		{ pane: "p1", terminal: "t1", name: null },
		{ pane: "p2", terminal: "t2", name: "my owner" },
		{ pane: "p3", terminal: "t3", name: "reviewer - Bo · old (t3)" },
		{ pane: "p4", terminal: "t4", name: null },
		{ pane: "p5", terminal: "t5", name: null },
		{ pane: "p6", terminal: null, mod: "atrium", name: null },
		{ pane: "p7", terminal: "t1", name: "worker - Mina · x (t1)" },
	];
	const ours = new Map([["p3", "reviewer - Bo · old (t3)"], ["p4", "verifier - Cy · x (t4)"]]);
	assert.deepEqual(paneRenames(panes, labels, ours), [
		{ pane: "p1", name: "worker - Mina · x (t1)" },
		{ pane: "p3", name: "reviewer - Bo · x (t3)" },
	]);
	assert.deepEqual(paneRenames(panes, new Map()), []);
});

test("activeByProject: open ones only, projects by name with tasks last, progress counted from 1", () => {
	const g = activeByProject(status);
	assert.deepEqual(g.map((x) => [x.project, x.label, x.reqs.map((r) => r.id)]), [
		["blog", "blog", ["rss"]],
		["shop", "shop", ["add-cart"]],
		["_tasks", "Tasks", ["t-1"]],
	]);
	assert.equal(g[0].reqs[0].progress, "2/3");
	assert.equal(g[1].reqs[0].progress, "1/2");
	assert.equal(g[2].reqs[0].progress, "");
	// the status shown is the mod's English word for the code, not the board's Chinese statusLabel
	assert.deepEqual(g.flatMap((x) => x.reqs.map((r) => [r.id, r.statusWord])), [["rss", "Blocked"], ["add-cart", "In PR"], ["t-1", "Implementing"]]);
});

test("statusWord: English by status code; waiting on another one names it; an unknown code falls back to the board's label", () => {
	const words = ["queued", "planning", "plan_review", "implementing", "verifying", "in_pr", "delivered", "blocked", "done", "killed", "cancelled"].map((status) => statusWord({ status, statusLabel: "中文" }));
	assert.deepEqual(words, ["Queued", "Planning", "Plan review", "Implementing", "Verifying", "In PR", "Delivered", "Blocked", "Done", "Killed", "Cancelled"]);
	assert.equal(statusWord({ status: "blocked", statusLabel: "等 a", blocked: { reason: "dependency", needsPerson: false, waitsOn: "part-1" } }), "Waiting on part-1");
	assert.equal(statusWord({ status: "blocked", statusLabel: "卡住", blocked: { reason: "permission", needsPerson: true } }), "Blocked");
	assert.equal(statusWord({ status: "blocked" }), "Blocked"); // no label, no blocked record
	assert.equal(statusWord({ status: "landing", statusLabel: "降落中" }), "降落中");
	assert.equal(statusWord({ status: "landing" }), "landing");
	assert.equal(statusWord(undefined), "");
});

test("kindLabel: English for each kind, an unknown kind by its own name", () => {
	assert.deepEqual(
		["permission", "question", "verify", "plan_review", "approve", "accept", "blocked", "overdue_experiment", "land"].map(kindLabel),
		["Permission", "Question", "Verify", "Plan review", "Approve gate", "Accept delivery", "Blocked", "Experiment overdue", "land"],
	);
});

// Source lines of the mod that may still hold Chinese (or full-width punctuation): parsing `pi-atrium status`'s Chinese
// fields, and askText, which is a message to an agent. Comment lines are skipped. Anything else is drawn on screen.
const CJK = /[\u3000-\u303f\u3400-\u9fff\uff00-\uffef]/;
const CJK_ALLOWED = {
	"lib.js": [
		'const m = /^[a-z]+(?: - [^　]*?)? \\(([A-Za-z0-9][\\w:./-]*)\\)　規則 /.exec(line) ?? /終端\\s+([A-Za-z0-9/_.:-]+)/.exec(line);',
		'title: String(it.title ?? "").replace(/^需要確認：/, ""),',
		'const cut = rows.length > ASK_MAX_LINES ? `\\n（只附前 ${ASK_MAX_LINES} 行，共 ${rows.length} 行）` : "";',
		'const span = lineSpan(rows, ["舊", "新"]); // sent to the agent: askText stays Chinese',
		'return `關於 ${root}/${path}${span ? `（${span} 行）` : ""}這段還沒 commit 的變更：\\n\\`\\`\\`diff\\n${lines.join("\\n")}\\n\\`\\`\\`${cut}\\n${question.trim()}`;',
	],
};

test("the mod draws English: no Chinese in its JS outside comments and the allowed lines", () => {
	const dir = fileURLToPath(new URL("../herdr-mods/pi-atrium/", import.meta.url));
	const files = readdirSync(dir).filter((f) => f.endsWith(".js") && !f.endsWith(".d.ts"));
	assert.ok(files.includes("main.js") && files.includes("lib.js"));
	const found = [];
	for (const f of files) {
		const allowed = CJK_ALLOWED[f] ?? [];
		const lines = readFileSync(`${dir}${f}`, "utf8").split("\n").map((l) => l.trim());
		for (const a of allowed) assert.ok(lines.includes(a), `${f}: allowed line no longer there, drop it from the list: ${a}`);
		for (const line of lines) {
			if (/^(\/\/|\/\*|\*)/.test(line) || !CJK.test(line) || allowed.includes(line)) continue;
			found.push(`${f}: ${line}`);
		}
	}
	assert.deepEqual(found, []);
	// the scan does catch a drawn Chinese string
	assert.ok(CJK.test('.child("重新整理")') && CJK.test("`${count}\u3000x`"));
});

test("findTerminal and dispatcherAddress: by address or name, live ones only", () => {
	const ts = [
		{ address: "t1j", state: "live" },
		{ address: "t1k", name: "owner-shop", state: "live" },
		{ address: "t1z", name: "gone", state: "exited" },
	];
	assert.equal(findTerminal(ts, "owner-shop").address, "t1k");
	assert.equal(findTerminal(ts, "t1j").address, "t1j");
	assert.equal(findTerminal(ts, "gone"), null);
	assert.equal(dispatcherAddress('{"address":"t1j"}', ts), "t1j");
	assert.equal(dispatcherAddress('{"address":"t1z"}', ts), null);
	assert.equal(dispatcherAddress("{ not json", ts), null);
	assert.equal(dispatcherAddress(null, ts), null);
});

test("pin: the shipped layout has exactly one pin line; rewriting it changes that line only and goes back", () => {
	assert.equal(pinnedAddress(LAYOUT), null);
	const pinned = pinText(LAYOUT, "t1j");
	assert.equal(pinnedAddress(pinned), "t1j");
	const changed = LAYOUT.split("\n").filter((line, i) => line !== pinned.split("\n")[i]);
	assert.equal(changed.length, 1);
	assert.doesNotThrow(() => JSON.parse(pinned));
	assert.equal(pinText(pinned, "t1j"), null, "no change, no write");
	assert.equal(unpinText(pinned), LAYOUT);
	assert.equal(pinnedAddress(pinText(pinned, "box/t3")), "box/t3");
	// an address that would break the JSON is never written: the placeholder instead
	assert.equal(pinnedAddress(pinText(pinned, 'x" }, {"evil": 1')), null);
	// no pin (another layout), or two: left alone
	assert.equal(pinText('{"id":"root"}', "t1j"), null);
	const twice = `${LAYOUT}\n${LAYOUT}`;
	assert.equal(pinnedAddress(twice), undefined);
	assert.equal(pinText(twice, "t1j"), null);
});

test("pinVisible: wanted, running, and not already in the shown tab", () => {
	const panes = [{ terminal: "t1j", tab: "A" }, { terminal: "t1w", tab: "B" }];
	assert.equal(pinVisible({ want: true, address: "t1j", panes, tab: "B" }), true);
	assert.equal(pinVisible({ want: true, address: "t1j", panes, tab: "A" }), false);
	assert.equal(pinVisible({ want: false, address: "t1j", panes, tab: "B" }), false);
	assert.equal(pinVisible({ want: true, address: null, panes, tab: "B" }), false);
});

test("parseChanges: git status and numstat as the list shows them", () => {
	const files = parseChanges(" M src/a.js\0?? new.txt\0D  gone.js\0UU both.js\0?? .claude/wt/\0", "3\t1\tsrc/a.js\0-\t-\tlogo.png\0");
	assert.deepEqual(files.map((f) => [f.path, f.status, f.fresh, f.add, f.del]), [
		["src/a.js", "M", false, 3, 1],
		["new.txt", "A", true, 0, 0],
		["gone.js", "D", false, 0, 0],
		["both.js", "U", false, 0, 0],
		[".claude/wt/", "A", true, 0, 0],
	]);
	assert.equal(parseChanges(" M logo.png\0", "-\t-\tlogo.png\0")[0].binary, true);
	assert.deepEqual(parseChanges(""), []);
});

test("diffRows: both sides numbered from each hunk, git's header left out", () => {
	const text = "diff --git a/x b/x\nindex 1..2 100644\n--- a/x\n+++ b/x\n@@ -1,3 +1,3 @@ function f()\n a\n-b\n+c\n d\n@@ -10 +10,2 @@\n-x\n+y\n+z\n\\ No newline at end of file\n";
	assert.deepEqual(diffRows(text), [
		{ kind: "@", text: "function f()" },
		{ kind: " ", old: 1, new: 1, text: "a" },
		{ kind: "-", old: 2, new: null, text: "b" },
		{ kind: "+", old: null, new: 2, text: "c" },
		{ kind: " ", old: 3, new: 3, text: "d" },
		{ kind: "@", text: "" },
		{ kind: "-", old: 10, new: null, text: "x" },
		{ kind: "+", old: null, new: 10, text: "y" },
		{ kind: "+", old: null, new: 11, text: "z" },
		{ kind: "\\", text: "No newline at end of file" },
	]);
	assert.deepEqual(diffRows(""), []);
	assert.deepEqual(diffRows("Binary files a/x and b/x differ\n"), []);
});

test("asking about lines: the selection, its line numbers, the text sent", () => {
	const rows = diffRows("@@ -1,3 +1,3 @@\n a\n-b\n+c\n d\n");
	// either click order; hunk headers are not part of what is asked
	assert.deepEqual(selectedRows(rows, { a: 3, b: 0 }).map((r) => r.kind), [" ", "-", "+"]);
	assert.deepEqual(selectedRows(rows, null), []);
	assert.equal(lineSpan(selectedRows(rows, { a: 2, b: 3 })), "old 2 / new 2");
	assert.equal(lineSpan(selectedRows(rows, { a: 3, b: 3 })), "new 2");
	assert.equal(lineSpan(selectedRows(rows, { a: 1, b: 4 })), "old 1–3 / new 1–3");
	const text = askText({ root: "/r", path: "src/x.js" }, selectedRows(rows, { a: 2, b: 3 }), "  為什麼改？ ");
	assert.equal(text, "關於 /r/src/x.js（舊 2 / 新 2 行）這段還沒 commit 的變更：\n```diff\n-b\n+c\n```\n為什麼改？");
	const many = Array.from({ length: 250 }, (_, i) => ({ kind: "+", old: null, new: i + 1, text: `l${i}` }));
	const long = askText({ root: "/r", path: "y" }, many, "q");
	assert.equal(long.split("\n").filter((l) => l.startsWith("+")).length, 200);
	assert.match(long, /只附前 200 行，共 250 行/);
});

test("diffMode: the layout option, cover when unset or unknown", () => {
	assert.equal(diffMode("split"), "split");
	assert.equal(diffMode("fullscreen"), "fullscreen");
	assert.equal(diffMode(undefined), "cover");
	assert.equal(diffMode("sideways"), "cover");
});

test("isAgentName: pi-atrium's names, with an office prefix, and cut with a hash past 32 characters", () => {
	assert.equal(isAgentName("owner-shop", "owner-shop"), true);
	assert.equal(isAgentName("owner-shop2", "owner-shop"), false);
	assert.equal(isAgentName("acme-w-1", "w-1", "acme-"), true);
	assert.equal(isAgentName("w-1", "w-1", "acme-"), false);
	const long = "w-20261299-a-very-long-requirement-id";
	assert.equal(isAgentName("w-20261299-a-very-long-1234abcd", long), true);
	assert.equal(isAgentName("w-20261299-a-very-long-1234abc", long), false);
	assert.equal(isAgentName(null, "w-1"), false);
});

test("groupAgents: the dispatcher, each project's owner and requirements with their agents, pi-atrium's other agents (helpers), the rest", () => {
	const names = new Map([
		["t1", null], ["t2", "owner-shop"], ["t3", "w-r1"], ["t4", "v-r1"], ["t5", "r-r2"], ["t6", "owner-blog"], ["t7", null], ["t8", "w-gone"],
	]);
	const agents = [...names.keys()].map((address) => ({ address, status: address === "t4" ? "blocked" : "idle" }));
	const reqs = [
		{ project: "shop", id: "r2", title: "Second", open: false },
		{ project: "shop", id: "r1", title: "First", open: true },
		{ project: "shop", id: "r3", title: "Nobody on it", open: true },
	];
	const g = groupAgents({ agents, names, reqs, dispatcher: "t1" });
	assert.equal(g.dispatcher.address, "t1");
	assert.deepEqual(g.projects.map((p) => [p.project, p.owner?.address]), [["blog", "t6"], ["shop", "t2"]]);
	const shop = g.projects[1];
	// open ones first; a finished one keeps its running agents; one with nobody on it is left out
	assert.deepEqual(shop.reqs.map((r) => [r.id, r.open, r.members.map((m) => [m.label, m.agent.address])]), [
		["r1", true, [["Worker", "t3"], ["Verifier", "t4"]]],
		["r2", false, [["Reviewer", "t5"]]],
	]);
	// a worker whose requirement status does not list is pi-atrium's: under the dispatcher, not in Others
	assert.deepEqual(g.helpers.map((a) => a.address), ["t8"]);
	assert.deepEqual(g.others.map((a) => a.address), ["t7"]);
	assert.equal(topStatus(shop.reqs[0].members.map((m) => m.agent)), "blocked");
	assert.equal(groupAgents({ agents: [], names: new Map(), reqs: [] }).projects.length, 0);
});

test("agentTree: an owner and a requirement's agents without the project or requirement (brief); the dispatcher and what is under it in full", () => {
	const names = new Map([["t1", "dispatcher-x"], ["t2", "owner-shop"], ["t3", "w-r1"], ["t7", "q-20261216-scope"]]);
	const terms = [...names].map(([address, name]) => ({ address, name }));
	const reg = { dispatcher: "Kai", "owner-shop": "Ann", "w-r1": "Mina", "q-20261216-scope": "Bo" };
	const labels = agentLabels(terms, reg, { dispatcher: "t1" });
	const brief = agentLabels(terms, reg, { dispatcher: "t1", brief: true });
	assert.equal(labels.get("t2"), "owner - Ann · shop (t2)");
	assert.equal(brief.get("t2"), "owner - Ann (t2)");
	assert.equal(brief.get("t3"), "worker - Mina (t3)");
	const agents = [...names.keys()].map((address) => ({ address, status: "idle" }));
	const g = groupAgents({ agents, names, reqs: [{ project: "shop", id: "r1", title: "First", open: true }], dispatcher: "t1" });
	const rows = agentTree(g, new Set(), labels, brief).map((r) => r.label);
	assert.deepEqual(rows, ["dispatcher - Kai (t1)", "researcher - Bo · scope (t7)", "shop", "owner - Ann (t2)", "First", "worker - Mina (t3)"]);
	// without a brief map: the full labels, as before
	assert.equal(agentTree(g, new Set(), labels)[3].label, "owner - Ann · shop (t2)");
});

test("groupAgents: a researcher under the project whose main checkout it runs in, right after the owner; without its folder, under the dispatcher", async () => {
	const names = new Map([["t2", "owner-my-shop"], ["t3", "w-r1"], ["t7", "q-20261216-scope"], ["t8", "q-20261216-blog-q"], ["t9", "q-20261216-nowhere"]]);
	const cwds = new Map([["t2", "/p/My Shop"], ["t3", "/wt/my-shop/req-r1"], ["t7", "/p/My Shop/"], ["t8", "/p/blog"], ["t9", null]]);
	const agents = [...names.keys()].map((address) => ({ address, status: "idle", background: true }));
	const reqs = [{ project: "my-shop", id: "r1", title: "First", open: true }];
	const g = groupAgents({ agents, names, reqs, cwds });
	assert.deepEqual(g.projects.map((p) => [p.project, p.owner?.address ?? null, p.research.map((q) => [q.id, q.agent.address])]), [
		["blog", null, [["20261216-blog-q", "t8"]]], // a researcher alone still shows its project
		["my-shop", "t2", [["20261216-scope", "t7"]]],
	]);
	assert.deepEqual(g.helpers.map((a) => a.address), ["t9"]);
	assert.deepEqual(g.others, []);
	const reg = { "owner-my-shop": "Ann", "w-r1": "Mina", "q-20261216-scope": "Bo" };
	const terms = [...names].map(([address, name]) => ({ address, name }));
	const rows = agentTree(g, new Set(), agentLabels(terms, reg), agentLabels(terms, reg, { brief: true }));
	assert.deepEqual(
		rows.map((r) => `${r.guide}${r.label}`),
		["└─ researcher · nowhere (t9)", "blog", "└─ researcher · blog-q (t8)", "my-shop", "├─ owner - Ann (t2)", "├─ researcher - Bo · scope (t7)", "└─ First", "   └─ worker - Mina (t3)"],
	);
	assert.equal(rows.find((r) => r.label === "my-shop").members.length, 3);
	// projectOf names a project as pi-atrium does
	const { slug } = await import("../extensions/lib/common.ts");
	for (const f of ["/p/My Shop", "/p/pi-atrium", "/p/__x__", "/p/" + "a".repeat(60), "/p/中文", "/p/A.B_c"]) assert.equal(projectOf(f), slug(f.split("/").pop()), f);
});

test("markExited: an agent in a pane whose terminal finished is \"exited\" (kept, its pane is still there); live or unknown ones unchanged", () => {
	const shown = [
		{ address: "t1", status: "idle" },
		{ address: "t2", status: "done" },
		{ address: "t3", status: "working" },
	];
	const terms = [
		{ address: "t1", state: "live" },
		{ address: "t2", state: "finished", exit_code: 0 },
		{ address: "t9", state: "finished" },
	];
	assert.deepEqual(markExited(shown, terms).map((a) => [a.address, a.status]), [["t1", "idle"], ["t2", "exited"], ["t3", "working"]]);
	assert.equal(shown[1].status, "done", "the input is not changed");
	assert.deepEqual(markExited(undefined, terms), []);
	assert.deepEqual(markExited(shown, undefined), shown);
	// an exited one is never the most urgent of a folded group
	assert.equal(topStatus([{ status: "exited" }, { status: "idle" }]), "idle");
});

test("groupAgents and agentTree: the dispatcher's helpers (assistant, admin, a researcher or worker no project took) under it, in full; Others only what is not pi-atrium's", () => {
	const names = new Map([["t1", "dispatcher-x"], ["t2", "a-20261216-notes"], ["t3", "admin-1"], ["t4", "q-20261216-x"], ["t5", "build"], ["t6", null], ["t7", "o1-a-20261216-y"]]);
	const agents = [...names.keys()].map((address) => ({ address, status: "idle", background: address !== "t6" }));
	const g = groupAgents({ agents, names, reqs: [], dispatcher: "t1" });
	assert.deepEqual(g.helpers.map((a) => a.address), ["t2", "t3", "t4"]);
	assert.deepEqual(g.others.map((a) => a.address), ["t5", "t6", "t7"]); // t7 is another office's
	const reg = { dispatcher: "Kai", "a-20261216-notes": "Lu" };
	const labels = agentLabels([...names].map(([address, name]) => ({ address, name })), reg, { dispatcher: "t1" });
	const rows = agentTree(g, new Set(), labels);
	assert.deepEqual(
		rows.slice(0, 4).map((r) => [r.kind, `${r.guide}${r.label}`, r.underDispatcher ?? false]),
		[
			["dispatcher", "dispatcher - Kai (t1)", false],
			["agent", "├─ assistant - Lu · notes (t2)", true],
			["agent", "├─ admin · 1 (t3)", true],
			["agent", "└─ researcher · x (t4)", true],
		],
	);
	assert.equal(groupAgents({ agents: [], names: new Map(), reqs: [] }).helpers.length, 0);
	// with an office, only its own names are pi-atrium's
	assert.deepEqual(groupAgents({ agents, names, reqs: [], office: "o1-" }).helpers.map((a) => a.address), ["t7"]);
});

test("agentTree: NERDTree-style rows, guides, folding", () => {
	const names = new Map([["t1", null], ["t2", "owner-shop"], ["t3", "w-r1"], ["t4", "v-r1"], ["t5", "r-r2"], ["t7", null]]);
	const agents = [...names.keys()].map((address) => ({ address, status: address === "t5" ? "blocked" : "idle" }));
	const reqs = [{ project: "shop", id: "r1", title: "First", open: true }, { project: "shop", id: "r2", title: "Second", open: true }];
	const g = groupAgents({ agents, names, reqs, dispatcher: "t1" });
	const lines = (folded) => agentTree(g, new Set(folded)).map((r) => `${r.guide}${r.label ?? r.agent.address}${r.key ? (r.open ? " ▼" : " ▶") : ""}`);
	assert.deepEqual(lines([]), [
		"Dispatcher",
		"shop ▼",
		"├─ Owner",
		"├─ First ▼",
		"│  ├─ Worker",
		"│  └─ Verifier",
		"└─ Second ▼",
		"   └─ Reviewer",
		"Others ▼",
		"└─ t7",
	]);
	// a folded requirement keeps its row; a folded project hides everything under it
	assert.deepEqual(lines(["r:shop/r1", "others"]), ["Dispatcher", "shop ▼", "├─ Owner", "├─ First ▶", "└─ Second ▼", "   └─ Reviewer", "Others ▶"]);
	const folded = agentTree(g, new Set(["p:shop"]));
	assert.deepEqual(folded.map((r) => r.label ?? r.agent.address), ["Dispatcher", "shop", "Others", null].filter((x) => x !== null).concat(["t7"]));
	assert.deepEqual(folded[1].members.map((a) => a.address), ["t2", "t3", "t4", "t5"]);
});

test("groupAgents: an open requirement with a worktree is listed with nobody on it; without one, or finished, it is not", () => {
	const names = new Map([["t2", "owner-shop"], ["t3", "w-r1"], ["t5", "r-r4"]]);
	const agents = [...names.keys()].map((address) => ({ address, status: "idle" }));
	const reqs = [
		{ project: "shop", id: "r1", title: "First", open: true, worktree: "/wt/shop/req-r1" },
		{ project: "shop", id: "r2", title: "Idle with worktree", open: true, worktree: "/wt/shop/req-r2" },
		{ project: "shop", id: "r3", title: "No worktree yet", open: true, worktree: null },
		{ project: "shop", id: "r4", title: "Done, reviewer still on it", open: false, worktree: "/wt/shop/req-r4" },
		{ project: "shop", id: "r5", title: "Done, nobody on it", open: false, worktree: "/wt/shop/req-r5" },
		{ project: "blog", id: "b1", title: "Blog, no owner running", open: true, worktree: "/wt/blog/req-b1" },
	];
	const g = groupAgents({ agents, names, reqs });
	assert.deepEqual(g.projects.map((p) => [p.project, p.owner?.address ?? null, p.reqs.map((r) => [r.id, r.open, r.worktree, r.members.length])]), [
		["blog", null, [["b1", true, "/wt/blog/req-b1", 0]]],
		["shop", "t2", [["r1", true, "/wt/shop/req-r1", 1], ["r2", true, "/wt/shop/req-r2", 0], ["r4", false, null, 1]]],
	]);
	const rows = agentTree(g);
	assert.deepEqual(rows.map((r) => `${r.guide}${r.label ?? r.agent.address}${r.kind === "req" ? ` [${r.worktree}]` : ""}`), [
		"blog",
		"└─ Blog, no owner running [/wt/blog/req-b1]",
		"shop",
		"├─ Owner",
		"├─ First [/wt/shop/req-r1]",
		"│  └─ Worker",
		"├─ Idle with worktree [/wt/shop/req-r2]",
		"└─ Done, reviewer still on it [null]",
		"   └─ Reviewer",
	]);
	// once it is done and nobody is on it, it leaves the tree
	const done = groupAgents({ agents: [], names: new Map(), reqs: [{ ...reqs[1], open: false }] });
	assert.equal(done.projects.length, 0);
});

test("within: the folder itself or inside it, not a sibling whose name starts the same", () => {
	assert.equal(within("/wt/shop/req-a", "/wt/shop/req-a"), true);
	assert.equal(within("/wt/shop/req-a/", "/wt/shop/req-a"), true);
	assert.equal(within("/wt/shop/req-a/src/lib", "/wt/shop/req-a/"), true);
	assert.equal(within("/wt/shop/req-ab", "/wt/shop/req-a"), false);
	assert.equal(within("/wt/shop", "/wt/shop/req-a"), false);
	assert.equal(within(null, "/wt/shop/req-a"), false);
	assert.equal(within("/wt/shop/req-a", ""), false);
});

test("worktreeSpace / reqSpaceAction: select the space open on the worktree, else open one there", () => {
	const WT = "/wt/shop/req-a";
	const space = (id, folder, tabs = [], machine = null) => ({ id, folder, machine, active: false, tabs: tabs.map((t) => ({ id: t })) });
	const pane = (tab, cwd, terminal = `term-${tab}`) => ({ pane: `p-${tab}`, terminal, tab, cwd });
	// none: a new unnamed space on the worktree
	assert.equal(worktreeSpace([space("s1", "/proj/shop", ["tab1"])], [pane("tab1", "/proj/shop")], WT), null);
	assert.deepEqual(reqSpaceAction([space("s1", "/proj/shop", ["tab1"])], [pane("tab1", "/proj/shop")], WT), { command: "space.new", args: { folder: WT } });
	assert.deepEqual(reqSpaceAction([], [], WT), { command: "space.new", args: { folder: WT } });
	// one whose folder is the worktree
	assert.deepEqual(reqSpaceAction([space("s1", "/proj/shop"), space("s2", WT)], [], WT), { command: "space.select", args: { id: "s2" } });
	// a folder in a subfolder of it
	assert.deepEqual(reqSpaceAction([space("s3", `${WT}/app/models`)], [], WT), { command: "space.select", args: { id: "s3" } });
	// a space opened elsewhere whose terminal is now in the worktree
	assert.deepEqual(reqSpaceAction([space("s1", "/proj/shop", ["tab1"]), space("s4", "", ["tab4", "tab5"])], [pane("tab1", "/proj/shop"), pane("tab5", `${WT}/test`)], WT), {
		command: "space.select",
		args: { id: "s4" },
	});
	// another worktree whose name starts with this one's is not it
	assert.deepEqual(reqSpaceAction([space("s5", `${WT}-2`, ["tab6"])], [pane("tab6", `${WT}-2/src`)], WT), { command: "space.new", args: { folder: WT } });
	// a mod pane (no terminal) or a space on another machine does not count
	assert.deepEqual(reqSpaceAction([space("s6", "/x", ["tab7"])], [{ pane: "p7", terminal: null, mod: "atrium", tab: "tab7", cwd: WT }], WT), { command: "space.new", args: { folder: WT } });
	assert.deepEqual(reqSpaceAction([space("s8", WT, [], "build-box")], [], WT), { command: "space.new", args: { folder: WT } });
	// the folder match wins over a terminal that wandered in
	assert.deepEqual(reqSpaceAction([space("s9", "/x", ["tab9"]), space("s10", WT)], [pane("tab9", WT)], WT), { command: "space.select", args: { id: "s10" } });
	// no worktree: nothing to open (the click folds)
	assert.equal(reqSpaceAction([space("s2", WT)], [], null), null);
});

test("dispatcherSpaceRename: the dispatcher's space only, and only while Herdr names it", () => {
	const space = (id, tabs, name = "Projects", named = false) => ({ id, name, named, folder: "", machine: null, active: false, tabs: tabs.map((t) => ({ id: t })) });
	const pane = (tab, terminal) => ({ pane: `p-${terminal}`, terminal, tab, cwd: "/Users/me/Projects" });
	const P = [pane("tab1", "t-other"), pane("tab2", "t-disp"), pane("tab3", "t-third")];
	assert.equal(DISPATCHER_SPACE_NAME, "PI-Atrium");
	// unnamed: renamed, and only the space holding the dispatcher (not the first or any other)
	const S = [space("s1", ["tab1"], "shop"), space("s2", ["tab0", "tab2"]), space("s3", ["tab3"], "web")];
	assert.deepEqual(dispatcherSpaceRename(S, P, "t-disp"), { id: "s2", name: "PI-Atrium" });
	// named by the person: left alone
	assert.equal(dispatcherSpaceRename([space("s2", ["tab2"], "my desk", true)], P, "t-disp"), null);
	// already PI-Atrium (named or not): no second call
	assert.equal(dispatcherSpaceRename([space("s2", ["tab2"], "PI-Atrium", true)], P, "t-disp"), null);
	assert.equal(dispatcherSpaceRename([space("s2", ["tab2"], "PI-Atrium", false)], P, "t-disp"), null);
	// no dispatcher, or one in no space's pane (only pinned / hc run --name dispatcher): nothing
	assert.equal(dispatcherSpaceRename(S, P, null), null);
	assert.equal(dispatcherSpaceRename(S, P, "t-gone"), null);
	assert.equal(dispatcherSpaceRename([space("s1", ["tab1"])], P, "t-disp"), null);
	// a mod pane (no terminal) never matches; nothing at all is fine
	assert.equal(dispatcherSpaceRename(S, [{ pane: "pm", terminal: null, mod: "atrium", tab: "tab2" }], "t-disp"), null);
	assert.equal(dispatcherSpaceRename(undefined, undefined, "t-disp"), null);
});

test("dispatcherSpaceStep: handled only once its space is found; until then each read tries again, after it never again", () => {
	const space = (id, tabs, name = "Projects", named = false) => ({ id, name, named, folder: "", machine: null, active: false, tabs: tabs.map((t) => ({ id: t })) });
	const pane = (tab, terminal) => ({ pane: `p-${terminal}`, terminal, tab, cwd: "/Users/me/Projects" });
	// a fake Herdr: reads run the step the way agents.js does and count the renames
	const herdr = { spaces: [], panes: [], renames: [] };
	let handled = null;
	const read = (dispatcher) => {
		const step = dispatcherSpaceStep(herdr.spaces, herdr.panes, dispatcher, handled);
		handled = step.handled;
		if (step.rename) {
			herdr.renames.push(step.rename);
			const s = herdr.spaces.find((x) => x.id === step.rename.id);
			Object.assign(s, { name: step.rename.name, named: true });
		}
	};
	// layout still loading (no spaces, no panes): nothing, and not handled
	read("t-disp");
	assert.equal(handled, null);
	assert.deepEqual(herdr.renames, []);
	// only pinned: a space exists but the dispatcher is in none of its panes
	herdr.spaces = [space("s1", ["tab1"])];
	herdr.panes = [pane("tab1", "t-other")];
	read("t-disp");
	assert.equal(handled, null);
	// then it is in a pane: renamed once
	herdr.spaces.push(space("s2", ["tab2"]));
	herdr.panes.push(pane("tab2", "t-disp"));
	read("t-disp");
	assert.equal(handled, "t-disp");
	assert.deepEqual(herdr.renames, [{ id: "s2", name: "PI-Atrium" }]);
	// later reads: never again, even after the person gives it "" (Herdr's automatic name back)
	read("t-disp");
	Object.assign(herdr.spaces[1], { name: "Projects", named: false });
	read("t-disp");
	read("t-disp");
	assert.equal(herdr.renames.length, 1);
	// a space someone named: handled without a rename, not looked at again
	handled = null;
	herdr.spaces = [space("s3", ["tab3"], "my desk", true)];
	herdr.panes = [pane("tab3", "t-new")];
	assert.deepEqual(dispatcherSpaceStep(herdr.spaces, herdr.panes, "t-new", null), { rename: null, handled: "t-new" });
	// a new dispatcher not found yet keeps the old one handled, so the next read tries the new one again
	assert.deepEqual(dispatcherSpaceStep([], [], "t-next", "t-disp"), { rename: null, handled: "t-disp" });
	// no dispatcher: nothing changes
	assert.deepEqual(dispatcherSpaceStep(herdr.spaces, herdr.panes, null, "t-disp"), { rename: null, handled: "t-disp" });
});

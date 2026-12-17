// Removing finished agents' terminals (lib/sweep.ts, the dispatcher's round in board.ts): a requirement's w-/r-/v- once
// the requirement is closed or gone, a task's a-/admin- once the task is, a researcher's q- a day after it ended; never
// a live one, spawn_pending, one shown in a pane, an owner, the dispatcher, another office's or a name pi-atrium does
// not give; long names cut with a hash are matched. sweepFinished against a fake hc: rm by address, failures skipped.
// Runs alone (node --test test/sweep.test.mjs): no inherited PI_ATRIUM_*, no real herdr.
import assert from "node:assert/strict";
import { test } from "node:test";
import "./no-real-remote.mjs";

for (const k of Object.keys(process.env)) if (k.startsWith("PI_ATRIUM_")) delete process.env[k];
const { CLOSED_GRACE_MS, RESEARCH_KEEP_MS, candidates, endIdleOfClosed, idleOfClosed, removable, sweepFinished } = await import("../extensions/lib/sweep.ts");
const { agentName } = await import("../extensions/lib/common.ts");

const req = (id, status, type) => ({ id, project: "shop", status, ...(type ? { type } : {}) });
const REQS = [req("20261216-open", "implementing"), req("20261216-merged", "done"), req("20261216-killed", "killed"), req("20261216-t1", "doing", "task"), req("20261216-t2", "done", "task")];
const fin = (address, name, extra = {}) => ({ address, name, state: "finished", reason: "exited", ...extra });

test("candidates: closed or gone requirements' and tasks' agents, every researcher; not open ones, live ones, spawn_pending, owners, the dispatcher, others", () => {
	const terms = [
		fin("t1", "w-20261216-open"),
		fin("t2", "r-20261216-merged"),
		fin("t3", "v-20261216-killed"),
		fin("t4", "w-20261216-not-on-board"),
		fin("t5", "a-20261216-t1"),
		fin("t6", "a-20261216-t2"),
		fin("t7", "admin-20261216-t2"),
		fin("t8", "q-20261216-scope"),
		fin("t9", "owner-shop"),
		fin("t10", "dispatcher"),
		fin("t11", null),
		fin("t12", "build"),
		{ address: "t13", name: "w-20261216-merged", state: "live" },
		fin("t14", "w-20261216-merged", { reason: "spawn_pending" }),
		fin("t15", "o1-w-20261216-merged"), // another office's
	];
	assert.deepEqual(candidates(terms, REQS, "").map((t) => t.address), ["t2", "t3", "t4", "t6", "t7", "t8"]);
	// in an office: only its own names
	assert.deepEqual(candidates(terms, REQS, "o1-").map((t) => t.address), ["t15"]);
});

test("candidates: a long name cut with a hash is kept while its requirement is open, and goes once it is closed", () => {
	const id = "20261216-a-very-long-requirement-name";
	const name = agentName(`w-${id}`);
	assert.ok(name.length <= 32 && name !== `w-${id}`);
	assert.deepEqual(candidates([fin("t1", name)], [req(id, "implementing")], ""), []);
	assert.deepEqual(candidates([fin("t1", name)], [req(id, "done")], "").map((t) => t.address), ["t1"]);
});

test("removable: not one in a pane, not without its detail; a researcher only a day after it ended", () => {
	const now = 10 * RESEARCH_KEEP_MS;
	assert.equal(removable(fin("t1", "w-x"), { labels: { where: "x" } }, now, ""), true);
	assert.equal(removable(fin("t1", "w-x"), { labels: { "herdr.tab": "tb1" } }, now, ""), false);
	assert.equal(removable(fin("t1", "w-x"), undefined, now, ""), false);
	assert.equal(removable(fin("t2", "q-x"), { finished_ms: now - RESEARCH_KEEP_MS }, now, ""), true);
	assert.equal(removable(fin("t2", "q-x"), { finished_ms: now - RESEARCH_KEEP_MS + 1 }, now, ""), false);
	assert.equal(removable(fin("t2", "q-x"), { finished_ms: null }, now, ""), false);
});

test("sweepFinished: removes by address what may go, returns the names; skips what hc cannot tell or remove; never throws", async () => {
	const now = 10 * RESEARCH_KEEP_MS;
	const listed = [fin("t2", "r-20261216-merged"), fin("t3", "v-20261216-killed"), fin("t4", "w-20261216-gone"), fin("t5", "q-20261216-old"), fin("t6", "q-20261216-new"), fin("t7", "a-20261216-t2"), fin("t1", "w-20261216-open")];
	const detail = {
		t2: { state: "finished", labels: {} },
		t3: { state: "finished", labels: { "herdr.tab": "tb" } }, // in a pane
		t4: "not json",
		t5: { state: "finished", finished_ms: now - RESEARCH_KEEP_MS - 1 },
		t6: { state: "finished", finished_ms: now - 1000 },
		t7: { state: "live" }, // started again since the list
	};
	const calls = [];
	const hc = async (args) => {
		calls.push(args.join(" "));
		if (args[0] === "ls") return { code: 0, stdout: JSON.stringify({ terminals: listed }) };
		if (args[0] === "get") {
			const d = detail[args[1]];
			return d === undefined ? { code: 1, stdout: "" } : { code: 0, stdout: typeof d === "string" ? d : JSON.stringify(d) };
		}
		if (args[0] === "rm") return { code: args[1] === "t5" ? 1 : 0, stdout: "" };
		throw new Error(`unexpected ${args}`);
	};
	assert.deepEqual(await sweepFinished(hc, REQS, now, ""), ["r-20261216-merged"]);
	assert.deepEqual(calls.filter((c) => c.startsWith("rm")), ["rm t2", "rm t5"]);
	assert.ok(!calls.includes("get t1"), "an open requirement's agent is not even looked at");
	assert.deepEqual(await sweepFinished(async () => ({ code: 1, stdout: "" }), REQS, now, ""), []);
	assert.deepEqual(await sweepFinished(async () => ({ code: 0, stdout: "{" }), REQS, now, ""), []);
	assert.deepEqual(await sweepFinished(async () => Promise.reject(new Error("no hc")), REQS, now, ""), []);
});

// live agents of a closed requirement: ended (hc kill), so a later round removes them
const NOW = Date.parse("2026-12-17T10:00:00Z");
const at = (ms) => new Date(NOW - ms).toISOString();
const live = (address, name, status) => ({ address, name, state: "live", ...(status ? { status } : {}) });
const CLOSED = [
	{ ...req("20261216-merged", "done"), updated: at(CLOSED_GRACE_MS) },
	{ ...req("20261216-killed", "killed"), updated: at(60 * 60 * 1000) },
	{ ...req("20261216-just", "done"), updated: at(CLOSED_GRACE_MS - 1) },
	{ ...req("20261216-open", "implementing"), updated: at(60 * 60 * 1000) },
	{ ...req("20261216-t2", "done", "task"), updated: at(60 * 60 * 1000) },
	req("20261216-undated", "done"),
];

test("idleOfClosed: idle workers, reviewers and verifiers of a requirement closed for the grace time; nothing else", () => {
	const terms = [
		live("t1", "w-20261216-merged", "idle"),
		live("t2", "r-20261216-merged", "done"),
		live("t3", "v-20261216-killed", "idle"),
		live("t4", "w-20261216-killed", "working"),
		live("t5", "r-20261216-killed", "blocked"), // at a permission dialog
		live("t6", "v-20261216-merged"), // herdr does not know
		live("t7", "w-20261216-just", "idle"), // closed a moment ago: a last report may be on its way
		live("t8", "w-20261216-open", "idle"),
		live("t9", "w-20261216-not-on-board", "idle"), // may be another board's
		live("t10", "a-20261216-t2", "idle"), // a task's: the person may still talk to it
		live("t11", "q-20261216-scope", "idle"),
		live("t12", "owner-shop", "idle"),
		live("t13", "dispatcher", "idle"),
		live("t14", "o1-w-20261216-merged", "idle"), // another office's
		live("t15", "w-20261216-undated", "idle"), // no time on the requirement: left alone
		live("t16", null, "idle"),
		{ ...fin("t17", "w-20261216-merged"), status: "idle" },
	];
	assert.deepEqual(idleOfClosed(terms, CLOSED, NOW, "").map((t) => t.address), ["t1", "t2", "t3"]);
	assert.deepEqual(idleOfClosed(terms, CLOSED, NOW, "o1-"), [], "from another office: none of these is its own to end");
	const id = "20261216-a-very-long-requirement-name";
	assert.deepEqual(idleOfClosed([live("t1", agentName(`w-${id}`), "idle")], [{ ...req(id, "done"), updated: at(CLOSED_GRACE_MS) }], NOW, "").length, 1, "a long name cut with a hash");
});

test("endIdleOfClosed: hc kill by address, returns the names ended; a failing kill is skipped; never throws", async () => {
	const calls = [];
	const hc = async (args) => {
		calls.push(args.join(" "));
		if (args[0] === "ls") return { code: 0, stdout: JSON.stringify({ terminals: [live("t1", "w-20261216-merged", "idle"), live("t2", "r-20261216-merged", "idle"), live("t4", "w-20261216-killed", "working")] }) };
		if (args[0] === "kill") return { code: args[1] === "t2" ? 1 : 0, stdout: "" };
		throw new Error(`unexpected ${args}`);
	};
	assert.deepEqual(await endIdleOfClosed(hc, CLOSED, NOW, ""), ["w-20261216-merged"]);
	assert.deepEqual(calls, ["ls --json", "kill t1", "kill t2"]);
	assert.deepEqual(await endIdleOfClosed(async () => ({ code: 1, stdout: "" }), CLOSED, NOW, ""), []);
	assert.deepEqual(await endIdleOfClosed(async () => ({ code: 0, stdout: "{" }), CLOSED, NOW, ""), []);
	assert.deepEqual(await endIdleOfClosed(async () => Promise.reject(new Error("no hc")), CLOSED, NOW, ""), []);
});

// Progress does not wake the dispatcher (lib/progress.ts, lib/herdr.ts quiet, extensions/progress.ts): a status that
// is only progress is kept, not sent; what needs the person is sent as before; the dispatcher reads what was kept when
// its next turn starts, once, as a message the screen does not show; other roles take nothing.
// Runs alone (node --test test/progress.test.mjs): its own HOME and data, no inherited PI_ATRIUM_* or HC_*.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import "./no-real-remote.mjs";

const T = realpathSync(mkdtempSync(join(tmpdir(), "progress-")));
for (const k of Object.keys(process.env)) if (k.startsWith("PI_ATRIUM_") || k.startsWith("HC_")) delete process.env[k];
Object.assign(process.env, { HOME: `${T}/home`, PI_ATRIUM_DATA: `${T}/data`, PI_ATRIUM_ROLE: "owner", HC_TERMINAL_ID: "t2" });
after(() => rmSync(T, { recursive: true, force: true }));

const { PROGRESS_FILE, PROGRESS_SHOWN, noteProgress, progressMessage, progressOnly, takeProgress } = await import("../extensions/lib/progress.ts");
const { QUIET_NOTE, reportToDispatcherWith } = await import("../extensions/lib/herdr.ts");
const { takeOutbox } = await import("../extensions/lib/outbox.ts");

const ledger = () => {
	const dir = `${T}/data/ledger`;
	if (!existsSync(dir)) return [];
	return readFileSync(`${dir}/${new Date().toISOString().slice(0, 7)}.jsonl`, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
};

test("progressOnly: planning, implementing, verifying, queued and waiting for another requirement; the rest is for the person", () => {
	for (const s of ["queued", "planning", "implementing", "verifying"]) assert.equal(progressOnly(s), true, s);
	for (const s of ["plan_review", "in_pr", "done", "cancelled", "killed", "delivered"]) assert.equal(progressOnly(s), false, s);
	assert.equal(progressOnly("blocked", "dependency"), true);
	assert.equal(progressOnly("blocked", "decision"), false);
	assert.equal(progressOnly("blocked", "permission"), false);
	assert.equal(progressOnly("blocked", undefined), false, "a block with no reason needs the person");
});

test("a quiet report is kept, not sent: no hc call, no outbox, the caller told the person was not notified", async () => {
	const calls = [];
	const exec = async (...a) => (calls.push(a), { code: 0, stdout: "", stderr: "" });
	const said = reportToDispatcherWith(exec, "[shop] 20261217-cart「購物車」：實作中。開工", "t1", { quiet: true });
	assert.equal(said, QUIET_NOTE);
	assert.equal(calls.length, 0);
	assert.equal(takeOutbox().length, 0);
	assert.ok(ledger().some((e) => e.type === "report" && e.quiet === true && e.text.includes("購物車")));
	// not quiet: sent as before
	reportToDispatcherWith(exec, "[shop] 20261217-cart「購物車」：計畫待確認。", "t1");
	await new Promise((r) => setTimeout(r, 20));
	assert.deepEqual(calls.map((c) => c[1]), [["send", "t1", "[shop] 20261217-cart「購物車」：計畫待確認。"]]);
	assert.deepEqual(takeProgress().map((e) => e.text), ["[shop] 20261217-cart「購物車」：實作中。開工"], "kept once, and taking empties it");
	assert.deepEqual(takeProgress(), []);
});

test("progressMessage: a requirement's last line only, the newest lines, the rest counted, and told not to relay", () => {
	const e = (text) => ({ ts: "2026-12-17T00:00:00Z", text });
	const m = progressMessage([e("[shop] 20261217-cart「購物車」：規劃中。a"), e("[blog] 20261217-rss「RSS」：實作中。b"), e("[shop] 20261217-cart「購物車」：實作中。\n開工")]);
	assert.deepEqual(m.split("\n").slice(2, -1), ["- [blog] 20261217-rss「RSS」：實作中。b", "- [shop] 20261217-cart「購物車」：實作中。 開工"]);
	assert.ok(m.startsWith("<atrium-progress>\n") && m.endsWith("\n</atrium-progress>"));
	assert.match(m, /不要因為這些另外回覆或轉述給使用者/);
	const many = progressMessage(Array.from({ length: PROGRESS_SHOWN + 3 }, (_, i) => e(`[shop] r${i}「T」：實作中。`)));
	assert.ok(many.includes("（更早還有 3 筆，用 board 看）") && many.includes("r3「") && !many.includes("r2「"), many);
});

test("takeProgress: a torn line is skipped, a missing file is nothing", () => {
	assert.deepEqual(takeProgress(`${T}/none.jsonl`), []);
	noteProgress("ok");
	writeFileSync(PROGRESS_FILE, `${readFileSync(PROGRESS_FILE, "utf8")}{"ts":"x","te\n`);
	assert.deepEqual(takeProgress().map((x) => x.text), ["ok"]);
	assert.ok(!existsSync(PROGRESS_FILE));
});

test("the extension: the dispatcher gets the kept progress when a turn starts, hidden and once; another role takes nothing", async () => {
	const { default: progress, PROGRESS_MESSAGE } = await import("../extensions/progress.ts");
	const reg = (role) => {
		process.env.PI_ATRIUM_ROLE = role;
		const on = {};
		progress({ on: (e, fn) => (on[e] = fn) });
		return on;
	};
	noteProgress("[shop] 20261217-cart「購物車」：驗收中。");
	assert.deepEqual(Object.keys(reg("owner")), []);
	const d = reg("dispatcher");
	const got = await d.before_agent_start({});
	assert.equal(got.message.customType, PROGRESS_MESSAGE);
	assert.equal(got.message.display, false);
	assert.ok(got.message.content.includes("- [shop] 20261217-cart「購物車」：驗收中。"));
	assert.equal(await d.before_agent_start({}), undefined, "nothing new: no message");
	process.env.PI_ATRIUM_ROLE = "owner";
});

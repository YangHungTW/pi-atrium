// scripts/ask-stats.mjs: a made-up ledger in, the expected numbers out. The commands in it are strings the script
// reads again with the rules; nothing runs them (no git either: the guard is there because the scan of
// test/no-real-remote.test.mjs sees git in the strings). HOME is a throwaway folder. Run on its own (node --test, no
// PIKIT_TEST_*) it makes a throwaway area of its own, as no-real-remote.test.mjs does.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const own = !process.env.PIKIT_TEST_TMP || !process.env.PIKIT_TEST_HOME;
const AREA = own ? realpathSync(mkdtempSync(join(tmpdir(), "ask-stats-area-"))) : "";
if (own) Object.assign(process.env, { PIKIT_TEST_HOME: `${AREA}/home`, PIKIT_TEST_TMP: `${AREA}/tmp` });
mkdirSync(process.env.PIKIT_TEST_TMP, { recursive: true });
await import("./no-real-remote.mjs");

const T = realpathSync(mkdtempSync(join(process.env.PIKIT_TEST_TMP, "ask-stats-")));
after(() => rmSync(own ? AREA : T, { recursive: true, force: true }));
for (const k of Object.keys(process.env)) if (k.startsWith("PI_ATRIUM_")) delete process.env[k];
const HOME = join(T, "home");
mkdirSync(join(HOME, ".pi"), { recursive: true });
Object.assign(process.env, { HOME, PI_ATRIUM_CONFIG: join(HOME, ".pi/atrium.json") });

const SCRIPT = fileURLToPath(new URL("../scripts/ask-stats.mjs", import.meta.url));
const { analyze, defaultJudge, render, shapeOf } = await import(SCRIPT);
const { simpleCommands } = await import("../extensions/lib/rules.ts");

const gate = (ts, hc, role, rule, decision, detail, extra = {}) => ({ ts: `2026-12-01T00:0${ts}:00.000Z`, hc, role, type: "gate", rule, decision, detail, ...extra });
const LEDGER = [
	{ ts: "2026-12-01T00:00:00.000Z", hc: "w1", role: "worker", type: "gate-run", dir: "/x/worktrees/proj/req-20261201-alpha", pass: true },
	{ ts: "2026-12-01T00:00:00.000Z", hc: "v1", role: "verifier", type: "gate-reuse", req: "req:proj/20261201-beta" },
	gate(1, "w1", "worker", "git-push", "allowed", "git push origin x"),
	gate(2, "w1", "worker", "rm-recursive", "denied", "rm -rf ../elsewhere"),
	gate(3, "v1", "verifier", "protected-config", "allowed", "ls ~/.pi/atrium 2>/dev/null"),
	gate(4, "v1", "verifier", "secrets", "blocked-no-ui", `cat .env; ${"x".repeat(300)}`.slice(0, 300)),
	gate(5, "d1", "dispatcher", "secrets-read", "allowed", "/home/someone/.pi/atrium.env"),
	gate(6, "w1", "worker", "rm-recursive", "auto-allowed", "rm -rf tmp/x", { by: "context", reason: "rm-recursive:rm-in-worktree" }),
	gate(7, "w1", "worker", "main-checkout", "blocked", "echo x > /main/file"),
	{ ts: "2026-12-01T00:09:00.000Z", hc: "d1", role: "dispatcher", type: "watchdog", kind: "stalled", id: "20261201-alpha", updated: "2026-12-01T00:00:30.000Z" },
	{ ts: "2026-12-01T00:09:00.000Z", hc: "d1", role: "dispatcher", type: "usage", cost: 1 },
];

/** A judge that knows these commands: the numbers then do not hang on what the rules say today. */
const judge = (c) =>
	c.startsWith("git push") ? { asks: ["git-push"], passes: [] } : c.startsWith("rm") ? { asks: ["rm-recursive"], passes: [] } : c.startsWith("ls ~/.pi") ? { asks: [], passes: ["protected-config:read-config"] } : { asks: [], passes: [] };

test("counts asks by rule, role, requirement and decision; wait time estimated from the terminal's previous record", () => {
	const { stats } = analyze(LEDGER, { judge, simpleCommands });
	assert.equal(stats.asks, 5);
	assert.deepEqual(stats.decisions, { allowed: 3, denied: 1, "blocked-no-ui": 1, "auto-allowed": 1, blocked: 1 });
	assert.deepEqual(stats.autoAllowed, { "rm-recursive:rm-in-worktree": 1 });
	assert.deepEqual(stats.byRule, { "git-push": 1, "rm-recursive": 1, "protected-config": 1, secrets: 1, "secrets-read": 1 });
	assert.deepEqual(stats.byRole, { worker: 2, verifier: 2, dispatcher: 1 });
	assert.deepEqual(stats.byReq, { "20261201-alpha": 2, "20261201-beta": 2, "（不明）": 1 });
	assert.match(stats.wait.note, /估計值/);
	assert.deepEqual({ ...stats.wait, note: undefined }, { note: undefined, known: 4, medianMin: 3, maxMin: 4, over10Min: 0 });
});

test("reads each ask again: still asked, relaxed (by its approved label), cut at 300, not bash", () => {
	const { stats, asked } = analyze(LEDGER, { judge, simpleCommands });
	assert.deepEqual(stats.recheck, {
		stillAsks: 2, passes: 1, noLongerHits: 0, notBash: 1, truncated: 1,
		byOutcome: { "git-push → 還會問：git-push": 1, "rm-recursive → 還會問：rm-recursive": 1, "protected-config → 不問：protected-config:read-config": 1, "secrets → 不確定（截在 300 字；前段不命中）": 1 },
	});
	assert.deepEqual(stats.savings, { B1: 0, B2: 1, B4: 0, B5: 0 });
	assert.deepEqual(stats.categories, { "c 其他 | git-push": 1, "a rm-real-only | rm-recursive": 1, "b B2 | protected-config": 1, "? 截斷 | secrets": 1 });
	assert.deepEqual(stats.stalled, [{ req: "20261201-alpha", at: "2026-12-01T00:09:00.000Z", since: "2026-12-01T00:00:30.000Z", asks: 2, longestMin: 2 }]);
	assert.equal(asked.length, 5);
});

test("B4: an hc-remote ask the rule no longer hits counts as B4", () => {
	const rec = [gate(1, "w1", "worker", "hc-remote", "allowed", "shellcheck test/no-real-remote-ssh && echo ok")];
	assert.deepEqual(analyze(rec, { judge: () => ({ asks: [], passes: [] }), simpleCommands }).stats.savings, { B1: 0, B2: 0, B4: 1, B5: 0 });
	assert.deepEqual(analyze(rec, { judge: () => ({ asks: ["hc-remote"], passes: [] }), simpleCommands }).stats.savings, { B1: 0, B2: 0, B4: 0, B5: 0 });
});

test("shapes keep program names only", () => {
	assert.equal(shapeOf("cat /home/person/secret.txt | tee /home/person/x 2>&1", simpleCommands), "cat ; tee");
	assert.equal(shapeOf("python3 - <<'EOF'\nopen('/home/person/a','w')\nEOF", simpleCommands), "python3 [heredoc]");
	assert.equal(shapeOf("H=$(mkhome a); /home/person/bin/inst $H", simpleCommands), "mkhome ; inst [$(),$var]");
});

test("the current rules as judge: git push still asked, a read with 2>/dev/null no longer hit", async () => {
	const j = await defaultJudge();
	assert.deepEqual(j("git push origin x", "worker").asks, ["git-push"]);
	assert.deepEqual(j("ls ~/.pi/atrium 2>/dev/null", "verifier"), { asks: [], passes: [] });
});

test("the command line: summary without command text, details only where asked", () => {
	const file = join(T, "ledger.jsonl");
	writeFileSync(file, `${LEDGER.map((r) => JSON.stringify(r)).join("\n")}\nnot json\n`);
	const details = join(T, "details.md");
	const out = execFileSync(process.execPath, ["--no-warnings", SCRIPT, file, "--details", details], { encoding: "utf8", env: process.env });
	assert.match(out, /被問 5 次/);
	assert.match(out, /\| git-push allowed \| 1 \|/);
	for (const text of ["git push origin", "../elsewhere", "/home/someone", "cat .env"]) assert.ok(!out.includes(text), text);
	assert.match(readFileSync(details, "utf8"), /rm -rf \.\.\/elsewhere/);
	assert.ok(JSON.parse(execFileSync(process.execPath, ["--no-warnings", SCRIPT, file, "--json"], { encoding: "utf8" })).asks === 5);
	assert.match(render(analyze(LEDGER, { judge, simpleCommands }).stats, "x.jsonl"), /^# 權限確認統計：x\.jsonl/);
});

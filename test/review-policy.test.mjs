// lib/review-policy.ts: when a change may go without a reviewer (review.smallChangeLines, sensitive paths, weakened
// tests, anything unknown), and what a REVIEW.md concluded. A real git repo in the test folder for the size; no agent.
import "./no-real-remote.mjs"; // first: git and pi sessions kept to the test folders and local remotes
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, beforeEach, test } from "node:test";

const T = mkdtempSync(join(process.env.PIKIT_TEST_TMP ?? tmpdir(), "pi-atrium-review-policy-"));
after(() => rmSync(T, { recursive: true, force: true }));
for (const k of Object.keys(process.env)) if (k.startsWith("PI_ATRIUM_")) delete process.env[k];
const CONFIG = join(T, "atrium.json");
Object.assign(process.env, { PI_ATRIUM_CONFIG: CONFIG, PI_ATRIUM_DATA: join(T, "data") });

const { BINARY_LINES, changeSizeIn, parseNumstat, reviewOutcome, reviewReason, SENSITIVE } = await import("../extensions/lib/review-policy.ts");
const { loadConfig } = await import("../extensions/lib/config.ts");

beforeEach(() => {
	rmSync(CONFIG, { force: true });
	delete process.env.PI_ATRIUM_REVIEW_SMALL_CHANGE_LINES;
});

const size = (lines, ...files) => ({ lines, files });

test("parseNumstat: added plus deleted, every file; a binary file counts as large", () => {
	assert.deepEqual(parseNumstat("3\t1\tapp/a.rb\n0\t7\tdocs/b c.md\n"), size(11, "app/a.rb", "docs/b c.md"));
	assert.deepEqual(parseNumstat("-\t-\tlogo.png\n1\t0\ta.rb"), size(BINARY_LINES + 1, "logo.png", "a.rb"));
	assert.deepEqual(parseNumstat(""), size(0));
});

test("reviewReason: only a known, small change with nothing sensitive and no weakened tests goes without", () => {
	assert.equal(reviewReason(size(12, "app/models/coupon.rb", "test/coupon_test.rb"), 30, false), undefined);
	assert.equal(reviewReason(size(30, "README.md"), 30, false), undefined, "at most the limit");
	assert.match(reviewReason(size(31, "README.md"), 30, false), /31 行/);
	assert.match(reviewReason(size(12, "README.md"), null, false), /沒有設定/);
	assert.match(reviewReason(undefined, 30, false), /讀不到/);
	assert.match(reviewReason(size(0), 30, false), /沒有變更/);
	assert.match(reviewReason(size(2, "README.md"), 30, true), /測試可能被放寬/);
	assert.match(reviewReason(size(2, "README.md", "app/controllers/sessions_controller.rb"), 30, false), /敏感路徑 app\/controllers\/sessions_controller\.rb/);
});

test("SENSITIVE: who may do what, what runs elsewhere, what the project depends on; not ordinary code and docs", () => {
	const yes = [
		"app/models/auth.rb", "lib/oauth/client.ts", "src/login/form.tsx", "extensions/permission-gate.ts", "config/secrets.yml", "app/policies/order_policy.rb", "lib/token_store.py", "billing/invoice.go",
		"extensions/lib/sandbox.ts", "db/migrate/20260101_add_users.rb", "migrations/0002.py", "schema.sql", ".github/workflows/ci.yml", "Dockerfile", "docker/Dockerfile.prod", "compose.yaml", "docker-compose.override.yml",
		"infra/main.tf", ".env.example", "install.sh", "bin/deploy-prod.sh", "package.json", "web/package.json", "Gemfile", "requirements-dev.txt", "go.mod", "Cargo.toml", "pyproject.toml",
	];
	const no = ["README.md", "app/models/coupon.rb", "src/components/Button.tsx", "test/coupon_test.rb", "docs/usage.md", "extensions/board.ts", "roles/owner.md", "lib/format.py", "scripts/stats.mjs", "package-lock.json"];
	for (const f of yes) assert.ok(SENSITIVE.test(f), `sensitive: ${f}`);
	for (const f of no) assert.ok(!SENSITIVE.test(f), `not sensitive: ${f}`);
});

test("changeSizeIn: what HEAD changes since it left origin/main; undefined where git cannot tell", () => {
	const sh = (c, cwd) => execSync(c, { cwd, stdio: "pipe", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } });
	const repo = join(T, "shop");
	mkdirSync(repo, { recursive: true });
	sh(`git init -q --bare -b main ${T}/shop.git`, T);
	sh(`git init -q -b main && git remote add origin ${T}/shop.git`, repo);
	writeFileSync(join(repo, "a.rb"), "1\n2\n3\n");
	sh("git add . && git commit -qm init && git push -q origin main && git checkout -q -b feat/x", repo);
	assert.deepEqual(changeSizeIn(repo, "origin/main"), size(0));
	writeFileSync(join(repo, "a.rb"), "1\n2 changed\n3\n4\n");
	writeFileSync(join(repo, "b.rb"), "x\n");
	sh("git add . && git commit -qm change", repo);
	assert.deepEqual(changeSizeIn(repo, "origin/main"), size(4, "a.rb", "b.rb"));
	assert.equal(changeSizeIn(repo, "origin/nope"), undefined);
	assert.equal(changeSizeIn(join(T, "missing"), "origin/main"), undefined);
});

test("reviewOutcome: the conclusion, the items under 必須修 and the two 建議 headings; 無 and empty lists count as none", () => {
	const md = (verdict, must, checks = "", advice = "") => `# Review：feat/x\n結論：${verdict}\n## 完成定義逐條對照\n- 1 成立\n- 2 成立\n## 必須修\n${must}\n## 建議補上的檢查\n${checks}\n## 建議（不擋 merge）\n${advice}\n## 給記憶的建議\n- 記一下\n`;
	assert.deepEqual(reviewOutcome(md("需要修改", "- a.rb:3，問題，理由\n- b.rb:9，問題，理由\n  接續說明\n1. c.rb:1，問題", "- 補一個測試", "- 命名\n* 註解")), { verdict: "fix", mustFix: 3, suggestions: 3 });
	assert.deepEqual(reviewOutcome(md("可以 merge", "- （無）", "無", "- 沒有")), { verdict: "merge", mustFix: 0, suggestions: 0 });
	assert.deepEqual(reviewOutcome(md("可以merge", "", "", "")), { verdict: "merge", mustFix: 0, suggestions: 0 });
	assert.deepEqual(reviewOutcome(md("可以 merge / 需要修改", "- x")), { verdict: "fix", mustFix: 1, suggestions: 0 }, "the template left as it is: not a pass");
	assert.deepEqual(reviewOutcome("隨便寫的"), { verdict: "unknown", mustFix: 0, suggestions: 0 });
});

test("review.smallChangeLines: null by default; atrium.json and the environment variable (none: off); a wrong value is an error", () => {
	assert.equal(loadConfig().config.review.smallChangeLines, null);
	writeFileSync(CONFIG, JSON.stringify({ review: { smallChangeLines: 30 } }));
	assert.equal(loadConfig().config.review.smallChangeLines, 30);
	process.env.PI_ATRIUM_REVIEW_SMALL_CHANGE_LINES = "none";
	assert.equal(loadConfig().config.review.smallChangeLines, null);
	process.env.PI_ATRIUM_REVIEW_SMALL_CHANGE_LINES = "50";
	assert.equal(loadConfig().config.review.smallChangeLines, 50);
	process.env.PI_ATRIUM_REVIEW_SMALL_CHANGE_LINES = "few";
	assert.match(loadConfig().error ?? "", /PI_ATRIUM_REVIEW_SMALL_CHANGE_LINES/);
	delete process.env.PI_ATRIUM_REVIEW_SMALL_CHANGE_LINES;
	for (const bad of [{ review: { smallChangeLines: 0 } }, { review: { smallChangeLines: "30" } }, { review: { lines: 30 } }, { review: 30 }]) {
		writeFileSync(CONFIG, JSON.stringify(bad));
		assert.ok(loadConfig().error, JSON.stringify(bad));
	}
});

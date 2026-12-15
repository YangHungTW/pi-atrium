// What a branch did to the tests (extensions/lib/test-changes.ts): on a scratch git repo, a branch that deletes a test,
// takes an assertion out and adds a skip is flagged; one that only adds a test is not; a branch with no test is silent.
import "./no-real-remote.mjs"; // first: git and pi sessions kept to the test folders and local remotes
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const T = await import("../extensions/lib/test-changes.ts");

let failures = 0;
function check(name, cond, extra = "") {
	if (!cond) failures++;
	console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : `  ${extra}`}`);
}

for (const p of ["test/a.test.ts", "src/x.spec.js", "pkg/thing_test.go", "tests/test_api.py", "e2e/flow.ts", "__tests__/b.js"]) check(`test path: ${p}`, T.isTestPath(p));
for (const p of ["src/verify.ts", "README.md", "src/testing.ts"]) check(`not a test path: ${p}`, !T.isTestPath(p));

const dir = mkdtempSync(join(tmpdir(), "pikit-tc-"));
const git = (...a) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@t", ...a], { encoding: "utf8" });
try {
	git("init", "-q", "-b", "main");
	mkdirSync(join(dir, "test"));
	writeFileSync(join(dir, "test", "a.test.ts"), `test("a", () => {\n  assert.equal(f(1), 2);\n  assert.equal(f(2), 4);\n});\n`);
	writeFileSync(join(dir, "test", "b.test.ts"), `test("b", () => { assert.ok(true); });\n`);
	writeFileSync(join(dir, "app.ts"), "export const f = (x) => x * 2;\n");
	git("add", "-A");
	git("commit", "-qm", "base");

	git("checkout", "-qb", "req/loosen");
	writeFileSync(join(dir, "test", "a.test.ts"), `test.skip("a", () => {\n  assert.equal(f(1), 2);\n});\n`);
	rmSync(join(dir, "test", "b.test.ts"));
	git("add", "-A");
	git("commit", "-qm", "make it pass");
	const t = T.testChangesIn(dir, "main");
	check("loosened: the deleted test is named", JSON.stringify(t?.deleted) === '["test/b.test.ts"]', JSON.stringify(t));
	check("loosened: assertions taken out are counted", t?.removedAsserts === 2 && t?.addedAsserts === 0, JSON.stringify(t));
	check("loosened: the skip is counted", t?.addedSkips === 1);
	check("loosened: flagged", T.testsWeakened(t));
	check("loosened: the note warns and names it", /^⚠ 測試可能被放寬：.*刪掉 test\/b\.test\.ts.*skip/.test(T.testNote(t)), T.testNote(t));
	check("loosened: the PR footer has a section", /^\n### 測試變更\n- ⚠/.test(T.testFooter(t)));

	git("checkout", "-qb", "req/adds", "main");
	writeFileSync(join(dir, "test", "c.test.ts"), `test("c", () => { assert.equal(f(3), 6); });\n`);
	git("add", "-A");
	git("commit", "-qm", "a test");
	const added = T.testChangesIn(dir, "main");
	check("a test added: not flagged", added && !T.testsWeakened(added), JSON.stringify(added));
	check("a test added: said plainly", /^測試：改到 1 個測試檔/.test(T.testNote(added)), T.testNote(added));

	git("checkout", "-qb", "req/code", "main");
	writeFileSync(join(dir, "app.ts"), "export const f = (x) => x + x;\n");
	git("add", "-A");
	git("commit", "-qm", "code only");
	const none = T.testChangesIn(dir, "main");
	check("no test touched: nothing said", T.testNote(none) === "" && T.testFooter(none) === "");
	check("git cannot tell (unknown base): undefined, and nothing said", T.testChangesIn(dir, "origin/nope") === undefined && T.testNote(undefined) === "");
} finally {
	rmSync(dir, { recursive: true, force: true });
}

if (failures) {
	console.log(`\n${failures} failed`);
	process.exit(1);
}

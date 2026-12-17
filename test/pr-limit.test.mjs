// The PR size limit: test files are not counted unless countTests says so (board.ts measure, lib/test-changes.ts
// isTestPath), and a project that sets no limit of its own takes the person's from atrium.json (lib/config.ts
// prLimit, lib/project.ts defaultPrLimit). Strings and a settings file only: no git, no agent.
import "./no-real-remote.mjs"; // first: git and pi sessions kept to the test folders and local remotes
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, beforeEach, test } from "node:test";

const T = mkdtempSync(join(process.env.PIKIT_TEST_TMP ?? tmpdir(), "pi-atrium-pr-limit-"));
after(() => rmSync(T, { recursive: true, force: true }));
for (const k of Object.keys(process.env)) if (k.startsWith("PI_ATRIUM_")) delete process.env[k];
const CONFIG = join(T, "atrium.json");
Object.assign(process.env, { PI_ATRIUM_CONFIG: CONFIG, PI_ATRIUM_DATA: join(T, "data") });

const { loadConfig } = await import("../extensions/lib/config.ts");
const { DEFAULT_PR_LIMIT, loadProject } = await import("../extensions/lib/project.ts");
const { measure } = await import("../extensions/board.ts");

const ENV = ["PI_ATRIUM_PR_MAX_LINES", "PI_ATRIUM_PR_MAX_FILES", "PI_ATRIUM_PR_COUNT_TESTS"];
beforeEach(() => {
	rmSync(CONFIG, { force: true });
	for (const k of ENV) delete process.env[k];
});

const NUMSTAT = [
	"30\t10\tapp/models/coupon.rb",
	"5\t0\tlib/format.ts",
	"200\t40\ttest/coupon_test.rb",
	"120\t0\tsrc/components/Button.test.tsx",
	"80\t0\tspec/models/coupon_spec.rb",
	"60\t0\tpkg/store/store_test.go",
	"50\t0\ttests/test_api.py",
	"900\t900\tpackage-lock.json",
	"-\t-\tapp/assets/logo.png",
	"3\t1\tapp/{old => new}/name.rb",
	"7\t0\ttest/old_test.rb => lib/contest.rb",
].join("\n");

test("measure: test files count neither as lines nor as files by default; excluded files as before; a renamed file by its new path", () => {
	const size = measure(NUMSTAT, DEFAULT_PR_LIMIT.exclude, false);
	assert.deepEqual(size, { added: 45, deleted: 11, lines: 56, files: 5, excluded: 1, tests: 5 });
});

test("measure: with countTests every test file counts; called without it (older callers) too", () => {
	const all = { added: 555, deleted: 51, lines: 606, files: 10, excluded: 1, tests: 0 };
	assert.deepEqual(measure(NUMSTAT, DEFAULT_PR_LIMIT.exclude, true), all);
	assert.deepEqual(measure(NUMSTAT, DEFAULT_PR_LIMIT.exclude), all);
	assert.deepEqual(measure("10\t0\ttest/a_test.rb", [], false), { added: 0, deleted: 0, lines: 0, files: 0, excluded: 0, tests: 1 }, "only tests: not an empty diff (tests: 1)");
});

test("atrium.json prLimit: 400 lines, 20 files, tests not counted by default; the file and the environment variables; a wrong value is an error", () => {
	assert.deepEqual(loadConfig().config.prLimit, { maxLines: 400, maxFiles: 20, countTests: false });
	assert.equal(DEFAULT_PR_LIMIT.countTests, false);
	writeFileSync(CONFIG, JSON.stringify({ prLimit: { maxLines: 1000, countTests: true } }));
	assert.deepEqual(loadConfig().config.prLimit, { maxLines: 1000, maxFiles: 20, countTests: true });
	Object.assign(process.env, { PI_ATRIUM_PR_MAX_LINES: "600", PI_ATRIUM_PR_MAX_FILES: "30", PI_ATRIUM_PR_COUNT_TESTS: "false" });
	assert.deepEqual(loadConfig().config.prLimit, { maxLines: 600, maxFiles: 30, countTests: false });
	process.env.PI_ATRIUM_PR_MAX_LINES = "lots";
	assert.match(loadConfig().error ?? "", /PI_ATRIUM_PR_MAX_LINES/);
	process.env.PI_ATRIUM_PR_MAX_LINES = "600";
	process.env.PI_ATRIUM_PR_COUNT_TESTS = "yes";
	assert.match(loadConfig().error ?? "", /PI_ATRIUM_PR_COUNT_TESTS/);
	for (const k of ENV) delete process.env[k];
	for (const bad of [{ prLimit: { maxLines: 0 } }, { prLimit: { maxFiles: "20" } }, { prLimit: { countTests: 1 } }, { prLimit: { lines: 5 } }, { prLimit: 400 }]) {
		writeFileSync(CONFIG, JSON.stringify(bad));
		assert.ok(loadConfig().error, JSON.stringify(bad));
	}
});

test("a project's limit: its own prLimit first, the person's from atrium.json for what it leaves out, then the defaults", async () => {
	writeFileSync(CONFIG, JSON.stringify({ prLimit: { maxLines: 1000, maxFiles: 50 } }));
	const noGit = async () => ({ code: 1, stdout: "", stderr: "not a repo" });
	const bare = join(T, "bare");
	const own = join(T, "own");
	for (const d of [bare, own]) mkdirSync(join(d, ".pi-task"), { recursive: true });
	writeFileSync(join(bare, ".pi-task/project.json"), JSON.stringify({ branchFrom: "main" }));
	writeFileSync(join(own, ".pi-task/project.json"), JSON.stringify({ prLimit: { maxLines: 250, countTests: true, exclude: ["docs/**"] } }));
	const a = (await loadProject(noGit, bare)).config.prLimit;
	assert.deepEqual([a.maxLines, a.maxFiles, a.countTests], [1000, 50, false]);
	assert.deepEqual(a.exclude, DEFAULT_PR_LIMIT.exclude);
	const b = (await loadProject(noGit, own)).config.prLimit;
	assert.deepEqual([b.maxLines, b.maxFiles, b.countTests, b.exclude], [250, 50, true, ["docs/**"]]);
	const none = (await loadProject(noGit, join(T, "nothing"))).config.prLimit;
	assert.deepEqual([none.maxLines, none.maxFiles, none.countTests], [1000, 50, false]);
});

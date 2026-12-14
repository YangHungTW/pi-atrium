/**
 * What a branch did to the tests. An agent told to make the checks pass can make them pass by deleting a test,
 * taking an assertion out or marking one skipped; the gate and the verifier then see green. This reads the diff
 * against where the branch left its base and says so: the verifier and the reviewer are told to look there
 * first, and the PR footer carries it for the person.
 *
 * Counted from the diff alone, so it is a pointer for a person to look at, never a verdict: a test moved or
 * rewritten can look the same. No pi imports: test/test-changes.test.mjs runs it on a scratch repo.
 */
import { execFileSync } from "node:child_process";

export interface TestChanges {
	/** test files the branch changes (at most 30 listed) */
	files: string[];
	/** test files the branch deletes */
	deleted: string[];
	removedAsserts: number;
	addedAsserts: number;
	/** skip / only / todo / xit / @pytest.mark.skip … added */
	addedSkips: number;
}

export function isTestPath(path: string): boolean {
	return (
		/(^|\/)(tests?|__tests__|spec|specs|e2e)\//i.test(path) ||
		/\.(test|spec)\.[cm]?[jt]sx?$/i.test(path) ||
		/(_test\.(go|py|rb)|_spec\.rb)$/i.test(path) ||
		/(^|\/)test_[^/]*\.py$/i.test(path)
	);
}

const ASSERT = /\b(assert\w*|expect|should|deepEqual|strictEqual|toBe\w*|toEqual|toMatch\w*|toThrow\w*|assertEquals|assertTrue|assertFalse)\b/;
const SKIP = /(\b(it|test|describe|suite)\.(skip|only|todo)\s*\(|\bx(it|describe|test)\s*\(|\{\s*skip\s*:\s*true|\bt\.skip\s*\(|@pytest\.mark\.(skip|xfail)|@(Disabled|Ignore)\b|\bpending\s*\()/;

/** Read from git's output: `numstat` and `nameStatus` of the range, and `-U0` of its test files. */
export function parseTestChanges(numstat: string, nameStatus: string, patch: string): TestChanges {
	const files: string[] = [];
	const deleted: string[] = [];
	for (const row of numstat.split("\n").filter(Boolean)) {
		const path = row.split("\t")[2];
		if (path && isTestPath(path)) files.push(path);
	}
	for (const row of nameStatus.split("\n").filter(Boolean)) {
		const [s, path] = row.split("\t");
		if (s === "D" && path && isTestPath(path)) deleted.push(path);
	}
	let removedAsserts = 0;
	let addedAsserts = 0;
	let addedSkips = 0;
	for (const l of patch.split("\n")) {
		if (l.startsWith("+++") || l.startsWith("---")) continue;
		if (l.startsWith("-") && ASSERT.test(l)) removedAsserts++;
		if (l.startsWith("+") && ASSERT.test(l)) addedAsserts++;
		if (l.startsWith("+") && SKIP.test(l)) addedSkips++;
	}
	return { files: files.slice(0, 30), deleted, removedAsserts, addedAsserts, addedSkips };
}

/** What HEAD of `dir` does to the tests since it left `base` (e.g. origin/main). Undefined when git cannot tell. */
export function testChangesIn(dir: string, base: string): TestChanges | undefined {
	const git = (args: string[]) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", timeout: 30_000, maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] });
	try {
		const range = `${base}...HEAD`;
		const numstat = git(["diff", "--numstat", "--no-renames", range]);
		const nameStatus = git(["diff", "--name-status", "--no-renames", range]);
		const tests = numstat
			.split("\n")
			.map((r) => r.split("\t")[2])
			.filter((p): p is string => !!p && isTestPath(p))
			.slice(0, 200);
		const patch = tests.length ? git(["diff", "-U0", "--no-renames", range, "--", ...tests]) : "";
		return parseTestChanges(numstat, nameStatus, patch);
	} catch {
		return undefined;
	}
}

/** Tests gone, fewer assertions than before, or a skip added: worth a look before trusting a green run. */
export function testsWeakened(t: TestChanges): boolean {
	return t.deleted.length > 0 || t.removedAsserts > t.addedAsserts || t.addedSkips > 0;
}

/** The changes in a line ("" when the branch touches no test). */
export function testNote(t: TestChanges | undefined): string {
	if (!t || (!t.files.length && !t.deleted.length)) return "";
	const said = [
		`改到 ${t.files.length} 個測試檔`,
		t.deleted.length ? `刪掉 ${t.deleted.join("、")}` : "",
		`斷言 -${t.removedAsserts} / +${t.addedAsserts} 行`,
		t.addedSkips ? `新加了 ${t.addedSkips} 處 skip / only` : "",
	]
		.filter(Boolean)
		.join("，");
	return testsWeakened(t) ? `⚠ 測試可能被放寬：${said}。先看這部分：是需求要的，還是為了讓檢查通過？` : `測試：${said}。`;
}

/** The PR footer's section ("" when the branch touches no test). */
export function testFooter(t: TestChanges | undefined): string {
	const note = testNote(t);
	return note ? `\n### 測試變更\n- ${note}\n` : "";
}

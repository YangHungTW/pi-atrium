// A requirement's branch name (lib/branch-name.ts): feat/<ticket->id by default, the person's own name taken as given
// when git takes it, never a base, main/master or another requirement's, and no rename once a PR was opened from it.
// The end to end (req_update ticket/branch, req_branch renaming the local branch and its worktree) is in
// test/worktree-only.test.mjs. Runs alone (node --test test/branch-name.test.mjs).
import assert from "node:assert/strict";
import { test } from "node:test";
import "./no-real-remote.mjs";

const { branchNameProblem, defaultBranch, newBranchProblem, pushTargetProblem, renameProblem, ticketPart } = await import("../extensions/lib/branch-name.ts");
const { callSummary } = await import("../extensions/lib/tool-views.ts");

test("defaultBranch: feat/<ticket->id, the ticket optional and cleaned", () => {
	assert.equal(defaultBranch("20261217-add-coupon"), "feat/20261217-add-coupon");
	assert.equal(defaultBranch("20261217-add-coupon", "PROJ-123"), "feat/PROJ-123-20261217-add-coupon");
	assert.equal(defaultBranch("20261217-add-coupon", "  #PROJ 123 "), "feat/PROJ-123-20261217-add-coupon");
	assert.equal(defaultBranch("20261217-add-coupon", "   "), "feat/20261217-add-coupon");
	assert.equal(ticketPart("ab_12"), "ab_12");
});

test("branchNameProblem: what git takes as a branch name passes, the rest says why", () => {
	for (const ok of ["feat/x", "hotfix/Login_Timeout.v2", "release-1.2/fix", "a"]) assert.equal(branchNameProblem(ok), undefined, ok);
	for (const bad of ["", "feat/../x", "feat//x", "/x", "x/", "x.", "-x", "x y", "x~1", "x^", "x:y", "x?", "x*", "x[", "x\\y", "x@{1}", "feat/.hidden", "x.lock", "x/y.lock/z", "中文", "x".repeat(201)])
		assert.ok(branchNameProblem(bad), JSON.stringify(bad));
});

test("newBranchProblem and pushTargetProblem: never a base, main/master/HEAD, another requirement's", () => {
	assert.equal(newBranchProblem("feat/x", ["main", "staging"], ["feat/y"]), undefined);
	assert.match(newBranchProblem("staging", ["main", "staging"], []), /base/);
	assert.match(newBranchProblem("master", [], []), /base/);
	assert.match(newBranchProblem("feat/y", [], ["feat/y"]), /別的需求/);
	assert.equal(pushTargetProblem("req/20261216-old", ["main"]), undefined, "an old req/<id> branch still pushes");
	assert.match(pushTargetProblem("HEAD", []), /不能推/);
	assert.match(pushTargetProblem("feat/y", [], ["feat/y"]), /別的需求/);
});

test("renameProblem: until a PR was opened from the branch; the same name, a base, another's or a bad name refused", () => {
	const r = { branch: "feat/20261217-x", prs: {} };
	assert.equal(renameProblem(r, "feature/JIRA-7", ["main"], []), undefined);
	assert.match(renameProblem(r, "feat/20261217-x", [], []), /已經是/);
	assert.match(renameProblem(r, "main", ["main"], []), /base/);
	assert.match(renameProblem(r, "feat/y", [], ["feat/y"]), /別的需求/);
	assert.match(renameProblem(r, "a b", [], []), /只能用/);
	const withPr = { ...r, prs: { staging: { url: "https://github.com/acme/shop/pull/9" } } };
	const why = renameProblem(withPr, "feature/JIRA-7", [], []);
	assert.match(why, /pull\/9/);
	assert.match(why, /PR 斷掉/);
});

test("req_branch reads as the requirement and its new name in the transcript", () => {
	assert.equal(callSummary("req_branch", { id: "20261217-x", branch: "feature/JIRA-7" }), "20261217-x → feature/JIRA-7");
	assert.equal(callSummary("req_branch", { id: "20261217-x", ticket: "T-1" }), "20261217-x → ticket T-1");
});

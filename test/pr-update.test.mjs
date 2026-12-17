// open_pr on a PR that is open already (board.ts, lib/pr-update.ts): a plain push when origin's branch is an
// ancestor, a rewrite only after a dialog of its own and with --force-with-lease at the commit seen before asking;
// the checked commit is pushed, to the requirement's own branch only, under the strictest rule of the PRs sharing the branch; nothing
// pushed when up to date, merged, closed, unknown, or a check fails. Local bare remote, fake gh and hc, fake pi.
// Run on its own (node --test test/pr-update.test.mjs, no PIKIT_TEST_*) it makes a throwaway area of its own.
import { execFile, execSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

if (!process.env.PIKIT_TEST_TMP || !process.env.PIKIT_TEST_HOME) {
	const area = realpathSync(mkdtempSync(join(tmpdir(), "pr-update-")));
	Object.assign(process.env, { PIKIT_TEST_HOME: `${area}/home`, PIKIT_TEST_TMP: `${area}/tmp` });
}
mkdirSync(process.env.PIKIT_TEST_TMP, { recursive: true });
await import("./no-real-remote.mjs");

const T = `${process.env.PIKIT_TEST_TMP}/pr-update`;
rmSync(T, { recursive: true, force: true });
mkdirSync(`${T}/bin`, { recursive: true });
for (const k of Object.keys(process.env)) if (k.startsWith("PI_ATRIUM_") || k === "HC_TERMINAL_ID" || k === "PIKIT_TEST_SKIP_VERIFY") delete process.env[k];
Object.assign(process.env, { PI_ATRIUM_DATA: `${T}/data`, PI_ATRIUM_CONFIG: `${T}/atrium.json`, PI_ATRIUM_ROLE: "owner", PI_ATRIUM_WATCH_EVERY_MS: "0", PATH: `${T}/bin:${process.env.PATH}` });
for (const k of ["GIT_AUTHOR_NAME", "GIT_AUTHOR_EMAIL", "GIT_COMMITTER_NAME", "GIT_COMMITTER_EMAIL"]) process.env[k] = "t";
// fake gh: `pr view` answers the state in gh-state (FAIL: an error), `pr create` a URL
writeFileSync(`${T}/gh-state`, "OPEN"); writeFileSync(`${T}/bin/gh`, `#!/bin/sh\ns=$(cat ${T}/gh-state)\n[ "$s" = FAIL ] && { echo "gh: boom" >&2; exit 1; }\n[ "$1 $2" = "pr view" ] && echo "$s"\n[ "$1 $2" = "pr create" ] && echo https://github.com/acme/shop/pull/2\nexit 0\n`);
chmodSync(`${T}/bin/gh`, 0o755);

const sh = (c, cwd) => execSync(c, { cwd, stdio: "pipe" }).toString().trim();
const [BARE, REPO, WT, ID] = [`${T}/remotes/shop.git`, `${T}/projects/shop`, `${T}/wt/shop-pr`, "20261216-pr"];
const BRANCH = `req/${ID}`;
mkdirSync(`${REPO}/.pi-task`, { recursive: true });
sh(`git init -q --bare -b main ${BARE}`);
sh(`git init -q -b main && git remote add origin ${BARE}`, REPO);
writeFileSync(`${REPO}/README.md`, "# Shop\n");
sh("git add . && git commit -qm init && git push -q origin main && git push -q origin main:staging", REPO);
const envs = [{ name: "staging", base: "staging" }, { name: "prod", base: "main" }];
writeFileSync(`${REPO}/.pi-task/project.json`, JSON.stringify({ provider: "github", gate: { commands: ["test ! -f BROKEN"], full: [`echo f >> ${T}/full.count`, "test ! -f FULLBROKEN"] }, prLimit: { maxLines: 50, maxFiles: 5 }, environments: envs }));
sh(`git worktree add -q -b ${BRANCH} ${WT} main`, REPO);
const commit = (file, msg, lines = 1) => {
	writeFileSync(`${WT}/${file}`, Array.from({ length: lines }, (_, i) => `${msg} ${i}`).join("\n") + "\n");
	sh(`git add ${file} && git commit -qm '${msg}'`, WT);
	return sh("git rev-parse HEAD", WT);
};
const c1 = commit("a.txt", "First change");
sh(`git push -q origin HEAD:${BRANCH}`, WT); // what the first open_pr pushed
const refs = () => sh("git for-each-ref --format='%(refname) %(objectname)'", BARE);
const remoteAt = () => sh(`git rev-parse refs/heads/${BRANCH}`, BARE);
const others = () => refs().split("\n").filter((l) => !l.startsWith(`refs/heads/${BRANCH} `)).join("\n");
const OTHERS = others();

const { readReq, writeReq } = await import("../extensions/lib/board-store.ts");
const { recordAcceptance } = await import("../extensions/lib/acceptance.ts");
const { LEDGER_DIR } = await import("../extensions/lib/common.ts");
const { takeOutbox } = await import("../extensions/lib/outbox.ts");
const { droppedText, pushArgs, pushTargetProblem } = await import("../extensions/lib/pr-update.ts");

const [AT, URL1] = ["2026-12-16T10:00:00.000Z", "https://github.com/acme/shop/pull/1"];
writeReq({
	id: ID, project: "shop", projectPath: REPO, title: "PR 更新", status: "in_pr", branch: BRANCH, worktree: WT, created: AT, updated: AT, verified: {}, history: [],
	spec: { kind: "feature", goal: "g", guardrails: [], done: ["能更新"], checks: [], constraints: [] },
	prs: { staging: { url: URL1, base: "staging", opened: AT, lines: 1, files: 1, commit: c1 } },
});
const edit = (fn) => { const r = readReq("shop", ID); fn(r); writeReq(r); };
const accept = (at = sh("git rev-parse HEAD", WT)) => edit((r) => recordAcceptance(r, { verdict: "pass", items: [{ done: 1, pass: true, how: "h", evidence: ["e"] }] }, AT, at, "v"));

let failures = 0;
const check = (name, cond, extra = "") => (cond || failures++, console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : `  ${extra}`}`));
const show = (x) => JSON.stringify(x);
const ledger = (type) => readdirSync(LEDGER_DIR).filter((f) => f.endsWith(".jsonl"))
	.flatMap((f) => readFileSync(join(LEDGER_DIR, f), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l))).filter((e) => e.type === type);
const exec = (cmd, args, opts = {}) => cmd === "hc" || cmd === "herdr-app"
	? Promise.resolve({ code: 1, stdout: "", stderr: "fake", killed: false })
	: new Promise((res) => execFile(cmd, args, { cwd: opts.cwd, timeout: opts.timeout, maxBuffer: 1 << 24 }, (e, stdout, stderr) => res({ code: e ? (typeof e.code === "number" ? e.code : 1) : 0, stdout, stderr, killed: false })));
const tools = {};
(await import("../extensions/board.ts")).default({ registerTool: (t) => (tools[t.name] = t), registerCommand() {}, on() {}, exec, sendMessage() {} });
/** open_pr; answer(title, detail) answers each dialog (gate dialogs: yes); ui false: no interactive UI. */
async function openPr(env = "staging", { ui = true, answer = () => true } = {}) {
	const dialogs = [];
	const confirm = async (title, detail) => (dialogs.push({ title, detail }), /閘門/.test(title) ? true : answer(title, detail));
	const out = await tools.open_pr.execute("id", { id: ID, env, title: "PR 更新", body: "b" }, undefined, undefined, { cwd: REPO, hasUI: ui, ui: { confirm } });
	return { said: out.content[0].text, dialogs };
}

// 0. the pieces ---------------------------------------------------------------------------------------
check("push: the approved commit (not HEAD) to the req branch only, no tags", show(pushArgs("/w", BRANCH, "c0ffee")) === show(["-C", "/w", "push", "--no-follow-tags", "origin", `c0ffee:refs/heads/${BRANCH}`]));
check("rewrite: --force-with-lease with the commit seen, never --force", show(pushArgs("/w", BRANCH, "c0ffee", "abc")) === show(["-C", "/w", "push", "--no-follow-tags", `--force-with-lease=refs/heads/${BRANCH}:abc`, "origin", `c0ffee:refs/heads/${BRANCH}`]));
check(
	"push target: the requirement's own branch, any valid name; never a base, main/master, another requirement's, or a name git refuses",
	pushTargetProblem(BRANCH, ["main", "staging"]) === undefined &&
		pushTargetProblem("feat/PROJ-1-20261217-x", ["main"]) === undefined &&
		/base/.test(pushTargetProblem("main", []) ?? "") &&
		/base/.test(pushTargetProblem(BRANCH, [BRANCH]) ?? "") &&
		/別的需求/.test(pushTargetProblem("feat/other", [], ["feat/other"]) ?? "") &&
		/git/.test(pushTargetProblem("feat/../x", []) ?? ""),
);
const many = droppedText({ dropped: Array.from({ length: 10 }, (_, i) => ({ hash: `h${i}`, title: `t${i}` })), total: 14 });
check("dropped commits: the first ones listed, the rest counted", many.includes("- h0 t0") && many.includes("- h9 t9") && many.includes("還有 4 個（共 14 個）"), many);

// 1. nothing to push, or not allowed to ------------------------------------------------------------------
accept();
let r = await openPr();
check("up to date: said so, nothing asked, nothing pushed", r.said.includes("已是最新") && r.dialogs.length === 0 && remoteAt() === c1, r.said);
const c2 = commit("b.txt", "Fix review"); accept();
for (const [state, word] of [["MERGED", "merge"], ["CLOSED", "CLOSED"], ["FAIL", "查不到"]]) {
	writeFileSync(`${T}/gh-state`, state);
	r = await openPr();
	check(`PR ${state}: not pushed`, r.said.includes(word) && r.said.includes("不推") && remoteAt() === c1, r.said);
}
writeFileSync(`${T}/gh-state`, "OPEN");
writeFileSync(`${WT}/a.txt`, "dirty\n");
r = await openPr();
check("uncommitted changes: not pushed", r.said.includes("未 commit") && remoteAt() === c1, r.said);
sh("git checkout -- a.txt", WT); accept(c1);
r = await openPr();
check("not accepted at this commit: not pushed", r.said.includes("還不能開") && remoteAt() === c1, r.said);
commit("big.txt", "Too big", 80); accept(); r = await openPr();
check("too large: not pushed", r.said.includes("PR 太大") && remoteAt() === c1, r.said); sh("git reset -q --hard HEAD~1", WT);
const fullRuns = () => (existsSync(`${T}/full.count`) ? readFileSync(`${T}/full.count`, "utf8").split("\n").filter(Boolean).length : 0);
check("(the full gate has not run: nothing got past the checks before it)", fullRuns() === 0);
commit("BROKEN", "Break the gate"); accept(); r = await openPr();
check("gate fails: not pushed, and the full gate (gate.full) is not run", r.said.includes("檢查沒過") && remoteAt() === c1 && fullRuns() === 0, r.said); sh("git reset -q --hard HEAD~1", WT);
commit("FULLBROKEN", "Break the full gate"); accept(); r = await openPr();
check("full gate fails: it ran once the gate passed, and nothing is pushed", r.said.includes("完整閘門沒過") && r.said.includes("test ! -f FULLBROKEN") && remoteAt() === c1 && fullRuns() === 1, r.said); sh("git reset -q --hard HEAD~1", WT); accept();
r = await openPr("staging", { answer: () => false });
check("person says no: not pushed", r.said.includes("沒有核准更新") && remoteAt() === c1, r.said);

// 2. a plain update -----------------------------------------------------------------------------------------
takeOutbox();
r = await openPr();
const board = () => readReq("shop", ID);
check("ancestor: asked once (update, no rewrite dialog), pushed", r.dialogs.length === 1 && r.dialogs[0].title.includes("更新 staging PR") && remoteAt() === c2, show(r.dialogs) + r.said);
check("… said with the commit", r.said.includes(`已更新 staging PR ${URL1} 到 ${c2.slice(0, 12)}`), r.said);
check("… the board's PR is at it", board().prs.staging.commit === c2);
check("… ledger pr-update", ledger("pr-update").some((e) => e.from === c1 && e.to === c2 && e.force === false));
check("… the dispatcher is told", takeOutbox().some((e) => e.text.includes(`已更新 staging PR ${URL1} 到 ${c2.slice(0, 12)}`)));

// 3. a rewrite (rebase): its own dialog, the person's answer, the lease ---------------------------------------
sh("git reset -q --hard HEAD~1", WT);
const c3 = commit("b.txt", "Fix review, rebased"); accept();
r = await openPr("staging", { answer: (t) => !t.includes("改寫") });
const force = r.dialogs.find((d) => d.title.includes("會改寫已推的歷史"));
check("rewrite: a dialog of its own listing the commit that leaves origin", !!force && force.detail.includes(`${c2.slice(0, 12)} Fix review`) && force.detail.includes("merge"), show(r.dialogs));
check("rewrite refused: origin unchanged", r.said.includes("沒有同意") && remoteAt() === c2, r.said);
check("… ledger pr-force-push: from, to, dropped, denied", ledger("pr-force-push").some((e) => e.decision === "denied" && e.from === c2 && e.to === c3 && e.dropped[0]?.hash === c2.slice(0, 12)), show(ledger("pr-force-push")));
edit((x) => (x.plan = { at: AT, via: "confirm" })); // staging opens without asking now: the rewrite still asks
r = await openPr("staging", { ui: false });
check("no UI (staging update auto-approved): the rewrite is not pushed", r.said.includes("沒有互動介面") && remoteAt() === c2 && ledger("pr-force-push").some((e) => e.decision === "not-asked"), r.said);
// someone else pushes to the branch after the person agreed: the lease fails, nothing is overwritten
sh(`git clone -q -b ${BRANCH} ${BARE} ${T}/other`);
let theirs = "";
r = await openPr("staging", { answer: () => {
	writeFileSync(`${T}/other/c.txt`, "theirs\n");
	sh("git add c.txt && git commit -qm Theirs && git push -q origin HEAD", `${T}/other`);
	theirs = sh("git rev-parse HEAD", `${T}/other`);
	return true;
} });
check("lease: origin moved after the dialog → rejected, theirs kept", r.said.includes("lease") && remoteAt() === theirs && theirs !== c3, r.said);
check("… ledger: approved, not pushed", ledger("pr-force-push").some((e) => e.decision === "approved" && e.pushed === false));
r = await openPr();
check("rewrite agreed (staging, plan approved): only the rewrite dialog, origin is HEAD", r.dialogs.length === 1 && r.dialogs[0].title.includes("改寫") && remoteAt() === c3 && r.said.includes("已更新"), show(r.dialogs) + r.said);
check("… ledger: approved and pushed, the update marked force", ledger("pr-force-push").some((e) => e.decision === "approved" && e.pushed === true && e.from === theirs) && ledger("pr-update").some((e) => e.to === c3 && e.force === true));

// 4. opening prod: the commit that was checked is pushed, not one made meanwhile ---------------------------------
const URL2 = "https://github.com/acme/shop/pull/2";
edit((x) => (x.verified.staging = AT));
const c4 = commit("d.txt", "Prod fix"); accept();
const sneak = (when, file) => (t) => (t.includes(when) && commit(file, "Sneaky"), true);
r = await openPr("prod", { answer: sneak("開 prod PR", "e.txt") });
check("new PR: HEAD moved during the dialog → not pushed, no PR", r.said.includes("HEAD 變了") && remoteAt() === c3 && !board().prs.prod, r.said); sh("git reset -q --hard HEAD~1", WT);
r = await openPr("prod", { ui: false });
check("prod, no UI (plan approved): not pushed", r.said.includes("沒有互動介面") && remoteAt() === c3, r.said);
r = await openPr("prod");
check("prod opened: asked, pushed the checked commit", r.dialogs.some((d) => d.title.includes("開 prod PR")) && remoteAt() === c4 && board().prs.prod?.url === URL2, r.said);

// 5. updating staging while prod is open: prod's rule (always ask), prod moves too -------------------------------
const c5 = commit("f.txt", "Staging fix"); accept();
r = await openPr("staging", { ui: false });
check("staging update with prod open, plan approved, no UI: not pushed", r.said.includes("沒有互動介面") && remoteAt() === c4, r.said);
r = await openPr("staging", { answer: sneak("更新 staging PR", "g.txt") });
check("update: HEAD moved during the dialog → not pushed", r.said.includes("HEAD 變了") && remoteAt() === c4, r.said); sh("git reset -q --hard HEAD~1", WT);
r = await openPr("staging");
check("staging update with prod open: asked, the dialog names the prod PR", r.dialogs.some((d) => d.title.includes("更新 staging PR") && d.detail.includes(`prod ${URL2}`)), show(r.dialogs));
check("… pushed, prod's commit on the board too, said so, in the ledger", remoteAt() === c5 && board().prs.prod.commit === c5 && r.said.includes(`prod PR ${URL2}`) && ledger("pr-update").some((e) => e.to === c5 && e.alsoMoved?.includes("prod")), r.said);
const c6 = commit("h.txt", "Prod fix 2"); accept();
r = await openPr("prod");
check("prod update: asked, then pushed", r.dialogs.some((d) => d.title.includes("更新 prod PR")) && remoteAt() === c6, r.said);

// 6. the board's branch is an environment's base: nothing pushed --------------------------------------------------------
const c7 = commit("i.txt", "More"); accept();
for (const branch of ["main", "staging"]) {
	edit((x) => (x.branch = branch));
	r = await openPr("staging");
	check(`board branch ${branch}: refused, not pushed`, r.said.includes("不能當需求的分支") && r.dialogs.length === 0 && remoteAt() === c6 && others() === OTHERS, r.said);
}
edit((x) => (x.branch = BRANCH));
check("(c7 never pushed)", remoteAt() !== c7);

check("every push went through the full gate", fullRuns() >= 2, String(fullRuns()));
check("only the req branch was ever pushed: main, staging and no tag touched", others() === OTHERS && !refs().includes("refs/tags/"), refs());
console.log(failures ? `\n${failures} FAILED` : "\nall passed");
process.exitCode = failures ? 1 : 0;

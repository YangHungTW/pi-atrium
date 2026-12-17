// The full gate and the change scope (lib/gate-core.ts): gate.full runs only through runFullGate (open_pr, run_gate
// full=true), never with the gate that runs every time; a project without it has none; a pass is used again for the
// same commit; every gate command gets PI_ATRIUM_BASE and PI_ATRIUM_CHANGED_LIST. Real git and real commands.
import "./no-real-remote.mjs"; // first: git and pi sessions kept to the test folders and local remotes
import assert from "node:assert/strict";
import { execSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { test } from "node:test";

const T = `${process.env.PIKIT_TEST_TMP ?? tmpdir()}/gate-full-${process.pid}`;
const REPO = `${T}/shop`;
rmSync(T, { recursive: true, force: true });
mkdirSync(REPO, { recursive: true });
for (const k of Object.keys(process.env)) if (k.startsWith("PI_ATRIUM_")) delete process.env[k];
Object.assign(process.env, {
	PI_ATRIUM_STATE: `${T}/state`,
	PI_ATRIUM_BOARD: `${T}/board`,
	PI_ATRIUM_LEDGER: `${T}/ledger`,
	PI_ATRIUM_CONFIG: `${T}/atrium.json`,
	PI_ATRIUM_ROLE: "owner",
	GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t",
});
test.after(() => rmSync(T, { recursive: true, force: true }));

const { gateScope, planHashes, runFullGate, runGate } = await import("../extensions/lib/gate-core.ts");
const { loadProject } = await import("../extensions/lib/project.ts");

const sh = (c, cwd = REPO) => execSync(c, { cwd, stdio: "pipe" }).toString().trim();
const pi = {
	exec: async (cmd, args, opts = {}) => {
		const r = spawnSync(cmd, args, { cwd: opts.cwd, encoding: "utf8" });
		return { stdout: r.stdout ?? "", stderr: r.stderr ?? "", code: r.status ?? 1, killed: false };
	},
};
const lines = (f) => (existsSync(f) ? readFileSync(f, "utf8").split("\n").filter(Boolean) : []);
const ledger = (type) => (existsSync(`${T}/ledger`) ? readdirSync(`${T}/ledger`) : []).flatMap((f) => lines(`${T}/ledger/${f}`).map((l) => JSON.parse(l))).filter((e) => e.type === type);
const QUICK = `${T}/quick.count`;
const FULL = `${T}/full.count`;
const SEEN = `${T}/seen`;

sh("git init -q -b main");
writeFileSync(`${REPO}/.git/info/exclude`, ".pi-task/\n");
writeFileSync(`${REPO}/app.rb`, "puts 1\n");
writeFileSync(`${REPO}/old.rb`, "puts 0\n");
sh("git add . && git commit -qm init");
sh("git checkout -q -b feat/x");
mkdirSync(`${REPO}/.pi-task`);

/** Write the project's gate, approved by the person as it is (the hashes a plan approval keeps). */
async function settle(gate, approve = true) {
	writeFileSync(`${REPO}/.pi-task/project.json`, JSON.stringify({ gate }));
	const project = await loadProject(pi.exec, REPO);
	const h = planHashes(project, []);
	mkdirSync(`${T}/state`, { recursive: true });
	writeFileSync(`${T}/state/gate-approvals.json`, JSON.stringify(approve ? { [project.gateFile]: h.gate, [`${project.gateFile}#full`]: h.full } : { [project.gateFile]: h.gate }));
	return { project, h };
}
const quick = [`echo q >> ${QUICK}`];

test("a project without gate.full: the gate runs as before, and the full gate is nothing (passes, not configured, runs nothing)", async () => {
	const { h } = await settle({ commands: quick });
	assert.equal(h.full, undefined);
	const g = await runGate(pi, REPO, undefined);
	assert.equal(g.pass, true, g.report);
	const f = await runFullGate(pi, REPO, undefined);
	assert.deepEqual([f.pass, f.configured], [true, false]);
	assert.match(f.report, /沒有設完整閘門/);
	assert.equal(lines(FULL).length, 0);
	assert.equal(ledger("gate-full-run").length, 0);
});

test("gate.full: not run by the gate; run by runFullGate; a pass is used again for the same commit, and runs again after a commit or with force", async () => {
	const { h } = await settle({ commands: quick, full: [`echo f >> ${FULL}`, "test -f app.rb"] });
	assert.ok(h.full && h.full !== h.gate);
	assert.deepEqual(planHashes((await settle({ commands: quick, full: [`echo f >> ${FULL}`, "test -f app.rb"] })).project, []).commands.length, 3, "the plan lists the full gate's commands too");
	const before = lines(QUICK).length;
	assert.equal((await runGate(pi, REPO, undefined)).pass, true);
	assert.equal(lines(QUICK).length, before + 1);
	assert.equal(lines(FULL).length, 0, "the gate that runs every time does not run the full gate");

	const head = sh("git rev-parse HEAD");
	const f1 = await runFullGate(pi, REPO, undefined, undefined, { key: "req:shop/x" });
	assert.deepEqual([f1.pass, f1.configured, f1.commit, f1.reused], [true, true, head, undefined], f1.report);
	assert.match(f1.report, /^完整閘門通過/);
	assert.equal(lines(FULL).length, 1);
	const f2 = await runFullGate(pi, REPO, undefined, undefined, { key: "req:shop/x" });
	assert.ok(f2.pass && f2.reused && f2.report.includes("沿用"), f2.report);
	assert.equal(lines(FULL).length, 1, "same commit, same commands, clean tree: not run again");
	assert.equal((await runFullGate(pi, REPO, undefined, undefined, { key: "req:shop/x", force: true })).reused, undefined);
	assert.equal(lines(FULL).length, 2);

	writeFileSync(`${REPO}/app.rb`, "puts 2\n");
	const dirty = await runFullGate(pi, REPO, undefined);
	assert.ok(dirty.pass && !dirty.reused);
	assert.equal(lines(FULL).length, 3, "a tree that is not the commit: runs");
	sh("git commit -qam change");
	const f3 = await runFullGate(pi, REPO, undefined);
	assert.ok(f3.pass && !f3.reused, "a pass on a dirty tree is not kept, and this is another commit");
	assert.equal(lines(FULL).length, 4);
	assert.ok((await runFullGate(pi, REPO, undefined)).reused);
	assert.deepEqual([ledger("gate-full-run").length, ledger("gate-full-reuse").length], [4, 2]);
	assert.equal(ledger("gate-full-run")[0].req, "req:shop/x");
});

test("gate.full failing: not a pass, says which command, later commands not run, nothing kept; commands not approved are not run", async () => {
	await settle({ commands: quick, full: ["echo boom; exit 3", `echo never >> ${T}/never`] });
	const f = await runFullGate(pi, REPO, undefined);
	assert.deepEqual([f.pass, f.configured], [false, true]);
	assert.match(f.report, /^完整閘門沒有通過/);
	assert.ok(f.report.includes("exit 3") && f.report.includes("boom") && f.report.includes("未執行"), f.report);
	assert.equal(existsSync(`${T}/never`), false);
	assert.equal((await runFullGate(pi, REPO, undefined)).reused, undefined);

	const n = lines(FULL).length;
	await settle({ commands: quick, full: [`echo new >> ${FULL}`] }, false); // a command nobody approved
	const unapproved = await runFullGate(pi, REPO, undefined);
	assert.equal(unapproved.pass, false);
	assert.match(unapproved.report, /完整閘門指令.*還沒經過使用者核准/);
	assert.equal(lines(FULL).length, n);
});

test("gate.full and fullTimeoutSec must be well formed", async () => {
	for (const gate of [{ commands: quick, full: "npm test" }, { commands: quick, full: ["ok", 3] }, { commands: quick, full: [" "] }, { commands: quick, full: ["x"], fullTimeoutSec: "60" }, { commands: quick, full: ["x"], fullTimeoutSec: 0 }]) {
		writeFileSync(`${REPO}/.pi-task/project.json`, JSON.stringify({ gate }));
		const p = await loadProject(pi.exec, REPO);
		assert.match(p.error ?? "", /gate\.full/, JSON.stringify(gate));
		assert.equal((await runFullGate(pi, REPO, undefined)).pass, false);
	}
});

test("every gate command gets PI_ATRIUM_BASE and PI_ATRIUM_CHANGED_LIST: committed, uncommitted and untracked files that still exist", async () => {
	sh("git rm -q old.rb && git commit -qm 'remove old'");
	writeFileSync(`${REPO}/lib with space.rb`, "x\n");
	sh("git add . && git commit -qm 'add lib'");
	writeFileSync(`${REPO}/app.rb`, "puts 3\n"); // uncommitted
	writeFileSync(`${REPO}/new.rb`, "y\n"); // untracked
	writeFileSync(`${REPO}/.pi-task/notes.md`, "ignored\n");
	const record = (to) => `printf '%s\\n' "$PI_ATRIUM_BASE" > ${to}.base; cat "$PI_ATRIUM_CHANGED_LIST" > ${to}.list`;
	await settle({ commands: [record(`${SEEN}-quick`)], full: [record(`${SEEN}-full`)] });
	assert.equal((await runGate(pi, REPO, undefined)).pass, true);
	assert.equal((await runFullGate(pi, REPO, undefined)).pass, true);
	for (const which of ["quick", "full"]) {
		assert.equal(readFileSync(`${SEEN}-${which}.base`, "utf8").trim(), "main", "no origin here: the local branch");
		assert.deepEqual(lines(`${SEEN}-${which}.list`), ["app.rb", "lib with space.rb", "new.rb"], "old.rb is gone, .pi-task is ignored");
	}
	const scope = await gateScope(pi, REPO, "main");
	assert.deepEqual([scope.base, scope.files], ["main", 3]);
	assert.ok(!scope.list.startsWith(REPO), "the list is kept outside the checkout: the tree stays as it was");
	assert.equal(sh("git status --porcelain --untracked-files=all").split("\n").length, 2);
});

test("origin/<branchFrom> comes first; no such branch, or not a git checkout: the commands run without the variables", async () => {
	sh("git update-ref refs/remotes/origin/main main");
	assert.equal((await gateScope(pi, REPO, "main")).base, "origin/main");
	assert.equal(await gateScope(pi, REPO, "no-such-branch"), undefined);
	writeFileSync(`${REPO}/.pi-task/project.json`, JSON.stringify({ branchFrom: "no-such-branch", gate: { commands: [`test -z "$PI_ATRIUM_BASE" && test -z "$PI_ATRIUM_CHANGED_LIST"`] } }));
	const project = await loadProject(pi.exec, REPO);
	writeFileSync(`${T}/state/gate-approvals.json`, JSON.stringify({ [project.gateFile]: planHashes(project, []).gate }));
	const g = await runGate(pi, REPO, undefined);
	assert.equal(g.pass, true, g.report);
});

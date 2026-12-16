// A gate result is evidence of one commit and one set of commands (lib/gate-core.ts): a requirement's recorded
// full pass is used again only while nothing it is evidence of has changed; anything else runs for real.
// runGate itself, with real git and real commands (each run appends a line to a counter file).
import "./no-real-remote.mjs"; // first: git and pi sessions kept to the test folders and local remotes
import { execSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";

const TMP = process.env.PIKIT_TEST_TMP;
const T = `${TMP}/gate-reuse`;
const REPO = `${T}/shop`;
const WT2 = `${T}/shop-second`;
rmSync(T, { recursive: true, force: true });
mkdirSync(REPO, { recursive: true });
for (const k of Object.keys(process.env)) if (k.startsWith("PI_ATRIUM_")) delete process.env[k];
Object.assign(process.env, {
	HOME: process.env.PIKIT_TEST_HOME,
	PI_ATRIUM_STATE: `${T}/state`,
	PI_ATRIUM_BOARD: `${T}/board`,
	PI_ATRIUM_LEDGER: `${T}/ledger`,
	PI_ATRIUM_CONFIG: `${T}/atrium.json`,
	PI_ATRIUM_ROLE: "owner",
	GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t",
});

const { planHashes, reusable, runGate } = await import("../extensions/lib/gate-core.ts");
const { readReq, recordEvidence, writeReq } = await import("../extensions/lib/board-store.ts");
const { loadProject } = await import("../extensions/lib/project.ts");
const { loadConfig } = await import("../extensions/lib/config.ts");

let failures = 0;
function check(name, cond, extra = "") {
	if (!cond) failures++;
	console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : `  ${extra}`}`);
}
const show = (x) => JSON.stringify(x);
const sh = (c, cwd = REPO) => execSync(c, { cwd, stdio: "pipe" }).toString().trim();
const pi = {
	exec: async (cmd, args, opts = {}) => {
		const r = spawnSync(cmd, args, { cwd: opts.cwd, encoding: "utf8" });
		return { stdout: r.stdout ?? "", stderr: r.stderr ?? "", code: r.status ?? 1, killed: false };
	},
};
const lines = (f) => (existsSync(f) ? readFileSync(f, "utf8").split("\n").filter(Boolean) : []);
const ledger = (type) => (existsSync(`${T}/ledger`) ? readdirSync(`${T}/ledger`) : []).flatMap((f) => lines(`${T}/ledger/${f}`).map((l) => JSON.parse(l))).filter((e) => e.type === type);
const runs = () => lines(`${T}/gate.count`).length;

sh("git init -q -b main");
writeFileSync(`${REPO}/app.rb`, "puts 1\n");
writeFileSync(`${REPO}/.git/info/exclude`, ".pi-task/\n");
sh("git add . && git commit -qm init");
mkdirSync(`${REPO}/.pi-task`);
const ID = "20261215-reuse";
const KEY = `req:shop/${ID}`;
let gateCmds = [`echo gate >> ${T}/gate.count`];
/** Write the gate, and record it and the requirement's checks as approved by the person (their hashes). */
async function settle(checks) {
	writeFileSync(`${REPO}/.pi-task/project.json`, JSON.stringify({ gate: { commands: gateCmds } }));
	const project = await loadProject(pi.exec, REPO);
	const h = planHashes(project, checks);
	mkdirSync(`${T}/state`, { recursive: true });
	writeFileSync(`${T}/state/gate-approvals.json`, JSON.stringify({ [project.gateFile]: h.gate, [KEY]: h.checks }));
	const r = readReq("shop", ID);
	if (r) writeReq({ ...r, spec: { ...r.spec, checks } });
	return h;
}
const CHECKS = ["test -f app.rb"];
const AT = new Date().toISOString();
writeReq({ id: ID, project: "shop", projectPath: REPO, title: "Reuse", status: "implementing", branch: "main", created: AT, updated: AT, prs: {}, verified: {}, history: [], spec: { kind: "feature", goal: "g", guardrails: [], done: ["d"], checks: CHECKS, constraints: [] } });
const hashes = await settle(CHECKS);
const evidence = () => readReq("shop", ID).evidence;
/** What the tools do: run the gate for the requirement, then record the result as its evidence. */
async function gate(opts = {}, dir = REPO) {
	const r = readReq("shop", ID);
	const before = runs();
	const res = await runGate(pi, dir, undefined, undefined, { key: KEY, commands: r.spec.checks, ...opts });
	recordEvidence(r, dir, res);
	return { ...res, ran: runs() - before };
}
const ran = (g) => g.ran === 1 && !g.reused && g.pass;

// 1. what evidence records, and reuse when nothing changed ------------------------------------------
const g1 = await gate();
const e1 = evidence();
const head = sh("git rev-parse HEAD");
check("a run records the commit, both command digests (the plan approval's hashes) and that the tree was clean", ran(g1) && e1.commit === head && e1.gateHash === hashes.gate && e1.checksHash === hashes.checks && e1.clean === true && e1.reqChecks.passed === 1, show(e1));
const g2 = await gate();
check("same commit, same commands, clean tree: reused, nothing runs", g2.ran === 0 && g2.pass && g2.reused?.at === e1.at && g2.commit === head && g2.reqChecks?.passed === 1, show(g2));
check("the result says it was reused, from when, and at which commit", g2.report.includes("沿用") && g2.report.includes(e1.at) && g2.report.includes(head.slice(0, 12)) && g2.report.includes("沒有重跑") && g2.report.includes("force=true"), g2.report);
check("reuse writes no evidence: it stays the evidence of the run", show(evidence()) === show(e1));
const reuses = ledger("gate-reuse");
check("the ledger records reuse apart from a run", ledger("gate-run").length === 1 && reuses.length === 1 && reuses[0].commit === head && reuses[0].from === e1.at && reuses[0].req === KEY, show(reuses));
check("forced: runs", ran(await gate({ force: true })) && ran(await gate({ force: true })));

// 2. the tree is not the commit: runs, and a pass on a dirty tree is never evidence of the clean commit ------
writeFileSync(`${REPO}/app.rb`, "puts 2\n");
check("unstaged change: runs", ran(await gate()) && evidence().clean === false, show(evidence()));
sh("git checkout -q app.rb");
check("the change is gone, but that pass was not of this commit: runs again", ran(await gate()) && evidence().clean === true);
writeFileSync(`${REPO}/app.rb`, "puts 3\n");
sh("git add app.rb");
check("staged change: runs", ran(await gate()));
sh("git reset -q --hard");
writeFileSync(`${REPO}/new.rb`, "x\n");
check("untracked file: runs", ran(await gate()));
rmSync(`${REPO}/new.rb`);
check("clean again: runs once, then reused", ran(await gate()) && (await gate()).ran === 0);

// 3. another commit, other commands ------------------------------------------------------------------
writeFileSync(`${REPO}/app.rb`, "puts 4\n");
sh("git commit -qam next");
check("the commit differs: runs, then reused at the new commit", ran(await gate()) && evidence().commit === sh("git rev-parse HEAD") && (await gate()).reused !== undefined);
gateCmds = [...gateCmds, "true"];
await settle(CHECKS);
check("a gate command changed: runs", ran(await gate()) && (await gate()).ran === 0);
await settle([...CHECKS, "test -e .git"]);
check("a check command changed: runs", ran(await gate()) && evidence().reqChecks.total === 2 && (await gate()).ran === 0);
sh(`git worktree add -q ${WT2} -b second`);
check("another checkout at the same commit: its own run (ignored files differ)", ran(await gate({}, WT2)) && ran(await gate()));

// 4. too old, turned off ---------------------------------------------------------------------------
const at = Date.parse(evidence().at);
const later = (min) => new Date(at + min * 60_000).toISOString();
check("default limit: 60 minutes", loadConfig().config.gate.reuseMinutes === 60);
process.env.PI_ATRIUM_TEST_CLOCK = later(59);
check("within the limit: reused", (await gate()).ran === 0);
process.env.PI_ATRIUM_TEST_CLOCK = later(61);
check("evidence too old: runs", ran(await gate()) && evidence().at === later(61));
process.env.PI_ATRIUM_GATE_REUSE_MINUTES = "5";
process.env.PI_ATRIUM_TEST_CLOCK = later(67);
check("the limit from the environment: runs past it", ran(await gate()));
process.env.PI_ATRIUM_GATE_REUSE_MINUTES = "none";
check("reuse turned off (none): always runs", ran(await gate()) && ran(await gate()));
delete process.env.PI_ATRIUM_GATE_REUSE_MINUTES;
writeFileSync(`${T}/atrium.json`, JSON.stringify({ gate: { reuseMinutes: null } }));
check("reuse turned off in atrium.json (null): always runs", loadConfig().config.gate.reuseMinutes === null && !loadConfig().error && ran(await gate()));
writeFileSync(`${T}/atrium.json`, JSON.stringify({ gate: { reuseMinutes: 30 } }));
check("the limit from atrium.json; the environment wins", loadConfig().config.gate.reuseMinutes === 30 && loadConfig({ ...process.env, PI_ATRIUM_GATE_REUSE_MINUTES: "7" }).config.gate.reuseMinutes === 7 && (await gate()).ran === 0);
writeFileSync(`${T}/atrium.json`, JSON.stringify({ gate: { reuseMinutes: 0 } }));
check("a wrong value is an error, never silently a limit", !!loadConfig().error?.includes("gate.reuseMinutes") && !!loadConfig({ ...process.env, PI_ATRIUM_CONFIG: `${T}/none.json`, PI_ATRIUM_GATE_REUSE_MINUTES: "soon" }).error?.includes("PI_ATRIUM_GATE_REUSE_MINUTES"));
rmSync(`${T}/atrium.json`);
delete process.env.PI_ATRIUM_TEST_CLOCK;

// 5. a failed result is never reused ------------------------------------------------------------------
await settle(["test -f missing.rb"]);
const f1 = await gate();
const f2 = await gate();
check("a failed check: recorded as failed, and the next call runs again", !f1.pass && f1.ran === 1 && evidence().reqChecks.passed === 0 && !f2.pass && f2.ran === 1 && !f2.reused, show(evidence()));
gateCmds = [`echo gate >> ${T}/gate.count`, "false"];
await settle(CHECKS);
const f3 = await gate();
const f4 = await gate();
check("a failed gate: runs again", !f3.pass && evidence().gate === false && f4.ran === 1 && !f4.reused);

// 6. the rule itself: every condition is needed, and evidence without the new fields is never enough ------
const now = { commit: "c1", dir: REPO, gateHash: "g", checksHash: "k", checks: 2, clean: true };
const ev = { at: AT, commit: "c1", dir: REPO, gate: true, reqChecks: { passed: 2, total: 2 }, gateHash: "g", checksHash: "k", clean: true };
const when = new Date(Date.parse(AT) + 60_000);
const no = (e, n = now, max = 60, t = when) => reusable(e, n, max, t) === undefined;
check("reusable: all conditions hold", reusable(ev, now, 60, when) === ev);
check(
	"reusable: any one condition missing is a run",
	no(undefined) && no({ ...ev, commit: "c2" }) && no({ ...ev, dir: WT2 }) && no({ ...ev, gateHash: "x" }) && no({ ...ev, checksHash: "x" }) && no({ ...ev, clean: false }) && no(ev, { ...now, clean: false }) &&
		no({ ...ev, gate: false }) && no({ ...ev, reqChecks: { passed: 1, total: 2 } }) && no({ ...ev, reqChecks: undefined }) && no(ev, now, null) && no(ev, now, 60, new Date(Date.parse(AT) + 61 * 60_000)) &&
		no(ev, now, 60, new Date(Date.parse(AT) - 1000)) && no(ev, { ...now, commit: "" }),
);
const { gateHash: _g, checksHash: _k, clean: _c, ...old } = ev;
check("reusable: evidence recorded before digests were kept is never reused", no(old) && no({ ...old, clean: true }) && no({ ...ev, clean: undefined }));
check("reusable: no checks means none recorded either", reusable({ ...ev, reqChecks: undefined, checksHash: undefined }, { ...now, checks: 0, checksHash: undefined }, 60, when) !== undefined && no(ev, { ...now, checks: 0, checksHash: undefined }));

process.exit(failures ? 1 : 0);

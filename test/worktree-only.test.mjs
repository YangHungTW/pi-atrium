// Development happens only in a requirement's worktree (extensions/roles.ts, extensions/dispatch.ts,
// extensions/permission-gate.ts, extensions/lib/main-checkout.ts): the owner has no bash and starts worker and
// reviewer with worker_start / reviewer_start in the worktree the board records; a worker anywhere else does
// not start; nobody writes a main checkout (case and symlink variants too, deeper repos and submodules); the
// pre-commit hook refuses a commit in the main checkout on any branch, keeps a hook that was there, upgrades its
// older self in place, and is installed as soon as owner_dispatch reaches the owner. The board and the owner's
// reports show where the work is. All in temporary repos.
import { execSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";
import { createAgentSession, DefaultResourceLoader, SessionManager } from "@earendil-works/pi-coding-agent";
import { execReady } from "./exec-ready.mjs";
import { INTRUDERS, intruderCalls, intruders } from "./intruders.mjs";

const HOME = process.env.PIKIT_TEST_HOME;
const TMP = process.env.PIKIT_TEST_TMP;
const T = `${TMP}/worktree-only`;
const ROOT = `${T}/projects`;
const SHOP = `${ROOT}/shop`;
const WEB = `${ROOT}/web`;
const WTS = `${T}/herdr-worktrees`;
const ID = "20261211-coupon";
const WT = `${WTS}/shop/feat-${ID}`;
const HCLOG = `${T}/hc.log`;

rmSync(T, { recursive: true, force: true });
for (const d of ["atrium-state", "ledger", "board", "memory"]) rmSync(`${HOME}/.pi/${d}`, { recursive: true, force: true });
mkdirSync(`${T}/bin`, { recursive: true });
delete process.env.PI_ATRIUM_OFFICE;
delete process.env.PI_ATRIUM_ENGINE;
Object.assign(process.env, {
	HOME,
	PI_ATRIUM_HOME: `${HOME}/.pi/atrium`,
	PI_ATRIUM_MEMORY: `${HOME}/.pi/memory`,
	PI_ATRIUM_LEDGER: `${HOME}/.pi/ledger`,
	PI_ATRIUM_STATE: `${HOME}/.pi/atrium-state`,
	PI_ATRIUM_BOARD: `${HOME}/.pi/board`,
	PI_ATRIUM_PROJECTS_ROOT: ROOT,
	PI_ATRIUM_MAX_ACTIVE: "none", // this file opens many requirements in one project; 5c sets a limit of its own
	HERDR_APP_HOME: `${T}/herdr-app-home`,
	PATH: `${T}/bin:${process.env.PATH}`,
	GIT_AUTHOR_NAME: "t",
	GIT_AUTHOR_EMAIL: "t@t",
	GIT_COMMITTER_NAME: "t",
	GIT_COMMITTER_EMAIL: "t@t",
});
// fake hc: nobody runs yet (get: not_found), run and send logged
writeFileSync(
	`${T}/bin/hc`,
	`#!/bin/sh\necho "hc $*" >> ${HCLOG}\nif [ "$1" = get ]; then echo '{"error":{"kind":"not_found","message":"no terminal"}}' >&2; exit 3; fi\nexit 0\n`,
);
writeFileSync(`${T}/bin/herdr-app`, "#!/bin/sh\nexit 0\n");
chmodSync(`${T}/bin/hc`, 0o755);
chmodSync(`${T}/bin/herdr-app`, 0o755);
mkdirSync(`${T}/herdr-app-home`, { recursive: true });
writeFileSync(`${T}/herdr-app-home/settings.json`, JSON.stringify({ worktrees: { directory: WTS } }));
await execReady(`${T}/bin/hc`, `${T}/bin/herdr-app`);

const sh = (c, cwd) => execSync(c, { cwd, stdio: "pipe" }).toString();
mkdirSync(`${T}/remotes`, { recursive: true });
for (const [name, dir] of [["shop", SHOP], ["web", WEB]]) {
	sh(`git init -q --bare -b main ${name}.git`, `${T}/remotes`);
	mkdirSync(dir, { recursive: true });
	sh(`git init -q -b main && git remote add origin ${T}/remotes/${name}.git`, dir);
	writeFileSync(`${dir}/app.rb`, "puts 1\n");
	sh("git add . && git commit -qm init && git push -q origin main", dir);
}
// web: a pre-commit hook of the person's own, which leaves a mark
writeFileSync(`${WEB}/.git/hooks/pre-commit`, `#!/bin/sh\necho ran >> ${T}/web-hook-ran\n`);
chmodSync(`${WEB}/.git/hooks/pre-commit`, 0o755);
const WEB_HOOK = readFileSync(`${WEB}/.git/hooks/pre-commit`, "utf8");

let failures = 0;
const check = (name, cond, extra = "") => {
	console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : `  ${extra}`}`);
	if (!cond) failures++;
};
const show = (x) => JSON.stringify(x);
const log = (f) => (existsSync(f) ? readFileSync(f, "utf8") : "");
const ledger = () =>
	existsSync(`${HOME}/.pi/ledger`)
		? readdirSync(`${HOME}/.pi/ledger`).flatMap((f) => readFileSync(`${HOME}/.pi/ledger/${f}`, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)))
		: [];
const state = (repo) => sh("git rev-parse main; git status --porcelain --untracked-files=all", repo);
const call = (name, args) => fauxAssistantMessage(fauxToolCall(name, args));

async function run(role, cwd, steps, { env = {}, extensions = [] } = {}) {
	process.env.PI_ATRIUM_ROLE = role;
	process.env.HC_TERMINAL_ID = "t1";
	const saved = {};
	for (const [k, v] of Object.entries(env)) {
		saved[k] = process.env[k];
		process.env[k] = v;
	}
	const faux = fauxProvider({ provider: "faux", models: [{ id: "faux-1" }] });
	let asked = 0;
	faux.setResponses([...steps.map((s) => async () => (asked++, s)), fauxAssistantMessage("done")]);
	const loader = new DefaultResourceLoader({ cwd, agentDir: `${HOME}/.pi/agent`, extensionFactories: [(pi) => pi.registerProvider(faux.provider), ...extensions] });
	await loader.reload();
	const { session } = await createAgentSession({ cwd, agentDir: `${HOME}/.pi/agent`, resourceLoader: loader, sessionManager: SessionManager.inMemory(), model: faux.getModel() });
	await session.bindExtensions({});
	const active = session.agent.state.tools.map((t) => t.name);
	const params = Object.fromEntries(session.agent.state.tools.map((t) => [t.name, Object.keys(t.parameters?.properties ?? {})]));
	const results = [];
	session.subscribe((e) => {
		if (e.type === "tool_execution_end") results.push({ name: e.toolName, isError: e.isError, text: show(e.result?.content ?? e.result) });
	});
	await session.prompt("go");
	session.dispose();
	for (const [k, v] of Object.entries(saved)) {
		if (v === undefined) delete process.env[k];
		else process.env[k] = v;
	}
	return { active, params, results, asked };
}

const shopBefore = state(SHOP);

// 1. the owner: no bash; worker and reviewer only through the tools ----------------------------------------
const o0 = await run("owner", SHOP, [call("worker_start", { id: ID })]);
check(
	"owner: no bash, edit; read, grep, find, ls, worker_start, reviewer_start, req_worktree; worker_start takes no folder",
	!o0.active.includes("bash") &&
		!o0.active.includes("edit") &&
		["read", "grep", "find", "ls", "write", "worker_start", "reviewer_start", "req_worktree", "agent_send"].every((t) => o0.active.includes(t)) &&
		show(o0.params.worker_start) === show(["id", "brief", "tier", "skipPreflight"]) &&
		show(o0.params.reviewer_start) === show(["id", "brief", "force"]),
	`${o0.active} ${show(o0.params.worker_start)}`,
);
check("worker_start before the requirement exists / has a worktree: refused, nothing started", o0.results[0]?.isError && !log(HCLOG).includes("hc run"), show(o0.results));

// 1b. the owner's allowlist: exactly its tools, and anything else that gets in is blocked and written down ----------
{
	const OWNER_TOOLS = ["read", "grep", "find", "ls", "write", "board", "req_update", "owner_reply", "req_define", "req_worktree", "req_branch", "worker_start", "reviewer_start", "verifier_start", "research_start", "agent_send", "terminals", "open_pr", "stage_done", "req_realign", "memory_read", "memory_propose", "run_gate", "impossible"];
	const same = (a, b) => show([...a].sort()) === show([...b].sort());
	const ix = intruders();
	const oi = await run("owner", SHOP, [intruderCalls(fauxAssistantMessage, fauxToolCall)], { extensions: [ix.extension] });
	check("owner: active tools at session start are exactly the allowlist (other extensions' tools left out)", same(oi.active, OWNER_TOOLS), oi.active.join(","));
	check("owner: active tools when the run starts are exactly the allowlist", same(ix.seen.atStart ?? [], OWNER_TOOLS), show(ix.seen.atStart));
	const blocked = INTRUDERS.map((n) => oi.results.find((r) => r.name === n));
	check(
		"owner: mcp__*, codemode, tool_search, another extension's tool and a late tool are all blocked, none ran",
		blocked.every((r) => r?.isError && r.text.includes("負責人只能用自己的工具")) && !oi.results.some((r) => r.text.includes("RAN")),
		show(oi.results),
	);
	const led = readdirSync(`${HOME}/.pi/ledger`).flatMap((f) => readFileSync(`${HOME}/.pi/ledger/${f}`, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)));
	check(
		"owner: each blocked call is in the ledger (rule tool-allowlist)",
		INTRUDERS.every((n) => led.some((e) => e.rule === "tool-allowlist" && e.decision === "blocked" && e.detail === `owner ${n}`)),
		show(led.filter((e) => e.rule === "tool-allowlist")),
	);
	// what was there stays: bash refused, write only under .pi-task/ (the permission gate's message comes first)
	const ok = await run("owner", SHOP, [
		fauxAssistantMessage([
			fauxToolCall("bash", { command: "git worktree add ../x" }),
			fauxToolCall("write", { path: `${SHOP}/app.rb`, content: "x" }),
			fauxToolCall("write", { path: `${SHOP}/.pi-task/notes.md`, content: "x" }),
		]),
	]);
	const [b, w, tw] = ["bash", "write", "write"].map((n, k) => ok.results.filter((r) => r.name === n)[k === 2 ? 1 : 0]);
	check(
		"owner: bash refused, a write outside .pi-task/ refused with where to write; a .pi-task/ write still works",
		b?.isError && !b.text.includes("RAN") && w?.isError && w.text.includes(".pi-task/") && tw && !tw.isError,
		show(ok.results),
	);
	rmSync(`${SHOP}/.pi-task/notes.md`, { force: true });
}

// 2. end to end: requirement -> owner -> feat/<id> worktree -> worker commits ----------------------------
const o1 = await run("owner", SHOP, [
	call("req_update", { id: ID, status: "planning", title: "優惠券", note: "規劃" }),
	call("req_define", { id: ID, goal: "優惠券", guardrails: [], done: ["有 coupon.rb"], checks: [], constraints: [] }),
	call("worker_start", { id: ID }),
	call("req_worktree", { id: ID }),
	call("worker_start", { id: ID, brief: "先看 app.rb" }),
	call("reviewer_start", { id: ID }),
	call("bash", { command: `printf x >> ${SHOP}/app.rb` }),
	call("write", { path: "app.rb", content: "owner wrote main" }),
	call("write", { path: `.pi-task/req/${ID}/NOTES.md`, content: "ok" }),
]);
const runs = log(HCLOG).split("\n").filter((l) => l.startsWith("hc run "));
const board = JSON.parse(readFileSync(`${HOME}/.pi/board/shop/${ID}.json`, "utf8"));
check("worker_start without a worktree yet: refused, says req_worktree first", o1.results[2]?.isError && o1.results[2].text.includes("req_worktree"), show(o1.results[2]));
check(
	"worker_start / reviewer_start: cwd is the board's req worktree (feat/<id>), pi-worker and pi-reviewer",
	board.worktree === WT &&
		runs.length === 2 &&
		runs[0].startsWith(`hc run --bg --name w-${ID} --cwd ${WT} pi-worker `) &&
		runs[0].includes(`${SHOP}/.pi-task/req/${ID}/REQ.md`) &&
		log(HCLOG).includes("先看 app.rb") &&
		runs[1].startsWith(`hc run --bg --name r-${ID} --cwd ${WT} pi-reviewer `) &&
		sh("git branch --show-current", WT).trim() === `feat/${ID}`,
	`${show(o1.results.slice(3, 6))}\n${runs.join("\n")}`,
);
check(
	"owner: bash refused, write into the main checkout refused, its own .pi-task/ allowed",
	o1.results[6]?.isError && o1.results[7]?.isError && !o1.results[8]?.isError && readFileSync(`${SHOP}/app.rb`, "utf8") === "puts 1\n",
	show(o1.results.slice(6)),
);

const w = await run("worker", WT, [
	call("write", { path: "coupon.rb", content: "class Coupon; end\n" }),
	call("bash", { command: "git add coupon.rb && git commit -qm 'Add coupon'" }),
]);
check("worker in its worktree: writes and commits", w.results.length === 2 && w.results.every((r) => !r.isError), show(w.results));
const onBranch = sh(`git log --format=%s main..feat/${ID}`, SHOP).trim();
check(
	"end to end: the change is only on feat/<id>; main's HEAD and the main checkout's files unchanged",
	onBranch === "Add coupon" && state(SHOP) === shopBefore && !existsSync(`${SHOP}/coupon.rb`) && sh("git ls-tree --name-only main", SHOP).trim() === "app.rb",
	`${onBranch}\n${state(SHOP)}`,
);

// 2b. review.smallChangeLines: a small change with nothing sensitive in it gets no reviewer, unless forced ---
const reviewerRuns = () => log(HCLOG).split("\n").filter((l) => l.startsWith(`hc run --bg --name r-${ID} `)).length;
const skips = () => {
	try {
		return readdirSync(`${HOME}/.pi/ledger`).flatMap((f) => readFileSync(`${HOME}/.pi/ledger/${f}`, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l))).filter((e) => e.type === "review-skipped");
	} catch {
		return [];
	}
};
const before2b = reviewerRuns();
const small = await run("owner", SHOP, [call("reviewer_start", { id: ID }), call("reviewer_start", { id: ID, force: true })], { env: { PI_ATRIUM_REVIEW_SMALL_CHANGE_LINES: "30" } });
check(
	"review.smallChangeLines=30, one new 1-line file: no reviewer started, the owner is told why and how to force; in the ledger",
	small.results[0]?.text.includes("沒有啟動 reviewer") && small.results[0].text.includes("1 行") && small.results[0].text.includes("force=true") && skips().length === 1 && skips()[0].id === ID && skips()[0].lines === 1 && skips()[0].limit === 30,
	show([small.results[0], skips()]),
);
check("… force=true starts it", reviewerRuns() === before2b + 1 && !small.results[1]?.text.includes("沒有啟動 reviewer"), show([before2b, reviewerRuns(), small.results[1]]));
sh("printf 'a\\nb\\n' > auth_token.rb && git add auth_token.rb && git commit -qm 'Add auth'", WT);
const sensitive = await run("owner", SHOP, [call("reviewer_start", { id: ID })], { env: { PI_ATRIUM_REVIEW_SMALL_CHANGE_LINES: "30" } });
check("… a sensitive path (auth_token.rb) is reviewed however small", reviewerRuns() === before2b + 2 && !sensitive.results[0]?.text.includes("沒有啟動 reviewer") && skips().length === 1, show([reviewerRuns(), sensitive.results, skips().length]));
sh("git reset -q --hard HEAD~1", WT);

// 3. a worker or reviewer anywhere else does not start ------------------------------------------------------
sh(`git worktree add -q ${T}/feature -b feature`, SHOP);
const wMain = await run("worker", SHOP, [call("write", { path: "x.rb", content: "x" }), call("bash", { command: "printf x >> app.rb" })]);
const wOther = await run("worker", `${T}/feature`, [call("write", { path: "x.rb", content: "x" })]);
const rMain = await run("reviewer", SHOP, [call("write", { path: ".pi-task/REVIEW.md", content: "x" })]);
check(
	"worker in the main checkout, worker in a worktree not on its req branch, reviewer in the main checkout: refused, the model is never asked, nothing written",
	[wMain, wOther, rMain].every((r) => r.asked === 0 && r.results.length === 0) &&
		!existsSync(`${SHOP}/x.rb`) &&
		!existsSync(`${T}/feature/x.rb`) &&
		ledger().filter((e) => e.rule === "not-req-worktree").length === 3,
	show([wMain, wOther, rMain].map((r) => [r.asked, r.results])),
);

// 4. permission-gate: no write into a main checkout, whatever the spelling ----------------------------------
symlinkSync(SHOP, `${T}/shop-link`);
const UPPER = SHOP.replace(/\/projects\/shop$/, "/PROJECTS/SHOP");
const g = await run("worker", WT, [
	call("write", { path: `${SHOP}/a.rb`, content: "x" }),
	call("write", { path: `${UPPER}/b.rb`, content: "x" }),
	call("write", { path: `${T}/shop-link/c.rb`, content: "x" }),
	call("edit", { path: `${T}/shop-link/app.rb`, edits: [{ oldText: "puts 1", newText: "puts 2" }] }),
	call("bash", { command: `printf x >> ${UPPER}/app.rb` }),
	call("bash", { command: `cd ${T}/shop-link && printf x >> app.rb` }),
	call("bash", { command: `git -C ${SHOP} commit -qam x` }),
	call("bash", { command: "git commit --no-verify -qm x" }),
	call("bash", { command: `PI_ATRIUM_ALLOW_MAIN_COMMIT=1 git -C ${T}/shop-link commit -qm x` }),
	call("bash", { command: `cat ${SHOP}/.pi-task/req/${ID}/REQ.md` }),
	call("bash", { command: `cat ${SHOP}/.pi-task/req/${ID}/REQ.md; git status; git log --oneline -3; ls` }),
	call("bash", { command: `cat ${SHOP}/.pi-task/req/${ID}/REQ.md; git diff origin/main...HEAD --stat` }),
	call("bash", { command: `cat ${SHOP}/.pi-task/req/${ID}/REQ.md; git -C ${UPPER} status` }),
]);
check(
	"permission-gate: write / edit / bash into the main checkout refused (plain, upper case, through a symlink, git -C, cd); hook bypasses refused",
	g.results.slice(0, 9).every((r) => r.isError) && state(SHOP) === shopBefore && !["a.rb", "b.rb", "c.rb"].some((f) => existsSync(`${SHOP}/${f}`)),
	show(g.results),
);
check("permission-gate: reading the main checkout (the contract) still works", !g.results[9]?.isError && g.results[9]?.text.includes("優惠券"), show(g.results[9]));
check(
	"permission-gate: reading the contract in the main checkout does not block the git status, git log, git diff and ls after it in the same line",
	[10, 11].every((i) => !g.results[i]?.isError && g.results[i]?.text.includes("優惠券")) && g.results[10].text.includes("Add coupon") && g.results[10].text.includes("coupon.rb"),
	show(g.results.slice(10, 12)),
);
check("permission-gate: ...but a git -C <main checkout> after the read is blocked as before", g.results[12]?.isError && g.results[12].text.includes("主 checkout"), show(g.results[12]));
{
	// the reading on its own (lib/main-checkout.ts bashWritesMain): a path counts in a command that writes or runs something
	const { bashWritesMain } = await import("../extensions/lib/main-checkout.ts");
	const REQ = `${SHOP}/.pi-task/req/${ID}/REQ.md`;
	const LINK = `${T}/shop-link`;
	const reads = [
		`cat ${REQ}; git status; git log --oneline -3; ls`, `cat ${REQ}; git diff origin/main...HEAD --stat`, `cat ${REQ} | head -50; git status`, `cat ${REQ} 2>/dev/null && git status`, `head -20 '${REQ}' || npm test`,
		`grep -n rm ${REQ}; git status`, `cat ${LINK}/.pi-task/req/${ID}/REQ.md\ngit status`, `ls ${UPPER}/.pi-task; wc -l ${REQ} 2>&1; git add -A && git commit -qm x`, `git status; diff ${SHOP}/app.rb app.rb | cat`,
	];
	const writes = [
		`git -C ${SHOP} commit -qm x`, `cd ${SHOP} && ls`, `cd ${LINK} && git status`, `cp a ${SHOP}/b`, `cat a > ${SHOP}/b`, `cat ${SHOP}/a | tee ${SHOP}/b`, `cat ${SHOP}/a | tee b`, `cat ${SHOP}/a | sh`,
		`sed -i s/a/b/ ${SHOP}/f`, `node -e 'x' ${SHOP}/f`, `cat ${REQ}; rm ${UPPER}/f`, `cat ${REQ}; touch ${LINK}/f`, `cat ${REQ}; git -C ${SHOP} status`, `cat ${REQ} && cp a ${LINK}/b`, `cat ${REQ} | xargs touch`,
		`cat x 2> ${SHOP}/f; git status`, `cat ${SHOP}/a >> ${SHOP}/b; git status`, `cat < ${REQ}; git status`, `cat ${REQ}; git status > ${SHOP}/out`, `git status; ${SHOP}/bin/run`, `xargs cat ${REQ}; git status`,
		// what the split cannot attribute for sure: the whole line, as before
		`cat $(echo ${REQ}); git status`, `cat ${REQ}; echo \`git status\``, `(cat ${REQ}); git status`, `cat ${REQ} & git status`, `cat ${REQ} |& tee x`, `cat ${REQ}; d=${SHOP}; git status`, `cat "${REQ}\\"; git status`,
		`env cat ${REQ}; git status`, `X=1 cat ${REQ}; git status`, `alias cat='rm -rf'\ncat ${SHOP}/src; git status`, `export PATH=/tmp/bin; cat ${SHOP}/x; git status`, `source lib.sh; cat ${SHOP}/x; git status`,
		`cat ${REQ} <<EOF; git status\nEOF`, `if cat ${REQ}; then git status; fi`, `less ${REQ}; git status`, `cat ${REQ}; { git status; }`,
	];
	const blockedReads = reads.filter((c) => bashWritesMain(c, WT));
	const passedWrites = writes.filter((c) => !bashWritesMain(c, WT));
	check(`bashWritesMain: a path only read in the main checkout does not block the line (${reads.length} lines; plain, upper case, through a symlink)`, blockedReads.length === 0, show(blockedReads));
	check(`bashWritesMain: a write, a program that runs something, a redirect, or a line that cannot be split still blocks (${writes.length} lines)`, passedWrites.length === 0, show(passedWrites));
	check(
		"bashWritesMain: run in the main checkout, a line that writes is blocked whatever it reads; one that only reads is not",
		!!bashWritesMain("cat app.rb; git status", SHOP) && !!bashWritesMain(`cat ${REQ}; touch x`, SHOP) && !bashWritesMain("cat app.rb | head", SHOP),
		"",
	);
}
const old = await run("worker", WT, [
	call("bash", { command: "git push origin main" }),
	call("write", { path: `${HOME}/.pi/board/shop/${ID}.json`, content: "{}" }),
	call("write", { path: `${T}/outside.txt`, content: "x" }),
	call("bash", { command: "hc keys t7 enter" }),
]);
check(
	"old rules still hit: git push and hc keys blocked, the board self-protected, writing outside the project asks (blocked without UI)",
	old.results.every((r) => r.isError) && old.results[0].text.includes("git push") && old.results[3].text.includes("按鍵") && !existsSync(`${T}/outside.txt`),
	show(old.results),
);
{
	const of = (rule) => ledger().filter((e) => e.type === "gate" && e.rule === rule).at(-1);
	check(
		"ledger: a block or an ask of a bash command records what the pattern hit (match); a rule that is not a RegExp (git push) has none",
		of("hc-keys")?.match === "hc keys" && of("hook-bypass")?.match === "PI_ATRIUM_ALLOW_MAIN_COMMIT" && of("git-push")?.decision === "blocked-no-ui" && !("match" in of("git-push")) && of("hc-keys").detail === "hc keys t7 enter",
		show([of("hc-keys"), of("hook-bypass"), of("git-push")]),
	);
}

// 5. the pre-commit hook ------------------------------------------------------------------------------------
writeFileSync(`${SHOP}/main.txt`, "x");
const onMain = spawnSync("git", ["-C", SHOP, "commit", "-q", "--allow-empty", "-m", "on main"], { encoding: "utf8" });
check(
	"pre-commit hook: `git -C <main checkout> commit` on main refused, says how to get past it on purpose",
	onMain.status !== 0 && onMain.stderr.includes("PI_ATRIUM_ALLOW_MAIN_COMMIT") && state(SHOP).startsWith(shopBefore.split("\n")[0]),
	onMain.stderr,
);
rmSync(`${SHOP}/main.txt`);

const WEB_ID = "20261211-web";
const ow = await run("owner", WEB, [
	call("req_update", { id: WEB_ID, status: "planning", title: "web", note: "n" }),
	call("req_define", { id: WEB_ID, goal: "g", guardrails: [], done: ["d"], checks: [], constraints: [] }),
	call("req_worktree", { id: WEB_ID }),
]);
const webWt = `${WTS}/web/feat-${WEB_ID}`;
rmSync(`${T}/web-hook-ran`, { force: true });
sh("git commit -q --allow-empty -m 'in the worktree'", webWt);
const ranInWt = log(`${T}/web-hook-ran`);
const webMain = spawnSync("git", ["-C", WEB, "commit", "-q", "--allow-empty", "-m", "on main"], { encoding: "utf8" });
const webPast = spawnSync("git", ["-C", WEB, "commit", "-q", "--allow-empty", "-m", "on purpose"], { encoding: "utf8", env: { ...process.env, PI_ATRIUM_ALLOW_MAIN_COMMIT: "1" } });
check(
	"an existing pre-commit hook is kept: moved aside unchanged, still runs; main refused, PI_ATRIUM_ALLOW_MAIN_COMMIT=1 lets the person commit",
	ow.results[2]?.text.includes("原本的 hook") &&
		readFileSync(`${WEB}/.git/hooks/pre-commit.pi-atrium-chained`, "utf8") === WEB_HOOK &&
		ranInWt === "ran\n" &&
		webMain.status !== 0 &&
		webPast.status === 0 &&
		sh("git log -1 --format=%s main", WEB).trim() === "on purpose",
	`${show(ow.results[2])} ${ranInWt} ${webMain.stderr} ${webPast.stderr}`,
);

const { installMainGuard } = await import("../extensions/lib/main-checkout.ts");
sh("git init -q -b main husky && git -C husky config core.hooksPath .husky", T);
const husky = installMainGuard(`${T}/husky`, ["main"]);
check("a repo with core.hooksPath: nothing installed, and it says why", !husky.ok && husky.message.includes("core.hooksPath") && !existsSync(`${T}/husky/.git/hooks/pre-commit`), show(husky));

// 5b. branch names: feat/<ticket->id by default, the person's name as given, renamed until a PR is opened ----------
const brd = (id) => JSON.parse(readFileSync(`${HOME}/.pi/board/shop/${id}.json`, "utf8"));
const setBrd = (id, f) => {
	const r = brd(id);
	f(r);
	writeFileSync(`${HOME}/.pi/board/shop/${id}.json`, JSON.stringify(r));
};
const BT = "20261217-ticketed";
const BN = "20261217-named";
const BR = "20261217-renamed";
const b1 = await run("owner", SHOP, [
	call("req_update", { id: BT, status: "planning", title: "有 ticket", note: "n", ticket: "PROJ-123" }),
	call("req_update", { id: BN, status: "planning", title: "指定名稱", note: "n", branch: "hotfix/Login_Timeout.v2" }),
	call("req_update", { id: "20261217-bad", status: "planning", title: "壞名字", note: "n", branch: "feat/../x" }),
	call("req_update", { id: "20261217-base", status: "planning", title: "base", note: "n", branch: "main" }),
	call("req_update", { id: "20261217-dup", status: "planning", title: "重複", note: "n", branch: "hotfix/Login_Timeout.v2" }),
	call("req_update", { id: BT, status: "planning", note: "n", branch: "other/name" }),
]);
check(
	"req_update: a ticket makes feat/<ticket>-<id>; a branch the person named is used exactly as given",
	brd(BT).branch === `feat/PROJ-123-${BT}` && brd(BN).branch === "hotfix/Login_Timeout.v2",
	show([brd(BT).branch, brd(BN).branch]),
);
check(
	"req_update refuses a name git does not take, a base branch, another requirement's; once created, the branch changes only with req_branch",
	[2, 3, 4].every((i) => b1.results[i].text.includes("需求沒有建立：")) &&
		!existsSync(`${HOME}/.pi/board/shop/20261217-bad.json`) &&
		!existsSync(`${HOME}/.pi/board/shop/20261217-dup.json`) &&
		b1.results[5].text.includes("req_branch") &&
		brd(BT).branch === `feat/PROJ-123-${BT}`,
	show(b1.results),
);

// renamed with its worktree, the worker still starts there; the old name gone from git
const b2 = await run("owner", SHOP, [
	call("req_update", { id: BR, status: "planning", title: "改名", note: "n" }),
	call("req_define", { id: BR, goal: "g", guardrails: [], done: ["d"], checks: [], constraints: [] }),
	call("req_worktree", { id: BR }),
	call("req_branch", { id: BR, branch: "bugfix/JIRA-7_my-name" }),
	call("req_branch", { id: BR, ticket: "T-1" }),
	call("req_branch", { id: BR, branch: "main" }),
	call("req_branch", { id: BR, branch: `feat/PROJ-123-${BT}` }),
]);
const RWT = `${WTS}/shop/feat-${BR}`;
check(
	"req_branch: the person's name as given, the local branch renamed and the worktree on it; a ticket alone gives feat/<ticket>-<id>",
	b2.results[3].text.includes(`feat/${BR} → bugfix/JIRA-7_my-name`) &&
		b2.results[4].text.includes(`bugfix/JIRA-7_my-name → feat/T-1-${BR}`) &&
		sh("git branch --show-current", RWT).trim() === `feat/T-1-${BR}` &&
		!sh("git branch --list", SHOP).includes(`feat/${BR}\n`) &&
		brd(BR).branch === `feat/T-1-${BR}` &&
		brd(BR).history.some((h) => h.note === `分支：feat/${BR} → bugfix/JIRA-7_my-name`),
	show(b2.results.slice(2)),
);
check(
	"req_branch refuses a base branch and another requirement's branch, and changes nothing",
	b2.results[5].text.includes("沒有改：") && b2.results[6].text.includes("別的需求") && brd(BR).branch === `feat/T-1-${BR}`,
	show(b2.results.slice(5)),
);
const wRenamed = await run("worker", RWT, [call("write", { path: "r.rb", content: "r\n" })]);
check("a worker in the renamed requirement's worktree still starts", wRenamed.results.length === 1 && !wRenamed.results[0].isError, show(wRenamed.results));

// a PR opened from the branch: renaming is refused, the PR named
setBrd(BR, (r) => (r.prs = { staging: { url: "https://github.com/acme/shop/pull/9", base: "staging", opened: "2026-12-17T00:00:00Z", lines: 1, files: 1 } }));
const b3 = await run("owner", SHOP, [call("req_branch", { id: BR, branch: "feat/after-pr" })]);
check(
	"req_branch after a PR was opened: refused, says the PR is tied to the branch; branch and git untouched",
	b3.results[0].text.includes("沒有改：") && b3.results[0].text.includes("pull/9") && brd(BR).branch === `feat/T-1-${BR}` && sh("git branch --show-current", RWT).trim() === `feat/T-1-${BR}`,
	show(b3.results),
);

// 5c. owner.maxActive: a new or queued requirement does not start while the project works on that many ---------
const m = await run(
	"owner",
	WEB,
	[
		call("req_update", { id: "max-1", status: "planning", title: "一", note: "n" }),
		call("req_update", { id: "max-2", status: "planning", title: "二", note: "n" }),
		call("req_update", { id: "max-3", status: "planning", title: "三", note: "n" }),
		call("req_update", { id: "max-3", status: "queued", title: "三", note: "排隊" }),
		call("req_update", { id: "max-3", status: "planning", note: "n" }),
		call("req_update", { id: "max-2", status: "blocked", reason: "decision", note: "要問" }),
		call("req_update", { id: "max-3", status: "planning", note: "有空位了" }),
		call("req_update", { id: "max-2", status: "planning", note: "回來做" }),
	],
	{ env: { PI_ATRIUM_MAX_ACTIVE: "3" } }, // the web project has one under way already
);
const webReq = (id) => (existsSync(`${HOME}/.pi/board/web/${id}.json`) ? JSON.parse(readFileSync(`${HOME}/.pi/board/web/${id}.json`, "utf8")).status : undefined);
check(
	"owner.maxActive=3, one under way: the third new one is not created and is told to queue; queued it still does not start; a blocked one frees its place",
	m.results[2]?.text.includes("上限是 3 個") && m.results[2].text.includes("max-1") && m.results[2].text.includes("max-2") && m.results[2].text.includes("沒有建立") && m.results[4]?.text.includes("沒有更新") && !m.results[6]?.text.includes("上限是") && webReq("max-3") === "planning",
	show([m.results[2], m.results[4], m.results[6], webReq("max-3")]),
);
check("… one that was already under way (blocked, back to planning) is never held back", !m.results[7]?.text.includes("上限是") && webReq("max-2") === "planning", show(m.results[7]));
const unlimited = await run("owner", WEB, [call("req_update", { id: "max-4", status: "planning", title: "四", note: "n" })], { env: { PI_ATRIUM_MAX_ACTIVE: "none" } });
check("… none: no limit", !unlimited.results[0]?.text.includes("上限是") && webReq("max-4") === "planning", show(unlimited.results));

// 5d. preflight: before the first worker, the project's preflight commands and its gate run in the untouched worktree;
// a failure starts no worker and lists every failure; fixed, the worker starts; waived, it starts and the person is told
const PRE = "max-4";
const webSettings = `${WEB}/.pi-task/project.json`;
const webBefore = existsSync(webSettings) ? readFileSync(webSettings, "utf8") : undefined;
const preCmds = ["test -f READY.flag", `echo creds-expired; exit 7`];
const gateCmds = ["test -f Gatefile", "true"];
mkdirSync(`${WEB}/.pi-task`, { recursive: true });
writeFileSync(webSettings, JSON.stringify({ ...(webBefore ? JSON.parse(webBefore) : {}), gate: { commands: gateCmds }, preflight: preCmds }));
// the person approved these commands before (lib/gate-core.ts keeps them one by one)
mkdirSync(`${HOME}/.pi/atrium-state`, { recursive: true });
writeFileSync(`${HOME}/.pi/atrium-state/gate-approved-commands.json`, JSON.stringify({ [webSettings]: gateCmds, [`${webSettings}#preflight`]: [...preCmds, "true"] }));
const preRuns = () => log(HCLOG).split("\n").filter((l) => l.startsWith(`hc run --bg --name w-${PRE} `)).length;
const preReq = () => JSON.parse(readFileSync(`${HOME}/.pi/board/web/${PRE}.json`, "utf8"));
const pf1 = await run("owner", WEB, [
	call("req_define", { id: PRE, goal: "四", guardrails: [], done: ["四"], checks: ["test -f four.rb"], constraints: [] }),
	call("req_worktree", { id: PRE }),
	call("worker_start", { id: PRE }),
]);
const said = pf1.results[2]?.text ?? "";
check(
	"preflight fails: no worker started; every failure listed at once (both preflight commands and the gate's), the passing gate command still ran",
	preRuns() === 0 && said.includes("沒有啟動 worker") && said.includes("4 條指令有 3 條失敗") && said.includes("test -f READY.flag") && said.includes("creds-expired") && said.includes("exit 7") && said.includes("test -f Gatefile") && said.includes("$ true"),
	said,
);
check("preflight fails: told to report all of it in one blocked update, and how the person may waive it", said.includes("一次列出上面全部失敗的項目") && said.includes("skipPreflight"), said);
check("preflight fails: says a token in the environment does not reach an agent's commands, log in through the tool's own settings", said.includes("拿不到環境變數裡的 token") && said.includes("不要請使用者改 shell 設定檔或重啟 worker") && said.includes("docker login"), said);
check("preflight fails: recorded on the requirement and in the ledger; the requirement's own check was not run", preReq().preflight?.pass === false && preReq().preflight.failed.length === 3 && ledger().some((e) => e.type === "preflight" && e.pass === false && e.ran === 4) && !said.includes("four.rb"), show(preReq().preflight));
const pf2 = await run("owner", WEB, [call("worker_start", { id: PRE })]);
check("preflight still failing: run again, still no worker", preRuns() === 0 && pf2.results[0]?.text.includes("沒有啟動 worker"), show(pf2.results));
const pf3 = await run("owner", WEB, [call("worker_start", { id: PRE, skipPreflight: "使用者說閘門壞了先做" })]);
check(
	"preflight waived on the person's word: the worker starts, the waiver is recorded and the person is told what was skipped",
	preRuns() === 1 && preReq().preflight?.waived === "使用者說閘門壞了先做" && ledger().some((e) => e.type === "preflight-waived" && e.id === PRE) && (log(HCLOG).includes("開工前檢查沒過，負責人說明你同意照樣開工") || log(`${HOME}/.pi/atrium-state/outbox.jsonl`).includes("開工前檢查沒過，負責人說明你同意照樣開工")),
	show(pf3.results),
);
// fixed: a new requirement passes, the worker starts, and the preflight is not run again for it
writeFileSync(webSettings, JSON.stringify({ ...(webBefore ? JSON.parse(webBefore) : {}), gate: { commands: ["true"] }, preflight: ["true"] }));
const PRE2 = "max-3";
const before2 = ledger().filter((e) => e.type === "preflight").length;
const pf4 = await run("owner", WEB, [
	call("req_update", { id: PRE2, status: "planning", note: "n" }),
	call("req_define", { id: PRE2, goal: "三", guardrails: [], done: ["三"], checks: [], constraints: [] }),
	call("req_worktree", { id: PRE2 }),
	call("worker_start", { id: PRE2 }),
	call("worker_start", { id: PRE2, brief: "再一次" }),
]);
check(
	"preflight passes: the worker starts; a second worker_start does not run it again",
	log(HCLOG).split("\n").filter((l) => l.startsWith(`hc run --bg --name w-${PRE2} `)).length >= 1 && JSON.parse(readFileSync(`${HOME}/.pi/board/web/${PRE2}.json`, "utf8")).preflight?.pass === true && ledger().filter((e) => e.type === "preflight").length === before2 + 1,
	show(pf4.results),
);
const pf5 = await run("owner", WEB, [call("req_update", { id: "max-2", status: "planning", note: "n" }), call("req_worktree", { id: "max-2" }), call("worker_start", { id: "max-2" })], { env: { PI_ATRIUM_PREFLIGHT: "false" } });
check("owner.preflight false: nothing is run", !pf5.results[2]?.text.includes("開工前檢查") && ledger().filter((e) => e.type === "preflight").length === before2 + 1, show(pf5.results));
if (webBefore === undefined) rmSync(webSettings, { force: true });
else writeFileSync(webSettings, webBefore);

// 6. engine mode: the worktree made outside the sandbox is taken, not made again ---------------------------
const EID = "20261211-engine";
const EWT = `${WTS}/shop/feat-${EID}`;
sh(`git worktree add -q --no-track -b feat/${EID} ${EWT} main`, SHOP);
const e = await run(
	"owner",
	SHOP,
	[
		call("req_update", { id: EID, status: "planning", title: "e", note: "n" }),
		call("req_define", { id: EID, goal: "g", guardrails: [], done: ["d"], checks: [], constraints: [] }),
		call("req_worktree", { id: EID }),
	],
	{ env: { PI_ATRIUM_ENGINE: "1", PI_ATRIUM_MANAGER: "0" } },
);
check(
	"engine mode: req_worktree records the worktree made outside the sandbox",
	e.results[2]?.text.includes("沙箱外建好") && JSON.parse(readFileSync(`${HOME}/.pi/board/shop/${EID}.json`, "utf8")).worktree === EWT,
	show(e.results),
);

// 7. the hook refuses a commit in the main checkout on any branch, or none --------------------------------
const commitIn = (dir, env = {}) => spawnSync("git", ["-C", dir, "commit", "-q", "--allow-empty", "-m", "x"], { encoding: "utf8", env: { ...process.env, ...env } });
sh("git checkout -q -b topic", SHOP);
const onTopic = commitIn(SHOP);
sh("git checkout -q --detach", SHOP);
const detached = commitIn(SHOP);
const headBefore = sh("git rev-parse HEAD", SHOP).trim();
const pastDetached = commitIn(SHOP, { PI_ATRIUM_ALLOW_MAIN_COMMIT: "1" });
sh("git checkout -q main", SHOP);
const inWt = commitIn(WT);
check(
	"pre-commit hook: main checkout on a feature branch and on a detached HEAD refused (says where); PI_ATRIUM_ALLOW_MAIN_COMMIT=1 lets the person; a linked worktree commits",
	onTopic.status !== 0 &&
		onTopic.stderr.includes("topic") &&
		detached.status !== 0 &&
		detached.stderr.includes("detached HEAD") &&
		pastDetached.status === 0 &&
		inWt.status === 0 &&
		sh("git log -1 --format=%s", WT).trim() === "x",
	`${onTopic.stderr} | ${detached.stderr} | ${pastDetached.stderr} | ${inWt.stderr} ${headBefore}`,
);

const { HOOK_MARK, HOOK_READY, OLD_HOOK_MARKS, discoverProjects, mainCheckouts, projectKeyOf, projectPath, ProjectKeyConflict, MAX_SCAN_DIRS } = await import("../extensions/lib/main-checkout.ts");
const LEGACY = `${T}/legacy`;
sh(`git init -q -b main ${LEGACY}`, T);
writeFileSync(`${LEGACY}/.git/hooks/pre-commit`, `#!/bin/sh\n${OLD_HOOK_MARKS[0]}\nexit 0\n`);
const upgraded = installMainGuard(LEGACY, ["main"]);
sh("git checkout -q -b topic", LEGACY);
const legacyTopic = commitIn(LEGACY);
const webAgain = installMainGuard(WEB);
check(
	"an older pi-atrium hook is upgraded in place (not moved aside as the person's); installing again changes nothing",
	upgraded.ok &&
		readFileSync(`${LEGACY}/.git/hooks/pre-commit`, "utf8").includes(HOOK_MARK) &&
		!readFileSync(`${LEGACY}/.git/hooks/pre-commit`, "utf8").includes(OLD_HOOK_MARKS[0]) &&
		!existsSync(`${LEGACY}/.git/hooks/pre-commit.pi-atrium-chained`) &&
		legacyTopic.status !== 0 &&
		webAgain.ok &&
		webAgain.message === HOOK_READY &&
		readFileSync(`${WEB}/.git/hooks/pre-commit.pi-atrium-chained`, "utf8") === WEB_HOOK,
	`${show(upgraded)} ${legacyTopic.stderr} ${show(webAgain)}`,
);

// 8. owner_dispatch installs the hook as soon as the owner is reached (and the engine's dispatch too) --------
const BLOG = `${ROOT}/blog`;
sh(`git init -q -b main ${BLOG}`, T);
const d = await run("dispatcher", ROOT, [call("owner_dispatch", { project: "blog", request: "加上 RSS" }), call("owner_dispatch", { project: "blog", request: "再加上標籤" })]);
const blogTopic = (sh("git checkout -q -b topic", BLOG), commitIn(BLOG));
check(
	"owner_dispatch: the owner started, the hook installed at once (any branch refused); the second dispatch does not repeat it",
	!d.results[0]?.isError &&
		d.results[0].text.includes("已裝 pre-commit hook") &&
		!d.results[1]?.isError &&
		!d.results[1].text.includes("pre-commit") &&
		readFileSync(`${BLOG}/.git/hooks/pre-commit`, "utf8").includes(HOOK_MARK) &&
		blogTopic.status !== 0 &&
		ledger().some((e) => e.type === "main-guard" && e.project === "blog" && e.ok && e.by === "owner_dispatch"),
	show(d.results),
);

const ENG = `${ROOT}/eng`;
sh(`git init -q -b main ${ENG}`, T);
const { dispatch } = await import("../extensions/lib/dispatch.ts");
const engine = await dispatch({ project: "eng", task: false, key: "wt-only-engine-1", text: "加上 API" }, "test");
check(
	"the engine's dispatch installs the hook once the owner is told",
	engine.owner !== null && existsSync(`${ENG}/.git/hooks/pre-commit`) && readFileSync(`${ENG}/.git/hooks/pre-commit`, "utf8").includes(HOOK_MARK),
	show(engine),
);

// 9. deeper repos and submodules are main checkouts too; the scan has limits -------------------------------
const DEEP = `${ROOT}/client/acme/app`;
const DEEPER = `${ROOT}/a/b/c/deep`;
for (const dir of [DEEP, DEEPER, `${ROOT}/node_modules/pkg`, `${ROOT}/x/y`, `${ROOT}/x-y`]) {
	mkdirSync(dir, { recursive: true });
	sh("git init -q -b main && git commit -q --allow-empty -m init", dir);
}
const MONO = `${ROOT}/mono`;
mkdirSync(MONO, { recursive: true });
sh(`git init -q -b main && git -c protocol.file.allow=always submodule add -q ${T}/remotes/web.git libs/web`, MONO);
const found = discoverProjects();
const keys = found.map((p) => p.key);
let conflict;
try {
	projectPath("x-y");
} catch (e) {
	conflict = e;
}
check(
	"discoverProjects: repos down to 3 folders (key from the path), not deeper, not in node_modules; submodules not listed as projects",
	["shop", "web", "client-acme-app", "mono"].every((k) => keys.includes(k)) &&
		found.find((p) => p.key === "client-acme-app")?.depth === 3 &&
		!keys.some((k) => k.includes("deep") || k.includes("pkg") || k.includes("libs")) &&
		projectPath("client-acme-app") === DEEP &&
		projectKeyOf(DEEP) === "client-acme-app" &&
		projectKeyOf(SHOP) === "shop" &&
		conflict instanceof ProjectKeyConflict &&
		conflict.paths.length === 2 &&
		conflict.message.includes(`${ROOT}/x/y`) &&
		conflict.message.includes(`${ROOT}/x-y`),
	`${keys.join(",")} ${conflict?.message}`,
);

const WIDE = `${T}/wide`;
for (let i = 0; i < MAX_SCAN_DIRS + 20; i++) mkdirSync(`${WIDE}/d${String(i).padStart(4, "0")}`, { recursive: true });
mkdirSync(`${WIDE}/zzz/late`, { recursive: true });
sh("git init -q -b main", `${WIDE}/zzz/late`);
mkdirSync(`${WIDE}/early`, { recursive: true });
sh("git init -q -b main", `${WIDE}/early`);
const wide = discoverProjects([WIDE]).map((p) => p.key);
check("discoverProjects: reads at most MAX_SCAN_DIRS folders (a repo past the limit is not reached)", wide.includes("early") && !wide.includes("zzz-late"), wide.join(","));

const mains = mainCheckouts(WT).map((m) => realpathSync(m));
const SUPER = `${T}/outside-super`;
mkdirSync(SUPER, { recursive: true });
sh(`git init -q -b main && git -c protocol.file.allow=always submodule add -q ${T}/remotes/shop.git sub`, SUPER);
const fromSub = mainCheckouts(`${SUPER}/sub`).map((m) => realpathSync(m));
check(
	"mainCheckouts: deeper repos and submodules (.gitmodules); from inside a submodule, its superproject too",
	[DEEP, `${MONO}/libs/web`, SHOP].every((p) => mains.includes(realpathSync(p))) && !mains.includes(realpathSync(DEEPER)) && fromSub.includes(realpathSync(SUPER)) && fromSub.includes(realpathSync(`${SUPER}/sub`)),
	`${mains.join("\n")}\n--\n${fromSub.join("\n")}`,
);

const deep = await run("worker", WT, [
	call("write", { path: `${DEEP}/x.rb`, content: "x" }),
	call("write", { path: `${DEEPER}/x.rb`, content: "x" }),
	call("write", { path: `${MONO}/libs/web/x.rb`, content: "x" }),
	call("edit", { path: `${MONO}/libs/web/app.rb`, edits: [{ oldText: "puts 1", newText: "puts 2" }] }),
	call("bash", { command: `cd ${DEEPER} && printf x >> y.rb` }),
	call("bash", { command: `printf x >> ${DEEP.toUpperCase()}/z.rb` }),
	call("write", { path: `${ROOT}/client/notes.txt`, content: "x" }),
]);
check(
	"permission-gate: a repo 3 folders down, one deeper (looked up in git), a submodule: write / edit / bash refused as main checkouts",
	deep.results.slice(0, 6).every((r) => r.isError && r.text.includes("主 checkout")) &&
		!["x.rb", "z.rb"].some((f) => existsSync(`${DEEP}/${f}`)) &&
		!existsSync(`${DEEPER}/x.rb`) &&
		!existsSync(`${DEEPER}/y.rb`) &&
		!existsSync(`${MONO}/libs/web/x.rb`),
	show(deep.results),
);
check(
	"permission-gate: a folder in the projects root that is no repo is not a main checkout (it asks as outside the project)",
	deep.results[6]?.isError && !deep.results[6].text.includes("主 checkout") && deep.results[6].text.includes("專案外"),
	show(deep.results[6]),
);

// 10. the board and the owner's reports say where the work is ----------------------------------------------
const NEW_ID = "20261214-no-wt";
const ob = await run("owner", SHOP, [
	call("req_update", { id: NEW_ID, status: "planning", title: "還沒開工", note: "規劃中" }),
	call("req_update", { id: ID, status: "implementing", note: "派回 worker" }),
	call("board", {}),
], { env: { HC_TERMINAL_ID: "t2" } }); // not the dispatcher's address (t1): a report to oneself is not sent
const wtLine = `worktree：${WT}（feat/${ID}）`;
// progress (planning, implementing) is kept for the dispatcher, not sent (lib/progress.ts)
const progress = (() => { try { return readFileSync(`${HOME}/.pi/atrium-state/progress.jsonl`, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l).text); } catch { return []; } })();
const planningLine = progress.find((l) => l.includes("還沒開工")) ?? "";
const backLine = progress.find((l) => l.includes("派回 worker")) ?? "";
check(
	"board: worktree path and branch once there is one, the branch before",
	ob.results[2]?.text.includes(wtLine) && ob.results[2].text.includes(`分支：feat/${NEW_ID}`),
	ob.results[2]?.text,
);
check(
	"owner's report to the dispatcher: with the worktree and branch when there is one, unchanged before",
	backLine.includes(wtLine) && planningLine.includes("規劃中") && !planningLine.includes("worktree："),
	show(progress),
);

process.exit(failures ? 1 : 0);

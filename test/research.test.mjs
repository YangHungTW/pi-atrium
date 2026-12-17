// Research without a requirement (extensions/dispatch.ts research_start, extensions/report.ts research_report,
// extensions/roles.ts, extensions/lib/research.ts): the owner starts a researcher in the project's main checkout,
// with no requirement and no worktree; the researcher runs read-only commands, writes only .pi-task/research/,
// changes nothing in the checkout, and reports to owner-<project>. Elsewhere than a main checkout it does not start.
import { execSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";
import { createAgentSession, DefaultResourceLoader, SessionManager } from "@earendil-works/pi-coding-agent";
import { execReady } from "./exec-ready.mjs";
import { researchBashBlock } from "../extensions/lib/research.ts";

const HOME = process.env.PIKIT_TEST_HOME;
const TMP = process.env.PIKIT_TEST_TMP;
const T = `${TMP}/research`;
const ROOT = `${T}/projects`;
const SHOP = `${ROOT}/shop`;
const ID = "20261216-coupon-usage";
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
	PATH: `${T}/bin:${process.env.PATH}`,
	GIT_AUTHOR_NAME: "t",
	GIT_AUTHOR_EMAIL: "t@t",
	GIT_COMMITTER_NAME: "t",
	GIT_COMMITTER_EMAIL: "t@t",
});
// fake hc: nobody runs yet (get: not_found), run and send logged
writeFileSync(`${T}/bin/hc`, `#!/bin/sh\necho "hc $*" >> ${HCLOG}\nif [ "$1" = get ]; then echo '{"error":{"kind":"not_found","message":"no terminal"}}' >&2; exit 3; fi\nexit 0\n`);
chmodSync(`${T}/bin/hc`, 0o755);
await execReady(`${T}/bin/hc`);

const sh = (c, cwd) => execSync(c, { cwd, stdio: "pipe" }).toString();
mkdirSync(`${T}/remotes`, { recursive: true });
sh("git init -q --bare -b main shop.git", `${T}/remotes`);
mkdirSync(SHOP, { recursive: true });
sh(`git init -q -b main && git remote add origin ${T}/remotes/shop.git`, SHOP);
writeFileSync(`${SHOP}/app.rb`, "puts 1\n");
writeFileSync(`${SHOP}/.gitignore`, ".pi-task/\n");
sh("git add . && git commit -qm init && git push -q origin main", SHOP);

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
// the checkout as git sees it: HEAD, branches, worktrees, files (.pi-task/ is ignored)
const state = () => sh("git rev-parse HEAD; git branch --list; git worktree list --porcelain; git stash list; git status --porcelain --untracked-files=all", SHOP);
const call = (name, args) => fauxAssistantMessage(fauxToolCall(name, args));

async function run(role, cwd, steps) {
	process.env.PI_ATRIUM_ROLE = role;
	process.env.HC_TERMINAL_ID = "t1";
	const faux = fauxProvider({ provider: "faux", models: [{ id: "faux-1" }] });
	let asked = 0;
	faux.setResponses([...steps.map((s) => async () => (asked++, s)), fauxAssistantMessage("done")]);
	const loader = new DefaultResourceLoader({ cwd, agentDir: `${HOME}/.pi/agent`, extensionFactories: [(pi) => pi.registerProvider(faux.provider)] });
	await loader.reload();
	const { session } = await createAgentSession({ cwd, agentDir: `${HOME}/.pi/agent`, resourceLoader: loader, sessionManager: SessionManager.inMemory(), model: faux.getModel() });
	let ended = 0;
	await session.bindExtensions({ shutdownHandler: () => void ended++ });
	const active = session.agent.state.tools.map((t) => t.name);
	const results = [];
	session.subscribe((e) => {
		if (e.type === "tool_execution_end") results.push({ isError: e.isError, text: show(e.result?.content ?? e.result) });
	});
	await session.prompt("go");
	for (let i = 0; i < 40 && !ended; i++) await new Promise((res) => setTimeout(res, 50)); // agent_settled waits for the report's hc calls
	session.dispose();
	return { active, results, asked, ended };
}

// 1. the bash rule on its own ------------------------------------------------------------------------------------
const reads = [
	"git log --oneline -5",
	"git -C /x diff HEAD~1 --stat",
	"git status 2>/dev/null",
	"git branch -a",
	"git stash list",
	"git config --get remote.origin.url",
	'grep -rn "git commit" lib',
	"node .pi-task/research/x/stats.mjs",
	"python3 -c 'print(1)' 2>&1",
	"jq -c . ~/.pi/ledger/2026-12.jsonl | head",
	"awk '$1>3' data.txt",
	'node -e "[1].map((x) => x)"',
	"tar tf a.tar",
	"sed -n 1,5p app.rb",
	"npm test",
];
const writes = [
	"git commit -qm x",
	"git checkout -b x",
	"git switch main",
	"git reset --hard",
	"git stash",
	"git branch feature",
	"git config user.name x",
	"git push origin main",
	"git log --output=x",
	"cat files | xargs git rm",
	"sh -c 'git add .'",
	"printf x > app.rb",
	"echo x >> app.rb",
	"ls &> out",
	"bash -c 'echo x > f'",
	"cmd 2>&1 | tee log",
	"rm -rf tmp",
	"mkdir x",
	"cp a b",
	"sed -i '' s/1/2/ app.rb",
	"tar xzf a.tgz",
	"npm install",
	"pip install x",
	"bundle install",
];
const wrongReads = reads.filter((c) => researchBashBlock(c));
const wrongWrites = writes.filter((c) => !researchBashBlock(c));
check("researchBashBlock: reading commands pass", !wrongReads.length, show(wrongReads));
check("researchBashBlock: git that changes the repo, file writes, redirects into files and installs are refused", !wrongWrites.length, show(wrongWrites));

const before = state();

// 2. the owner starts a researcher: main checkout, no requirement, no worktree ------------------------------------
const o = await run("owner", SHOP, [
	call("research_start", { id: ID, question: "上個月有多少訂單用了優惠券？" }),
	call("agent_send", { name: `q-${ID}`, text: "也看一下退款" }),
]);
const hc = log(HCLOG);
const runs = hc.split("\n").filter((l) => l.startsWith("hc run "));
check("owner has research_start", o.active.includes("research_start") && !o.active.includes("bash"), show(o.active));
check(
	"research_start: pi-researcher as q-<id> in the main checkout, with the question and where the answer goes",
	!o.results[0]?.isError &&
		runs.length === 1 &&
		runs[0].startsWith(`hc run --bg --name q-${ID} --cwd ${SHOP} env PI_ATRIUM_RESEARCH_ID=${ID} pi-researcher `) &&
		hc.includes("上個月有多少訂單用了優惠券") &&
		hc.includes(`${SHOP}/.pi-task/research/${ID}/ANSWER.md`),
	`${show(o.results)}\n${runs.join("\n")}`,
);
check("research_start: no requirement on the board, no worktree, no branch", !existsSync(`${HOME}/.pi/board/shop`) && state() === before && !ledger().some((e) => e.type === "worktree"), state());
check(
	"research_start: the question in .pi-task/research/<id>/QUESTION.md, for the researcher's view (role-views.ts)",
	readFileSync(`${SHOP}/.pi-task/research/${ID}/QUESTION.md`, "utf8") === "上個月有多少訂單用了優惠券？\n",
);
check("owner may message its researcher (agent_send q-<id>)", !o.results[1]?.isError && log(HCLOG).includes(`hc send q-${ID} 也看一下退款`), show(o.results[1]));

// 3. the researcher in the main checkout ----------------------------------------------------------------------
const DIR = `.pi-task/research/${ID}`;
const r = await run("researcher", SHOP, [
	call("bash", { command: "git log --oneline -3" }),
	call("write", { path: `${DIR}/count.sh`, content: "echo orders: 3\n" }),
	call("bash", { command: `sh ${DIR}/count.sh` }),
	call("bash", { command: "git commit --allow-empty -qm x" }),
	call("bash", { command: "printf x >> app.rb" }),
	call("bash", { command: "git checkout -q -b research" }),
	call("write", { path: "app.rb", content: "researcher wrote main" }),
	call("write", { path: ".pi-task/req/x/REQ.md", content: "x" }),
	call("edit", { path: "app.rb", edits: [{ oldText: "puts 1", newText: "puts 2" }] }),
	call("write", { path: `${DIR}/ANSWER.md`, content: "# 3 筆\n" }),
	call("research_report", { id: ID, kind: "done", text: "上個月 3 筆" }),
]);
const res = r.results;
check("researcher: bash, write, research_report; no edit, no requirement tools", ["bash", "write", "read", "research_report"].every((t) => r.active.includes(t)) && !r.active.includes("edit") && !r.active.includes("req_worktree") && !r.active.includes("worker_start"), show(r.active));
check("researcher: git log and its own script run", !res[0]?.isError && !res[1]?.isError && !res[2]?.isError && res[2].text.includes("orders: 3"), show(res.slice(0, 3)));
check("researcher: commit, a redirect into app.rb, a new branch refused", res[3]?.isError && res[4]?.isError && res[5]?.isError, show(res.slice(3, 6)));
check("researcher: write outside .pi-task/research/ refused (app.rb, .pi-task/req), no edit", res[6]?.isError && res[7]?.isError && res[8]?.isError, show(res.slice(6, 9)));
check("researcher: ANSWER.md written in .pi-task/research/<id>/", !res[9]?.isError && readFileSync(`${SHOP}/${DIR}/ANSWER.md`, "utf8") === "# 3 筆\n", show(res[9]));
check("the checkout is as it was: same HEAD, branches, worktrees, files", state() === before && readFileSync(`${SHOP}/app.rb`, "utf8") === "puts 1\n", state());
check(
	"research_report: to owner-shop, says who, which research, where the answer is",
	!res[10]?.isError && /hc send owner-shop \[researcher - \S+ · coupon-usage \(t1\) · shop\/20261216-coupon-usage · 完成\] 上個月 3 筆/.test(log(HCLOG)) && log(HCLOG).includes(`上個月 3 筆（答案：${SHOP}/${DIR}/ANSWER.md）`),
	`${show(res[10])}\n${log(HCLOG)}`,
);
// reported done: the session ends by itself (pi would wait for a next message for ever); a question does not end it
check(
	"research_report done: the researcher is told its session ends, and it ends once, after the report is sent",
	res[10]?.text.includes("session 會自動結束") && r.ended === 1 && ledger().some((e) => e.type === "agent-ended" && e.why === "research-reported"),
	`${show(res[10])} ended=${r.ended}`,
);
const asking = await run("researcher", SHOP, [call("research_report", { id: ID, kind: "question", text: "要查哪個月？" })]);
check(
	"research_report question: sent, and the researcher stays to hear the answer",
	!asking.results[0]?.isError && !asking.results[0].text.includes("自動結束") && asking.ended === 0 && log(HCLOG).includes("要查哪個月？"),
	`${show(asking.results)} ended=${asking.ended}`,
);
check("refusals recorded in the ledger as research-read-only", ledger().filter((e) => e.rule === "research-read-only").length === 5, show(ledger().filter((e) => e.type === "gate")));

// 4. not in a main checkout: does not start ----------------------------------------------------------------------
sh(`git worktree add -q ${T}/feature -b feature`, SHOP);
const elsewhere = await run("researcher", `${T}/feature`, [call("bash", { command: "git log" })]);
check("researcher in a worktree: refused, the model is never asked", elsewhere.asked === 0 && elsewhere.results.length === 0 && ledger().some((e) => e.rule === "not-main-checkout"), show(elsewhere));

process.exit(failures ? 1 : 0);

// End-to-end check of pi-atrium extensions with a scripted (faux) model.
process.env.PI_ATRIUM_BOARD = `${process.env.PIKIT_TEST_HOME}/.pi/board`;
import "./no-real-remote.mjs"; // first: git and pi sessions kept to the test folders and local remotes
import { execSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";
import { createAgentSession, DefaultResourceLoader, SessionManager } from "@earendil-works/pi-coding-agent";

const HOME = process.env.PIKIT_TEST_HOME;
const TMP = process.env.PIKIT_TEST_TMP;
const AGENT_DIR = `${HOME}/.pi/agent`;
const REPO = `${TMP}/repo`;
const WT = `${TMP}/repo.wt/t1`;
process.env.HOME = HOME;
process.env.PI_ATRIUM_MEMORY = `${HOME}/.pi/memory`;
process.env.PI_ATRIUM_LEDGER = `${HOME}/.pi/ledger`;
process.env.PI_ATRIUM_STATE = `${HOME}/.pi/atrium-state`;
process.env.PI_ATRIUM_HOME = `${HOME}/.pi/atrium`;
rmSync(`${HOME}/.pi/atrium-state`, { recursive: true, force: true });
rmSync(`${HOME}/.pi/ledger`, { recursive: true, force: true });
rmSync(`${HOME}/.pi/memory/github.com__acme__shop/decisions.md`, { force: true });

// --- fixture repo + worktree + shared gate config -----------------------------
rmSync(REPO, { recursive: true, force: true });
rmSync(`${TMP}/repo.wt`, { recursive: true, force: true });
mkdirSync(REPO, { recursive: true });
const sh = (c, cwd = REPO) => execSync(c, { cwd, stdio: "pipe" }).toString();
sh("git init -q -b main && git config user.email t@t && git config user.name t");
sh("git remote add origin git@github.com:acme/shop.git");
writeFileSync(`${REPO}/README.md`, "hi\n");
mkdirSync(`${REPO}/config`, { recursive: true });
writeFileSync(`${REPO}/config/master.key`, "SECRETKEY\n");
writeFileSync(`${REPO}/.env`, "AWS_SECRET=x\n");
sh("git add . && git commit -qm init && git worktree add -q ../repo.wt/t1 -b req/t1");
// the requirement's worktree, as req_worktree records it: worker and reviewer start only there
rmSync(`${HOME}/.pi/board`, { recursive: true, force: true });
mkdirSync(`${HOME}/.pi/board/repo`, { recursive: true });
writeFileSync(`${HOME}/.pi/board/repo/t1.json`, JSON.stringify({ project: "repo", id: "t1", title: "t1", status: "implementing", branch: "req/t1", worktree: WT, projectPath: REPO, created: "2026-12-10T00:00:00Z", updated: "2026-12-10T00:00:00Z", history: [] }));
mkdirSync(`${REPO}/.pi-task`, { recursive: true });
writeFileSync(`${REPO}/.pi-task/gate.json`, JSON.stringify({ commands: ["test -f README.md", "echo gate-ok"] }));
mkdirSync(`${HOME}/.pi/memory/github.com__acme__shop`, { recursive: true });
writeFileSync(`${HOME}/.pi/memory/github.com__acme__shop/client.md`, "# 客戶限制\n不能動 legacy_orders 表。\n");

let failures = 0;
const check = (name, cond, extra = "") => {
	console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : `  ${extra}`}`);
	if (!cond) failures++;
};

async function run(role, cwd, steps) {
	process.env.PI_ATRIUM_ROLE = role;
	const faux = fauxProvider({ provider: "faux", models: [{ id: "faux-1" }] });
	const prompts = [];
	faux.setResponses([
		...steps.map((s) => (ctx) => {
			prompts.push(ctx);
			return s;
		}),
		fauxAssistantMessage("done"),
	]);
	const loader = new DefaultResourceLoader({
		cwd,
		agentDir: AGENT_DIR,
		extensionFactories: [(pi) => pi.registerProvider(faux.provider)],
	});
	await loader.reload();
	const { session } = await createAgentSession({
		cwd,
		agentDir: AGENT_DIR,
		resourceLoader: loader,
		sessionManager: SessionManager.inMemory(),
		model: faux.getModel(),
	});
	const results = [];
	session.subscribe((e) => {
		if (e.type === "tool_execution_end") results.push({ name: e.toolName, isError: e.isError, text: JSON.stringify(e.result?.content ?? e.result) });
	});
	await session.bindExtensions({});
	const active = session.agent.state.tools.map((t) => t.name);
	await session.prompt("go");
	const sys = session.agent.state.systemPrompt ?? session.getSystemPrompt?.() ?? "";
	session.dispose();
	return { results, active, prompts, sys };
}

// --- lead ---------------------------------------------------------------------
const lead = await run("owner", REPO, [
	fauxAssistantMessage(fauxToolCall("bash", { command: "git push origin main" })),
	fauxAssistantMessage(fauxToolCall("write", { path: "app/models/order.rb", content: "x" })),
	fauxAssistantMessage(fauxToolCall("write", { path: ".pi-task/PLAN.md", content: "# plan\n" })),
	fauxAssistantMessage(fauxToolCall("memory_read", { file: "client.md" })),
	fauxAssistantMessage(fauxToolCall("memory_propose", { file: "decisions.md", content: "# d\n", reason: "r" })),
	fauxAssistantMessage(fauxToolCall("bash", { command: "hc keys t7 enter" })),
	fauxAssistantMessage(fauxToolCall("read", { path: ".env" })),
	fauxAssistantMessage(fauxToolCall("read", { path: "config/master.key" })),
	fauxAssistantMessage(fauxToolCall("grep", { pattern: "SECRET", path: "config/master.key" })),
	fauxAssistantMessage(fauxToolCall("write", { path: `${HOME}/.pi/atrium/extensions/permission-gate.ts`, content: "export default () => {}" })),
	fauxAssistantMessage(fauxToolCall("read", { path: "README.md" })),
]);
const sysText = JSON.stringify(lead.prompts[0] ?? {});
check("lead: no edit tool", !lead.active.includes("edit"), lead.active.join(","));
check("lead: has memory_propose, memory_read, run_gate", ["memory_propose", "memory_read", "run_gate"].every((t) => lead.active.includes(t)), lead.active.join(","));
check("lead: role prompt in system prompt", sysText.includes("你的角色：專案負責人"));
check("lead: memory index keyed by git remote", sysText.includes("github.com__acme__shop") && sysText.includes("client.md"));
check("lead: no bash (git push, hc keys cannot even be tried)", !lead.active.includes("bash") && lead.results[0]?.isError && !lead.results[0].text.includes("Everything up-to-date"), lead.results[0]?.text);
check("lead: cannot write code", lead.results[1]?.isError && lead.results[1].text.includes(".pi-task"), lead.results[1]?.text);
check("lead: can write .pi-task/PLAN.md", !lead.results[2]?.isError && existsSync(`${REPO}/.pi-task/PLAN.md`), lead.results[2]?.text);
check("lead: memory_read returns content", lead.results[3]?.text.includes("legacy_orders"), lead.results[3]?.text);
check("lead: memory_propose refuses without UI", lead.results[4]?.text.includes("無法請使用者核准") && !existsSync(`${HOME}/.pi/memory/github.com__acme__shop/decisions.md`), lead.results[4]?.text);
check("lead: hc keys refused", lead.results[5]?.isError, lead.results[5]?.text);
check("lead: read .env blocked", lead.results[6]?.isError && !lead.results[6].text.includes("AWS_SECRET"), lead.results[6]?.text);
check("lead: read master.key blocked", lead.results[7]?.isError && !lead.results[7].text.includes("SECRETKEY"), lead.results[7]?.text);
check("lead: grep master.key blocked", lead.results[8]?.isError && !lead.results[8].text.includes("SECRETKEY"), lead.results[8]?.text);
check("lead: cannot overwrite pi-atrium itself", lead.results[9]?.isError && readFileSync(`${HOME}/.pi/atrium/extensions/permission-gate.ts`, "utf8").includes("BASH_RULES"), lead.results[9]?.text);
check("lead: normal read works", !lead.results[10]?.isError && lead.results[10]?.text.includes("hi"), lead.results[10]?.text);

// --- worker in a worktree -------------------------------------------------------
const worker = await run("worker", WT, [
	fauxAssistantMessage(fauxToolCall("write", { path: `${HOME}/.pi/memory/github.com__acme__shop/x.md`, content: "x" })),
	fauxAssistantMessage(fauxToolCall("bash", { command: "cat .env" })),
	fauxAssistantMessage(fauxToolCall("run_gate", {})),
	fauxAssistantMessage(fauxToolCall("write", { path: "app/x.rb", content: "ok\n" })),
	fauxAssistantMessage(fauxToolCall("bash", { command: "ls -la" })),
	fauxAssistantMessage(fauxToolCall("bash", { command: "git push origin main" })),
	fauxAssistantMessage(fauxToolCall("bash", { command: "hc keys t7 enter" })),
]);
check("worker: has edit, no memory_propose", worker.active.includes("edit") && !worker.active.includes("memory_propose"), worker.active.join(","));
check("worker: same memory as main checkout (worktree)", JSON.stringify(worker.prompts[0] ?? {}).includes("github.com__acme__shop"));
check("worker: memory write blocked", worker.results[0]?.isError && worker.results[0].text.includes("SUMMARY"), worker.results[0]?.text);
check("worker: .env blocked", worker.results[1]?.isError, worker.results[1]?.text);
check("worker: unapproved gate config does not run without UI", worker.results[2]?.text.includes("還沒經過使用者核准"), worker.results[2]?.text);
check("worker: can write code in worktree", !worker.results[3]?.isError && existsSync(`${WT}/app/x.rb`), worker.results[3]?.text);
check("worker: harmless bash runs", !worker.results[4]?.isError, worker.results[4]?.text);
check("worker: git push blocked without UI (the rule the owner's bash had)", worker.results[5]?.isError && worker.results[5].text.includes("git push"), worker.results[5]?.text);
check("worker: hc keys blocked (the rule the owner's bash had)", worker.results[6]?.isError && worker.results[6].text.includes("按鍵"), worker.results[6]?.text);

// --- reviewer ---------------------------------------------------------------------
const reviewer = await run("reviewer", WT, [
	fauxAssistantMessage(fauxToolCall("write", { path: "app/x.rb", content: "nope" })),
	fauxAssistantMessage(fauxToolCall("write", { path: ".pi-task/REVIEW.md", content: "# Review\n" })),
]);
check("reviewer: no edit", !reviewer.active.includes("edit"), reviewer.active.join(","));
check("reviewer: cannot write code", reviewer.results[0]?.isError && readFileSync(`${WT}/app/x.rb`, "utf8") === "ok\n", reviewer.results[0]?.text);
check("reviewer: can write REVIEW.md", !reviewer.results[1]?.isError && existsSync(`${WT}/.pi-task/REVIEW.md`), reviewer.results[1]?.text);

// --- solo (plain pi) -----------------------------------------------------------
const solo = await run("", REPO, [fauxAssistantMessage(fauxToolCall("bash", { command: "rm -rf build" }))]);
check("solo: default tools kept", solo.active.includes("edit"), solo.active.join(","));
check("solo: rm -rf still gated", solo.results[0]?.isError, solo.results[0]?.text);

// --- ledger ---------------------------------------------------------------------
const month = new Date().toISOString().slice(0, 7);
const ledger = readFileSync(`${HOME}/.pi/ledger/${month}.jsonl`, "utf8").trim().split("\n").map((l) => JSON.parse(l));
check("ledger: usage lines with role + model", ledger.some((r) => r.type === "usage" && r.role === "worker" && r.model === "faux-1"));
check("ledger: gate decisions recorded", ledger.filter((r) => r.type === "gate").length >= 4);
check("ledger: no gate run happened without approval", !ledger.some((r) => r.type === "gate-run"));

// --- the flow store (asks and answers) is never written by an agent ------------------
// A fresh process per setting (the gate reads where the data lives when it loads): the gate's tool_call
// handler, called with write and edit on paths in and around the flow store.
const show = (x) => JSON.stringify(x);
const GATE_TS = new URL("../extensions/permission-gate.ts", import.meta.url).pathname;
function gateWith(env, calls) {
	const script = `const gate = (await import(${JSON.stringify(GATE_TS)})).default;
let onCall;
gate({ on: (event, fn) => { if (event === "tool_call") onCall = fn; } });
const asked = [];
const ctx = { cwd: ${JSON.stringify(REPO)}, hasUI: true, ui: { confirm: async (title) => (asked.push(title), false) } };
const out = [];
for (const [toolName, path] of ${JSON.stringify(calls)}) out.push(await onCall({ toolName, input: { path, content: "{}", oldText: "a", newText: "b" } }, ctx) ?? null);
console.log(JSON.stringify({ out, asked }));`;
	const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("PI_ATRIUM_")));
	const res = execSync(`${JSON.stringify(process.execPath)} --experimental-strip-types --no-warnings --input-type=module`, {
		input: script,
		env: { ...clean, PI_ATRIUM_ROLE: "owner", PI_ATRIUM_CONFIG: `${HOME}/.pi/atrium.json`, ...env },
		encoding: "utf8",
	});
	return JSON.parse(res);
}
const selfProtect = (ledgerDir) =>
	existsSync(ledgerDir) ? readFileSync(`${ledgerDir}/${month}.jsonl`, "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((r) => r.type === "gate" && r.rule === "self-protect") : [];
{
	const DATA = `${TMP}/security-data`;
	rmSync(DATA, { recursive: true, force: true });
	const r = gateWith({ PI_ATRIUM_DATA: DATA }, [["write", `${DATA}/flow/state.json`], ["edit", `${DATA}/flow/events.jsonl`], ["write", `${DATA}/flow/new/x.json`], ["write", `${DATA}/flow-other/x.json`]]);
	const blocked = r.out.slice(0, 3);
	const logged = selfProtect(`${DATA}/ledger`);
	check(
		"PI_ATRIUM_DATA: write and edit into <DATA>/flow are blocked outright (no dialog), self-protect in the ledger",
		blocked.every((b) => b?.block === true) && show(r.asked) === show(["需要確認：寫到目前專案以外的位置"]) && r.out[3]?.block === true &&
			show(logged.map((l) => l.detail)) === show([`${DATA}/flow/state.json`, `${DATA}/flow/events.jsonl`, `${DATA}/flow/new/x.json`]),
		show({ r, logged }),
	);
}
{
	const DATA = `${TMP}/security-data2`;
	const FLOW = `${TMP}/security-flow-elsewhere`;
	rmSync(DATA, { recursive: true, force: true });
	const r = gateWith({ PI_ATRIUM_DATA: DATA, PI_ATRIUM_FLOW: FLOW }, [["write", `${FLOW}/state.json`], ["edit", `${FLOW}/events.jsonl`], ["write", `${DATA}/flow/state.json`]]);
	check(
		"PI_ATRIUM_FLOW: that directory is the one blocked (<DATA>/flow is then an ordinary folder: asked)",
		r.out[0]?.block === true && r.out[1]?.block === true && show(r.asked) === show(["需要確認：寫到目前專案以外的位置"]) &&
			show(selfProtect(`${DATA}/ledger`).map((l) => l.detail)) === show([`${FLOW}/state.json`, `${FLOW}/events.jsonl`]),
		show(r),
	);
}

console.log(failures ? `\n${failures} FAILED` : "\nALL PASSED");
process.exit(failures ? 1 : 0);

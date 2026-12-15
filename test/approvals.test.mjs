// UI paths: approve/deny dialogs, blockedKind, memory write, hc report -> followUp.
import "./no-real-remote.mjs"; // first: git and pi sessions kept to the test folders and local remotes
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";
import { createAgentSession, DefaultResourceLoader, SessionManager } from "@earendil-works/pi-coding-agent";

const HOME = process.env.PIKIT_TEST_HOME;
const TMP = process.env.PIKIT_TEST_TMP;
process.env.HOME = HOME;
process.env.PI_ATRIUM_ROLE = "owner";
process.env.PI_ATRIUM_STATE = `${HOME}/.pi/atrium-state`;

const REPO = `${TMP}/repo`;
// the worktree test/security.test.mjs makes (req/t1): the worker asks there, the owner has no bash
const WT = `${TMP}/repo.wt/t1`;
const { rmSync } = await import("node:fs");
rmSync(`${HOME}/.pi/atrium-state`, { recursive: true, force: true });
rmSync(`${HOME}/.pi/memory/github.com__acme__shop/decisions.md`, { force: true });
let failures = 0;
const check = (n, c, x = "") => { console.log(`${c ? "PASS" : "FAIL"}  ${n}${c ? "" : `  ${x}`}`); if (!c) failures++; };

const dialogs = [];
const answers = [true, false, true, true, false]; // sudo yes, rm -rf no, memory yes, gate v1 yes, gate v2 no
const ui = new Proxy({}, {
	get: (_t, prop) => {
		if (prop === "confirm") return async (title, message, opts) => { dialogs.push({ title, message, opts }); return answers.shift() ?? false; };
		return () => undefined;
	},
});

writeFileSync(`${REPO}/.pi-task/gate.json`, JSON.stringify({ commands: ["test -f README.md", "echo gate-ok"] }));
const results = [];

// the worker, in its requirement's worktree: bash asks (sudo approved, rm -rf denied)
mkdirSync(`${HOME}/.pi/board/repo`, { recursive: true });
writeFileSync(`${HOME}/.pi/board/repo/t1.json`, JSON.stringify({ project: "repo", id: "t1", title: "t1", status: "implementing", branch: "req/t1", worktree: WT, projectPath: REPO, created: "2026-12-10T00:00:00Z", updated: "2026-12-10T00:00:00Z", history: [] }));
{
	process.env.PI_ATRIUM_ROLE = "worker";
	const wf = fauxProvider({ provider: "faux", models: [{ id: "faux-1" }] });
	wf.setResponses([
		fauxAssistantMessage(fauxToolCall("bash", { command: "sudo -n true 2>/dev/null; echo ran-after-approve" })),
		fauxAssistantMessage(fauxToolCall("bash", { command: "rm -rf ../pk-should-stay" })),
		fauxAssistantMessage("end"),
	]);
	const wl = new DefaultResourceLoader({ cwd: WT, agentDir: `${HOME}/.pi/agent`, extensionFactories: [(pi) => pi.registerProvider(wf.provider)] });
	await wl.reload();
	const { session: ws } = await createAgentSession({ cwd: WT, agentDir: `${HOME}/.pi/agent`, resourceLoader: wl, sessionManager: SessionManager.inMemory(), model: wf.getModel() });
	await ws.bindExtensions({ uiContext: ui, mode: "interactive" });
	ws.subscribe((e) => { if (e.type === "tool_execution_end") results.push({ isError: e.isError, text: JSON.stringify(e.result?.content) }); });
	await ws.prompt("go");
	ws.dispose();
	process.env.PI_ATRIUM_ROLE = "owner";
}

const faux = fauxProvider({ provider: "faux", models: [{ id: "faux-1" }], tokensPerSecond: 40 });
faux.setResponses([
	fauxAssistantMessage(fauxToolCall("memory_propose", { file: "decisions.md", content: "# 決策\n訂單用 event sourcing。", reason: "架構決策" })),
	fauxAssistantMessage(fauxToolCall("run_gate", {})),
	fauxAssistantMessage(fauxToolCall("run_gate", {})),
	(ctx) => { writeFileSync(`${REPO}/.pi-task/gate.json`, JSON.stringify({ commands: ["echo changed"] })); return fauxAssistantMessage(fauxToolCall("run_gate", {})); },
	fauxAssistantMessage("Working on a long answer so a report can arrive while streaming ".repeat(4)),
	fauxAssistantMessage("got report"),
	fauxAssistantMessage("end"),
]);
const inputs = [];
const loader = new DefaultResourceLoader({
	cwd: REPO,
	agentDir: `${HOME}/.pi/agent`,
	extensionFactories: [(pi) => {
		pi.registerProvider(faux.provider);
		pi.on("input", async (e) => { inputs.push({ source: e.source, sb: e.streamingBehavior, text: e.text.slice(0, 20) }); return { action: "continue" }; });
	}],
});
await loader.reload();
const { session } = await createAgentSession({ cwd: REPO, agentDir: `${HOME}/.pi/agent`, resourceLoader: loader, sessionManager: SessionManager.inMemory(), model: faux.getModel() });
await session.bindExtensions({ uiContext: ui, mode: "interactive" });
session.subscribe((e) => { if (e.type === "tool_execution_end") results.push({ isError: e.isError, text: JSON.stringify(e.result?.content) }); });

const run = session.prompt("go");
// While the 5th (long) response streams, a herdr child report arrives as typed input.
const timer = setInterval(async () => {
	if (faux.state.callCount >= 5 && session.isStreaming) {
		clearInterval(timer);
		await session.prompt('<hc from="t7 fix">done: /tmp/x/SUMMARY.md</hc>', { streamingBehavior: "steer" }).catch((e) => console.log("prompt err", e.message));
	}
}, 20);
await run;
await new Promise((r) => setTimeout(r, 1500));
clearInterval(timer);
session.dispose();

check("dialog 1 asks about sudo with blockedKind=permission", dialogs[0]?.title.includes("sudo") && dialogs[0]?.opts?.blockedKind === "permission", JSON.stringify(dialogs[0]));
check("approved command runs", !results[0]?.isError && results[0]?.text.includes("ran-after-approve"), results[0]?.text);
check("denied rm -rf is blocked", results[1]?.isError && results[1].text.includes("未核准"), results[1]?.text);
check("memory dialog shows diff", dialogs[2]?.message.includes("+ 訂單用 event sourcing") && dialogs[2]?.opts?.blockedKind === "permission", JSON.stringify(dialogs[2]));
check("approved memory is written", existsSync(`${HOME}/.pi/memory/github.com__acme__shop/decisions.md`) && readFileSync(`${HOME}/.pi/memory/github.com__acme__shop/decisions.md`, "utf8").includes("event sourcing"));
check("gate v1 asks once and passes", dialogs[3]?.message.includes("$ echo gate-ok") && results[3]?.text.includes("閘門通過"), JSON.stringify([dialogs[3], results[3]]));
check("same gate runs again without asking", dialogs.length >= 5 && !dialogs[4]?.message.includes("gate-ok") && results[4]?.text.includes("閘門通過"), JSON.stringify(results[4]));
check("changed gate asks again; denied -> not run", dialogs[4]?.title.includes("有變更") && results[5]?.text.includes("未核准") && !results[5]?.text.includes("通過"), JSON.stringify([dialogs[4], results[5]]));
const steer = inputs.find((i) => i.text.startsWith("<hc") && i.sb === "steer");
const follow = inputs.find((i) => i.text.startsWith("<hc") && i.source === "extension" && i.sb === "followUp");
check("original steer was intercepted (never passed on)", !steer, JSON.stringify(inputs));
check("lead re-queued it as followUp", !!follow, JSON.stringify(inputs));
console.log(failures ? `\n${failures} FAILED` : "\nALL PASSED");
process.exit(failures ? 1 : 0);

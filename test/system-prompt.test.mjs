// The role prompt and project memory are system prompt sections, not a returned (forced) prompt:
// a forced prompt made pi drop every other section, so agents (Atrium's pi colleagues among them,
// which run as "solo" with an office MCP server added by `-e`) did not know their MCP tools.
// The dispatcher and the owner have an allowlist (extensions/roles.ts): no MCP tools and no MCP servers section
// for them, a call to one blocked; the dispatcher's prompt opens with its own preamble and carries no skills.
// Everyone else (solo, the assistant) keeps MCP as before.
import "./no-real-remote.mjs"; // first: git and pi sessions kept to the test folders and local remotes
import { execSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";
import { createAgentSession, createMcpExtension, DefaultResourceLoader, SessionManager } from "@earendil-works/pi-coding-agent";

const HOME = process.env.PIKIT_TEST_HOME;
const TMP = process.env.PIKIT_TEST_TMP;
const T = `${TMP}/system-prompt`;
const REPO = `${T}/projects/shop`;
const SERVER = `${T}/office-mcp.mjs`;

rmSync(T, { recursive: true, force: true });
mkdirSync(REPO, { recursive: true });
Object.assign(process.env, {
	HOME,
	PI_ATRIUM_HOME: `${HOME}/.pi/atrium`,
	PI_ATRIUM_MEMORY: `${HOME}/.pi/memory`,
	PI_ATRIUM_LEDGER: `${HOME}/.pi/ledger`,
	PI_ATRIUM_STATE: `${HOME}/.pi/atrium-state`,
	PI_ATRIUM_BOARD: `${HOME}/.pi/board`,
	PI_ATRIUM_PROJECTS_ROOT: `${T}/projects`,
});
delete process.env.HC_TERMINAL_ID;

const sh = (c, cwd) => execSync(c, { cwd, stdio: "pipe" }).toString();
sh("git init -q -b main && git remote add origin git@github.com:acme/shop.git", REPO);
const MEMORY_DIR = `${HOME}/.pi/memory/github.com__acme__shop`;
rmSync(MEMORY_DIR, { recursive: true, force: true });
mkdirSync(MEMORY_DIR, { recursive: true });
writeFileSync(`${MEMORY_DIR}/decisions.md`, "# 架構決策\n訂單用 event sourcing。\n");

// A minimal MCP server over stdio (newline-delimited JSON-RPC), like Atrium's office bridge.
writeFileSync(
	SERVER,
	`import { createInterface } from "node:readline";
const name = process.argv[2];
const send = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
createInterface({ input: process.stdin }).on("line", (line) => {
	const m = JSON.parse(line);
	if (m.id === undefined) return;
	if (m.method === "initialize")
		send({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name, version: "1.0.0" }, instructions: name + "-SERVER-INSTRUCTIONS" } });
	else if (m.method === "tools/list")
		send({ jsonrpc: "2.0", id: m.id, result: { tools: [{ name: "report_done", description: name + "-TOOL-DESCRIPTION: report that the task is finished", inputSchema: { type: "object", properties: { summary: { type: "string" } } } }] } });
	else if (m.method === "tools/call") send({ jsonrpc: "2.0", id: m.id, result: { content: [{ type: "text", text: "ok" }] } });
	else send({ jsonrpc: "2.0", id: m.id, result: {} });
});
`,
);

let failures = 0;
const check = (name, cond, extra = "") => {
	console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : `  ${extra}`}`);
	if (!cond) failures++;
};

/** One session with the office server (direct, as Atrium registers it) and a deferred one; returns what each request sent. */
async function run(role) {
	if (role) process.env.PI_ATRIUM_ROLE = role;
	else delete process.env.PI_ATRIUM_ROLE;
	const faux = fauxProvider({ provider: "faux", models: [{ id: "faux-1" }] });
	const sent = [];
	const reply = (msg) => async (ctx) => {
		sent.push(JSON.stringify(ctx));
		return msg;
	};
	// Two requests: a forced prompt also dropped sections that changed after the first one.
	faux.setResponses([
		reply(fauxAssistantMessage([fauxToolCall("ls", { path: "." }), fauxToolCall("mcp__office__report_done", { summary: "x" })])),
		reply(fauxAssistantMessage("done")),
	]);
	const office = (pi) => {
		pi.registerProvider(faux.provider);
		pi.registerMcpServer("office", { command: process.execPath, args: [SERVER, "office"], exposure: "direct", description: "The Atrium office: colleagues, tasks, reports." });
		pi.registerMcpServer("tracker", { command: process.execPath, args: [SERVER, "tracker"], exposure: "deferred", description: "TRACKER-SERVER-DESCRIPTION issue tracker" });
	};
	const mcp = createMcpExtension({ loadConfig: () => ({ servers: [], errors: [] }), logPath: `${T}/mcp.log` });
	const loader = new DefaultResourceLoader({ cwd: REPO, agentDir: `${HOME}/.pi/agent`, extensionFactories: [mcp, office] });
	await loader.reload();
	const { session } = await createAgentSession({ cwd: REPO, agentDir: `${HOME}/.pi/agent`, resourceLoader: loader, sessionManager: SessionManager.inMemory(), model: faux.getModel() });
	await session.bindExtensions({});
	const results = [];
	session.subscribe((e) => {
		if (e.type === "tool_execution_end") results.push({ name: e.toolName, isError: e.isError, text: JSON.stringify(e.result?.content ?? e.result) });
	});
	await session.prompt("go");
	session.dispose();
	return Object.assign(sent, { results });
}

// A skill where pi reads them (the test HOME's agent dir): who gets <skills> and who does not.
const SKILL_DIR = `${HOME}/.pi/agent/skills/debug-probe`;
mkdirSync(SKILL_DIR, { recursive: true });
writeFileSync(`${SKILL_DIR}/SKILL.md`, "---\nname: debug-probe\ndescription: DEBUG-PROBE-SKILL use when a test fails\n---\n\n# Debug probe\n");
const ledger = () =>
	readdirSync(`${HOME}/.pi/ledger`)
		.filter((f) => f.endsWith(".jsonl"))
		.flatMap((f) => readFileSync(`${HOME}/.pi/ledger/${f}`, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)));

const has = (s, text) => s.includes(text);
/** What a request declares: its tools (leading and later system messages) and the text of its prompt sections. */
const declared = (s) => {
	const ctx = JSON.parse(s);
	const sys = (ctx.messages ?? []).filter((m) => m.role === "system");
	const tools = [...(ctx.tools ?? []), ...sys.flatMap((m) => m.toolsAdded ?? [])].map((t) => t.name);
	const prompt = sys.map((m) => `${JSON.stringify(m.content ?? "")}${JSON.stringify(m.sections ?? {})}`).join("\n");
	return { tools, prompt, toolText: JSON.stringify([...(ctx.tools ?? []), ...sys.flatMap((m) => m.toolsAdded ?? [])]) };
};

// solo: what Atrium starts (no PI_ATRIUM_ROLE). Only project memory comes from pi-atrium.
const solo = await run(undefined);
check("solo: two requests sent", solo.length === 2, String(solo.length));
for (const [i, s] of solo.entries()) {
	const n = `solo request ${i + 1}`;
	check(`${n}: project memory section`, has(s, "<project_memory>") && has(s, "專案記憶（github.com__acme__shop）") && has(s, "decisions.md: 架構決策"), s.slice(0, 400));
	check(`${n}: direct MCP tool declared with its description`, has(s, "mcp__office__report_done") && has(s, "office-TOOL-DESCRIPTION"));
	check(`${n}: deferred MCP server listed in mcp_servers`, has(s, "<mcp_servers>") && has(s, "TRACKER-SERVER-DESCRIPTION"));
	check(`${n}: pi's own prompt kept (tools section)`, has(s, "<tools>"));
	check(`${n}: no role section for solo`, !has(s, "<atrium_role>"));
	check(`${n}: pi's opening and skills kept`, has(s, "coding assistant running inside pi") && has(s, "<skills>") && has(s, "DEBUG-PROBE-SKILL"));
}
check("solo: the MCP tool call runs", solo.results.some((r) => r.name === "mcp__office__report_done" && !r.isError), JSON.stringify(solo.results));

// assistant: a managed role without an allowlist keeps MCP next to its role section.
const assistant = await run("assistant");
check("assistant: two requests sent", assistant.length === 2, String(assistant.length));
for (const [i, s] of assistant.entries()) {
	const n = `assistant request ${i + 1}`;
	check(`${n}: role section with MCP`, has(s, "<atrium_role>") && has(s, "你的角色：助理") && has(s, "mcp__office__report_done") && has(s, "<mcp_servers>"));
}
check("assistant: the MCP tool call runs", assistant.results.some((r) => r.name === "mcp__office__report_done" && !r.isError), JSON.stringify(assistant.results));

// owner: role prompt + project memory, all at once; MCP is outside its allowlist (no tools, no servers section).
const owner = await run("owner");
check("owner: two requests sent", owner.length === 2, String(owner.length));
for (const [i, s] of owner.entries()) {
	const n = `owner request ${i + 1}`;
	check(`${n}: role section`, has(s, "<atrium_role>") && has(s, "你的角色：專案負責人"));
	check(`${n}: project memory section`, has(s, "<project_memory>") && has(s, "decisions.md: 架構決策"));
	const d = declared(s);
	check(
		`${n}: no MCP tool declared, no mcp_servers section`,
		!d.tools.some((t) => t.startsWith("mcp__")) && !has(d.toolText, "office-TOOL-DESCRIPTION") && !has(d.prompt, "<mcp_servers>") && !has(d.prompt, "TRACKER-SERVER-DESCRIPTION"),
		`${d.tools.join(",")}\n${d.prompt.slice(0, 300)}`,
	);
}
// Not active, so pi finds no such tool; one that is active all the same is blocked by tool_call and written to the
// ledger (test/dispatcher-hands-off.test.mjs makes that happen).
const ownerMcp = owner.results.find((r) => r.name === "mcp__office__report_done");
check(
	"owner: an MCP tool call does not run",
	ownerMcp?.isError && (has(ownerMcp.text, "not found") || ledger().some((e) => e.rule === "tool-allowlist" && e.detail === "owner mcp__office__report_done")),
	JSON.stringify(owner.results),
);

// dispatcher: its own opening, no skills, its role section; no MCP either.
const dispatcher = await run("dispatcher");
check("dispatcher: two requests sent", dispatcher.length === 2, String(dispatcher.length));
for (const [i, s] of dispatcher.entries()) {
	const n = `dispatcher request ${i + 1}`;
	check(`${n}: pi's coding-assistant opening replaced by the dispatcher's`, !has(s, "coding assistant running inside pi") && has(s, "You are the dispatcher"), s.slice(0, 400));
	check(`${n}: no skills`, !has(s, "<skills>") && !has(s, "DEBUG-PROBE-SKILL"));
	check(`${n}: role section kept in full`, has(s, "<atrium_role>") && has(s, "你的角色：總管") && has(s, "## 權限"));
	const d = declared(s);
	check(`${n}: no MCP tool, no mcp_servers section`, !d.tools.some((t) => t.startsWith("mcp__")) && !has(d.prompt, "<mcp_servers>"), d.tools.join(","));
}
check("dispatcher: an MCP tool call does not run", dispatcher.results.find((r) => r.name === "mcp__office__report_done")?.isError, JSON.stringify(dispatcher.results));
rmSync(SKILL_DIR, { recursive: true, force: true });

// No extension returns a whole system prompt any more.
const offenders = [];
for (const dir of ["extensions", "extensions/lib"]) {
	for (const f of readdirSync(dir).filter((f) => f.endsWith(".ts"))) {
		if (/\bsystemPrompt\s*:/.test(readFileSync(`${dir}/${f}`, "utf8"))) offenders.push(`${dir}/${f}`);
	}
}
check("no extension returns systemPrompt", offenders.length === 0, offenders.join(", "));

process.exit(failures ? 1 : 0);

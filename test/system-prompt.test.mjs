// The role prompt and project memory are system prompt sections, not a returned (forced) prompt:
// a forced prompt made pi drop every other section, so agents (Atrium's pi colleagues among them,
// which run as "solo" with an office MCP server added by `-e`) did not know their MCP tools.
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
	faux.setResponses([reply(fauxAssistantMessage(fauxToolCall("ls", { path: "." }))), reply(fauxAssistantMessage("done"))]);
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
	await session.prompt("go");
	session.dispose();
	return sent;
}

const has = (s, text) => s.includes(text);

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
}

// owner: role prompt + project memory + MCP, all at once.
const owner = await run("owner");
check("owner: two requests sent", owner.length === 2, String(owner.length));
for (const [i, s] of owner.entries()) {
	const n = `owner request ${i + 1}`;
	check(`${n}: role section`, has(s, "<atrium_role>") && has(s, "你的角色：專案負責人"));
	check(`${n}: project memory section`, has(s, "<project_memory>") && has(s, "decisions.md: 架構決策"));
	check(`${n}: direct MCP tool declared with its description`, has(s, "mcp__office__report_done") && has(s, "office-TOOL-DESCRIPTION"));
	check(`${n}: deferred MCP server listed in mcp_servers`, has(s, "<mcp_servers>") && has(s, "TRACKER-SERVER-DESCRIPTION"));
}

// No extension returns a whole system prompt any more.
const offenders = [];
for (const dir of ["extensions", "extensions/lib"]) {
	for (const f of readdirSync(dir).filter((f) => f.endsWith(".ts"))) {
		if (/\bsystemPrompt\s*:/.test(readFileSync(`${dir}/${f}`, "utf8"))) offenders.push(`${dir}/${f}`);
	}
}
check("no extension returns systemPrompt", offenders.length === 0, offenders.join(", "));

process.exit(failures ? 1 : 0);

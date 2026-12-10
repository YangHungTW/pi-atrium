/**
 * roles: dispatcher / owner / worker / reviewer, chosen by PI_ATRIUM_ROLE (set by the launchers).
 *
 * - Active tools per role.
 * - Appends roles/<role>.md to the system prompt.
 * - Dispatcher only reads and hands on: no bash, edit or write; read, grep, find, ls and the dispatch tools
 *   (extensions/dispatch.ts). Owner and reviewer may only `write` inside .pi-task/.
 * - Dispatcher and owner: herdr reports (`<hc from=...>`) that arrive while busy are
 *   queued as follow-ups instead of steering the current turn.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { getRole, isTaskPath, type Role, TASK_DIR } from "./lib/common.ts";
import { loadConfig } from "./lib/config.ts";

const here = dirname(fileURLToPath(import.meta.url));

const ATRIUM_TOOLS = [
	"projects_list",
	"board",
	"req_update",
	"req_define",
	"req_worktree",
	"req_verify",
	"req_kill",
	"open_pr",
	"stage_done",
	"stage_approve",
	"memory_read",
	"memory_propose",
	"run_gate",
	"metrics",
	"impossible",
	"task_start",
	"task_update",
	"task_accept",
	"owner_dispatch",
	"agent_send",
	"terminals",
];

/** pi's own tools that only read: all the dispatcher has besides the dispatch tools. */
const READ_TOOLS = ["read", "grep", "find", "ls"];

/** Which pi-atrium tools each role gets; `edit` / `write` handled separately; readOnly: pi's read tools only, no bash. */
const ROLE_TOOLS: Record<Exclude<Role, "solo">, { kit: string[]; noEdit: boolean; noWrite: boolean; readOnly?: boolean }> = {
	dispatcher: {
		kit: [
			"projects_list",
			"board",
			"req_verify",
			"stage_approve",
			"req_kill",
			"metrics",
			"impossible",
			"task_start",
			"task_accept",
			"owner_dispatch",
			"agent_send",
			"terminals",
		],
		noEdit: true,
		noWrite: true,
		readOnly: true,
	},
	owner: {
		kit: ["board", "req_update", "req_define", "req_worktree", "open_pr", "stage_done", "memory_read", "memory_propose", "run_gate", "impossible"],
		noEdit: true,
		noWrite: false,
	},
	worker: { kit: ["memory_read", "run_gate"], noEdit: false, noWrite: false },
	reviewer: { kit: ["memory_read", "run_gate"], noEdit: true, noWrite: false },
	assistant: { kit: ["task_update"], noEdit: false, noWrite: false },
	admin: { kit: ["task_update"], noEdit: false, noWrite: false },
};

const LABEL: Record<Role, string> = {
	dispatcher: "總管",
	owner: "負責人",
	worker: "WORKER",
	reviewer: "REVIEWER",
	assistant: "助理",
	admin: "管理員",
	solo: "SOLO",
};

function loadRolePrompt(role: Role): string {
	if (role === "solo") return "";
	const file = join(here, "..", "roles", `${role}.md`);
	return existsSync(file) ? readFileSync(file, "utf8").trim() : "";
}

export default function roles(pi: ExtensionAPI) {
	const role = getRole();
	const rolePrompt = loadRolePrompt(role);

	pi.on("session_start", async (_event, ctx) => {
		// Restrictions first: nothing below may prevent them from applying.
		if (role !== "solo") {
			const available = new Set(pi.getAllTools().map((t) => t.name));
			const spec = ROLE_TOOLS[role];
			const next = new Set(pi.getActiveTools().filter((t) => !ATRIUM_TOOLS.includes(t)));
			for (const name of spec.kit) if (available.has(name)) next.add(name);
			if (spec.noEdit) next.delete("edit");
			if (spec.noWrite) next.delete("write");
			if (spec.readOnly) {
				next.delete("bash");
				for (const name of READ_TOOLS) if (available.has(name)) next.add(name);
			}
			pi.setActiveTools([...next]);
		}
		try {
			if (ctx.hasUI) ctx.ui.setStatus("pi-atrium-role", `${LABEL[role]}${process.env.HC_TERMINAL_ID ? ` · ${process.env.HC_TERMINAL_ID}` : ""}`);
		} catch {
			// cosmetic only
		}
		// A wrong setting is left out (defaults apply instead): say so, never ignore it silently.
		const { error } = loadConfig();
		if (error && ctx.hasUI) ctx.ui.notify(`pi-atrium 設定有誤。有誤的設定檔整份先不採用、有誤的環境變數該項不採用，改用預設：\n${error}`, "error");
	});

	// A section, never a returned systemPrompt. pi treats a returned prompt as forced and then drops
	// every other system section (MCP servers, tools added later) for the rest of the run.
	pi.on("before_agent_start", async (event) => {
		if (rolePrompt) event.systemPromptOptions.sections.atrium_role = rolePrompt;
		return undefined;
	});

	pi.on("tool_call", async (event, ctx) => {
		if (role === "solo" || role === "worker" || role === "assistant" || role === "admin") {
			if (role !== "solo" && ATRIUM_TOOLS.includes(event.toolName) && !ROLE_TOOLS[role].kit.includes(event.toolName)) {
				return { block: true, reason: `${LABEL[role]} 不能使用 ${event.toolName}。` };
			}
			return undefined;
		}
		if (!ROLE_TOOLS[role].kit.includes(event.toolName) && ATRIUM_TOOLS.includes(event.toolName)) {
			return { block: true, reason: `${LABEL[role]} 不能使用 ${event.toolName}。` };
		}
		// a second lock: the tool is not active for it either (session_start)
		if (role === "dispatcher" && event.toolName === "bash") {
			return { block: true, reason: "總管不執行指令。專案的事用 owner_dispatch 交給負責人，不屬於任何專案的事用 task_start。" };
		}
		if (role === "owner" && event.toolName === "bash" && /\bgit\s+worktree\s+add\b/.test(String((event.input as { command?: unknown }).command ?? ""))) {
			return { block: true, reason: "請用 req_worktree 建立需求的 worktree，位置和分支才會一致，也會記錄到看板。" };
		}
		if (event.toolName === "edit") {
			return { block: true, reason: `${LABEL[role]} 不改程式碼。${role === "dispatcher" ? "請交給專案負責人。" : "請派給 worker。"}` };
		}
		if (event.toolName === "write") {
			if (role === "dispatcher") return { block: true, reason: "總管不寫檔案。請交給專案負責人。" };
			const path = String((event.input as { path?: unknown }).path ?? "");
			if (!isTaskPath(ctx.cwd, path)) {
				return {
					block: true,
					reason: `${LABEL[role]} 只能寫 ${TASK_DIR}/ 底下的檔案（需求說明、REVIEW.md、筆記）。程式碼請派給 worker。`,
				};
			}
		}
		return undefined;
	});

	pi.on("input", async (event) => {
		if (role !== "dispatcher" && role !== "owner") return { action: "continue" };
		if (event.source === "extension") return { action: "continue" };
		if (event.streamingBehavior !== "steer") return { action: "continue" };
		if (!event.text.trimStart().startsWith("<hc ")) return { action: "continue" };
		pi.sendUserMessage(event.text, { deliverAs: "followUp" });
		return { action: "handled" };
	});
}

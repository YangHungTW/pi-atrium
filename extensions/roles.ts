/**
 * roles: dispatcher / owner / worker / reviewer / verifier, chosen by PI_ATRIUM_ROLE (set by the launchers).
 *
 * - Active tools per role.
 * - Appends roles/<role>.md to the system prompt.
 * - Dispatcher only reads and hands on: no bash, edit or write; read, grep, find, ls and the dispatch tools
 *   (extensions/dispatch.ts). The owner has no bash either: read tools, `write` inside .pi-task/ only, and
 *   worker_start / reviewer_start / verifier_start, which start them in the requirement's worktree. Reviewer
 *   and verifier: no edit, `write` inside .pi-task/ only; the verifier records its acceptance with verify_report.
 *   Worker and reviewer report to the requirement's owner with owner_report (extensions/report.ts).
 * - Researcher (research_start, lib/research.ts): in the project's main checkout, no requirement, no worktree; bash
 *   that only reads, `write` inside .pi-task/research/ only, no edit; answers with research_report.
 * - The researcher starts only in a project's main checkout. Worker, reviewer and verifier start only in a requirement's worktree (not a main checkout, on the branch the board records,
 *   as the board has it). Anywhere else: nothing they are asked reaches the model, every tool is refused.
 * - Dispatcher and owner: an allowlist, not a list of what is taken away. Exactly their tools (READ_TOOLS, the owner's
 *   `write`, their kit) are active at session start and before every prompt, and a call to any other tool is blocked
 *   and written to the ledger: MCP tools (mcp__*, also those of servers that connect later), codemode, tool_search,
 *   tools of other extensions and tools registered after session start. The MCP servers section is left out of
 *   their prompt. Reading stays as it was: read, grep, find and ls are not limited to any folder.
 * - Dispatcher: its prompt opens with DISPATCHER_PREAMBLE instead of pi's coding-assistant opening, and the skills
 *   (development how-tos for those who change code) are left out of it.
 * - Dispatcher and owner: herdr reports (`<hc from=...>`) that arrive while busy are
 *   queued as follow-ups instead of steering the current turn.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { absPath, appendLedger, getRole, isTaskPath, realPath, type Role, TASK_DIR } from "./lib/common.ts";
import { listReqs } from "./lib/board-store.ts";
import { checkoutOf, HOOK_BYPASS } from "./lib/main-checkout.ts";
import { researchBashBlock, researchDir, researchMayWrite } from "./lib/research.ts";
import { loadConfig } from "./lib/config.ts";
import { asker, askerLabel } from "./lib/permission-ask.ts";
import { setSelfLabel, withTerminal } from "./lib/agent-names.ts";

const here = dirname(fileURLToPath(import.meta.url));

/** pi's system prompt section listing the MCP servers whose tools are not declared (its MCP extension). */
const MCP_SERVERS = "mcp_servers";

const ATRIUM_TOOLS = [
	"projects_list",
	"board",
	"req_update",
	"owner_reply",
	"req_define",
	"req_worktree",
	"req_branch",
	"req_verify",
	"req_kill",
	"open_pr",
	"stage_done",
	"req_realign",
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
	"owner_reply",
	"agent_send",
	"terminals",
	"worker_start",
	"reviewer_start",
	"verifier_start",
	"verify_report",
	"owner_report",
	"research_start",
	"research_report",
];

/** pi's own tools that only read: all the dispatcher has besides the dispatch tools. */
const READ_TOOLS = ["read", "grep", "find", "ls"];

/**
 * The opening of the dispatcher's prompt, in place of pi's "You are a coding assistant…": what it is, before its
 * role section (roles/dispatcher.md) says how.
 */
export const DISPATCHER_PREAMBLE =
	"You are the dispatcher (總管) of pi-atrium, the one agent the person talks to across all their projects. You do not change files, run commands or write code: you find out which project a request belongs to, hand it to that project's owner or to an assistant with your tools, keep track of the board, and tell the person clearly what is waiting for them. Your role section below has the rules.";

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
		kit: [
			"board",
			"req_update",
			"owner_reply",
			"req_define",
			"req_worktree",
			"req_branch",
			"worker_start",
			"reviewer_start",
			"verifier_start",
			"research_start",
			"agent_send",
			"terminals",
			"open_pr",
			"stage_done",
			"req_realign",
			"memory_read",
			"memory_propose",
			"run_gate",
			"impossible",
		],
		noEdit: true,
		noWrite: false,
		readOnly: true,
	},
	worker: { kit: ["memory_read", "run_gate", "owner_report"], noEdit: false, noWrite: false },
	reviewer: { kit: ["memory_read", "run_gate", "owner_report"], noEdit: true, noWrite: false },
	verifier: { kit: ["memory_read", "run_gate", "verify_report"], noEdit: true, noWrite: false },
	researcher: { kit: ["memory_read", "research_report"], noEdit: true, noWrite: false },
	assistant: { kit: ["task_update"], noEdit: false, noWrite: false },
	admin: { kit: ["task_update"], noEdit: false, noWrite: false },
};

/** The dispatcher's and the owner's allowlist: the only tools they may have or call. Others have none (undefined). */
export function toolAllowlist(role: Role): Set<string> | undefined {
	if (role !== "dispatcher" && role !== "owner") return undefined;
	return new Set([...READ_TOOLS, ...(role === "owner" ? ["write"] : []), ...ROLE_TOOLS[role].kit]);
}

const LABEL: Record<Role, string> = {
	dispatcher: "總管",
	owner: "負責人",
	worker: "WORKER",
	reviewer: "REVIEWER",
	verifier: "驗收員",
	researcher: "研究員",
	assistant: "助理",
	admin: "管理員",
	solo: "SOLO",
};

/**
 * Why a worker, reviewer or verifier may not work in `cwd`, or undefined when it is a requirement's worktree: a linked
 * worktree (not a main checkout), recorded on the board as that requirement's worktree, on the branch the board records.
 */
export function notReqWorktree(cwd: string): string | undefined {
	const c = checkoutOf(cwd);
	if (!c) return `${cwd} 不是 git repo。`;
	if (c.main) return `${c.top} 是專案的主 checkout，不是需求的 worktree。`;
	const top = realPath(c.top);
	const r = listReqs().find((x) => x.worktree && realPath(x.worktree) === top);
	if (!r) return `看板上沒有哪個需求的 worktree 是 ${c.top}。`;
	if (r.branch !== c.branch) return `${c.top} 是需求 ${r.project}/${r.id} 的 worktree，但目前的分支是 ${c.branch}，不是 ${r.branch}。`;
	return undefined;
}

function loadRolePrompt(role: Role): string {
	if (role === "solo") return "";
	const file = join(here, "..", "roles", `${role}.md`);
	return existsSync(file) ? readFileSync(file, "utf8").trim() : "";
}

export default function roles(pi: ExtensionAPI) {
	const role = getRole();
	const rolePrompt = loadRolePrompt(role);
	/** Set at session start for a worker, reviewer or verifier outside its requirement's worktree. */
	let refused: string | undefined;
	/** The researcher's main checkout, the only place it writes (into .pi-task/research/). */
	let researchMain: string | undefined;
	const allowlist = toolAllowlist(role);
	/** The dispatcher's or owner's active tools cut to the allowlist, when anything else got in (an MCP server connecting, a late tool). */
	const keepAllowed = () => {
		if (!allowlist) return;
		const active = pi.getActiveTools();
		if (active.some((t) => !allowlist.has(t))) pi.setActiveTools(active.filter((t) => allowlist.has(t)));
	};

	pi.on("session_start", async (_event, ctx) => {
		if (role === "worker" || role === "reviewer" || role === "verifier") {
			const why = notReqWorktree(ctx.cwd);
			if (why) {
				refused = `${LABEL[role]} 只在需求的 worktree 裡工作，不啟動：${why}請負責人用 ${role}_start 重新開。`;
				appendLedger({ type: "gate", rule: "not-req-worktree", decision: "blocked", detail: `${role} ${ctx.cwd}` });
				try {
					if (ctx.hasUI) ctx.ui.notify(refused, "error");
				} catch {}
			}
		}
		if (role === "researcher") {
			const c = checkoutOf(ctx.cwd);
			const why = !c ? `${ctx.cwd} 不是 git repo。` : !c.main ? `${c.top} 是 worktree，不是專案的主 checkout。` : undefined;
			if (why) {
				refused = `研究員只在專案的主 checkout 裡研究，不啟動：${why}請負責人用 research_start 重新開。`;
				appendLedger({ type: "gate", rule: "not-main-checkout", decision: "blocked", detail: `researcher ${ctx.cwd}` });
				try {
					if (ctx.hasUI) ctx.ui.notify(refused, "error");
				} catch {}
			} else researchMain = c!.top;
		}
		// Restrictions first: nothing below may prevent them from applying.
		if (allowlist) {
			const available = new Set(pi.getAllTools().map((t) => t.name));
			pi.setActiveTools([...allowlist].filter((t) => available.has(t)));
		} else if (role !== "solo") {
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
		// A dispatcher outside herdr (bin/pi-dispatcher with PI_ATRIUM_ALLOW_NO_HERDR=1) can read the board but start
		// no one: said in the status bar for as long as it runs, and once out loud.
		const outsideHerdr = role === "dispatcher" && !process.env.HC_TERMINAL_ID;
		try {
			// "worker - Mina · add-cart (t3p)": the name the atrium mod and the messages use (lib/agent-names.ts)
			const label = role === "solo" ? withTerminal(LABEL.solo, process.env.HC_TERMINAL_ID) : askerLabel(asker(ctx.cwd, role), role);
			if (role !== "solo") setSelfLabel(label);
			if (ctx.hasUI) {
				ctx.ui.setStatus("pi-atrium-role", outsideHerdr ? `${LABEL[role]} · 不在 herdr（無法派工）` : label);
				if (outsideHerdr) ctx.ui.notify("總管不在 herdr 裡：可以看看板，但沒辦法啟動負責人或助理。要派工請在 Herdr App 開分頁執行 pi-dispatcher。", "warning");
			}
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
		const options = event.systemPromptOptions;
		if (rolePrompt) options.sections.atrium_role = rolePrompt;
		if (allowlist) {
			keepAllowed();
			options.selectedTools = options.selectedTools.filter((t) => allowlist.has(t));
			delete options.sections[MCP_SERVERS];
		}
		if (role === "dispatcher") {
			// pi's opening (and its tool list and docs) gives way to the dispatcher's own; the sections stay
			options.customPrompt = DISPATCHER_PREAMBLE;
			options.skills = [];
		}
		return undefined;
	});

	// Tools that became active after before_agent_start (an MCP server that connected while the prompt was
	// prepared) are cut again before each turn reaches the model. tool_call blocks them in any case.
	pi.on("turn_start", async () => keepAllowed());

	// The MCP servers section and tool declarations from outside the allowlist, put on the request after this
	// extension's before_agent_start (pi's MCP extension runs later): taken out of the request itself.
	pi.on("context_with_system", async (event) => {
		if (!allowlist) return undefined;
		let changed = false;
		const messages = event.messages.map((m) => {
			if (m.role !== "system") return m;
			const sections = m.sections && MCP_SERVERS in m.sections ? Object.fromEntries(Object.entries(m.sections).filter(([k]) => k !== MCP_SERVERS)) : m.sections;
			const toolsAdded = m.toolsAdded?.some((t) => !allowlist.has(t.name)) ? m.toolsAdded.filter((t) => allowlist.has(t.name)) : m.toolsAdded;
			if (sections === m.sections && toolsAdded === m.toolsAdded) return m;
			changed = true;
			return { ...m, sections, toolsAdded };
		});
		return changed ? { messages } : undefined;
	});

	pi.on("tool_call", async (event, ctx) => {
		if (refused) return { block: true, reason: refused };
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
		if (role === "owner" && event.toolName === "bash") {
			return { block: true, reason: "負責人不執行指令：建 worktree 用 req_worktree，派工用 worker_start、reviewer_start、verifier_start，跑閘門用 run_gate。" };
		}
		if (role === "researcher") {
			if (event.toolName === "bash") {
				const command = String((event.input as { command?: unknown }).command ?? "");
				const why = HOOK_BYPASS.test(command) ? "不能繞過 pre-commit hook。" : researchBashBlock(command);
				if (why) {
					appendLedger({ type: "gate", rule: "research-read-only", decision: "blocked", detail: command.slice(0, 300) });
					return { block: true, reason: `${why}研究員不改專案；要改的事寫進答案，交給負責人開需求。` };
				}
			}
			if (event.toolName === "write") {
				const path = String((event.input as { path?: unknown }).path ?? "");
				if (!researchMain || !researchMayWrite(absPath(ctx.cwd, path), researchMain)) {
					appendLedger({ type: "gate", rule: "research-read-only", decision: "blocked", detail: path });
					return { block: true, reason: `研究員只能寫 ${researchDir(researchMain ?? ctx.cwd)}/<id>/ 底下的檔案（筆記、腳本、ANSWER.md）。` };
				}
				return undefined;
			}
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
		// the allowlist: anything else (MCP, codemode, tool_search, other extensions' tools, late ones) is never run
		if (allowlist && !allowlist.has(event.toolName)) {
			appendLedger({ type: "gate", rule: "tool-allowlist", decision: "blocked", detail: `${role} ${event.toolName}` });
			return {
				block: true,
				reason:
					role === "dispatcher"
						? `總管只能用自己的工具，不能用 ${event.toolName}。專案的事用 owner_dispatch 交給負責人，不屬於任何專案的事用 task_start。`
						: `負責人只能用自己的工具，不能用 ${event.toolName}。要做的事交給 worker（worker_start），需要使用者的請用 req_update 回報。`,
			};
		}
		return undefined;
	});

	pi.on("input", async (event, ctx) => {
		if (refused) {
			try {
				if (ctx.hasUI) ctx.ui.notify(refused, "error");
			} catch {}
			return { action: "handled" };
		}
		if (role !== "dispatcher" && role !== "owner") return { action: "continue" };
		if (event.source === "extension") return { action: "continue" };
		if (event.streamingBehavior !== "steer") return { action: "continue" };
		if (!event.text.trimStart().startsWith("<hc ")) return { action: "continue" };
		pi.sendUserMessage(event.text, { deliverAs: "followUp" });
		return { action: "handled" };
	});
}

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
 * - The researcher starts only in a project's main checkout. Worker, reviewer and verifier start only in a requirement's worktree (not a main checkout, on its req/<id> branch,
 *   as the board has it). Anywhere else: nothing they are asked reaches the model, every tool is refused.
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

const ATRIUM_TOOLS = [
	"projects_list",
	"board",
	"req_update",
	"owner_reply",
	"req_define",
	"req_worktree",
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
 * worktree (not a main checkout), on a req/ branch, recorded on the board as that requirement's worktree.
 */
export function notReqWorktree(cwd: string): string | undefined {
	const c = checkoutOf(cwd);
	if (!c) return `${cwd} 不是 git repo。`;
	if (c.main) return `${c.top} 是專案的主 checkout，不是需求的 worktree。`;
	if (!c.branch.startsWith("req/")) return `${c.top} 目前的分支是 ${c.branch || "（detached）"}，不是需求的 req/<id> 分支。`;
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
			// "worker - Mina · add-cart (t3p)": the name the atrium mod and the messages use (lib/agent-names.ts)
			const label = role === "solo" ? withTerminal(LABEL.solo, process.env.HC_TERMINAL_ID) : askerLabel(asker(ctx.cwd, role), role);
			if (role !== "solo") setSelfLabel(label);
			if (ctx.hasUI) ctx.ui.setStatus("pi-atrium-role", label);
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
		if (role === "owner" && event.toolName === "bash" && /\bgit\s+worktree\s+add\b/.test(String((event.input as { command?: unknown }).command ?? ""))) {
			return { block: true, reason: "請用 req_worktree 建立需求的 worktree，位置和分支才會一致，也會記錄到看板。" };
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

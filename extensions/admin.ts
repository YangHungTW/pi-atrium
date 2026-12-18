/**
 * admin: the only agent that may change global settings and skills, and only with your approval
 * for every single action.
 *
 * Writable (each write shows a diff and waits for approval; the old file is backed up first):
 *   ~/.pi/agent/          AGENTS.md, settings.json, skills/, prompts/, extensions/, mcp.json, models.json…
 *                         (never auth.json or sessions/)
 *   ~/.agents/skills/     shared Agent Skills
 *   ~/.pi/atrium.env         pi-atrium models and folders
 *   ~/.pi/atrium.json        pi-atrium settings (PI_ATRIUM_CONFIG)
 *   herdr-core config     ~/.config/herdr-core/ (templates…)
 *   herdr-app home        ~/.config/herdr-app/ (settings.json, AGENTS.md, mods…)
 *   adminZones            extra folders you add yourself (atrium.json, or PI_ATRIUM_ADMIN_ZONES)
 *   its own task folder   RESULT.md and notes, no approval needed
 *
 * Never, approval or not: pi-atrium's own code (change it as a project, with tests and a PR),
 * approval records, the board, the ledger, IMPOSSIBLE, project memory, credentials.
 *
 * Shell: read-only commands run freely; anything else shows the command (with warnings from the
 * permission rules) and waits for approval. Without a UI everything that needs approval is blocked.
 * Rules with severity "deny" (the engine's write commands and tokens) block first, read-only or not, and so do
 * ways past the pre-commit hook (HOOK_BYPASS: --no-verify, -n, core.hooksPath, PI_ATRIUM_ALLOW_MAIN_COMMIT).
 *
 * A project's main checkout (lib/main-checkout.ts): a write, an edit or a command that is not read-only and names
 * one shows "⚠ 這是專案主 checkout" first in the dialog's title and text. The approval works as before.
 *
 * Off in engine mode (PI_ATRIUM_ENGINE=1) and with PI_ATRIUM_ADMIN=0: every tool call is blocked.
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, relative } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { absPath, appendLedger, ATRIUM_HOME, BOARD_DIR, expandHome, getRole, IMPOSSIBLE_FILE, isWithin, LEDGER_DIR, MEMORY_ROOT, PLUGINS_DIR, STATE_DIR, TASKS_ROOT } from "./lib/common.ts";
import { adminEnabled, config, configFile, engineAuthDir } from "./lib/config.ts";
import { awayHint, awayNow, deferAsk } from "./lib/away.ts";
import { bashTouchesMain, HOOK_BYPASS, inMainCheckout, mainScope } from "./lib/main-checkout.ts";
import { BASH_RULES, flowStoreDir, isSecretPath } from "./lib/rules.ts";

export const BACKUP_DIR = join(STATE_DIR, "backups");

function agentDir(): string {
	return expandHome(process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent"));
}

function herdrAppHome(): string {
	return process.env.HERDR_APP_HOME ?? join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "herdr-app");
}

export function adminZones(): string[] {
	return [
		agentDir(),
		join(homedir(), ".agents", "skills"),
		expandHome(process.env.PI_ATRIUM_ENV ?? join(homedir(), ".pi", "atrium.env")),
		join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "herdr-core"),
		herdrAppHome(),
		configFile(),
		PLUGINS_DIR,
		...config().adminZones,
	];
}

/** Off limits even for the admin. Returns the reason, or undefined. */
export function forbidden(abs: string): string | undefined {
	if (isWithin(abs, ATRIUM_HOME)) return "pi-atrium 本身的程式要當成專案修改（有測試、review、PR），再由使用者執行 install.sh";
	if (isWithin(abs, STATE_DIR) || isWithin(abs, BOARD_DIR) || isWithin(abs, LEDGER_DIR) || isWithin(abs, flowStoreDir()) || abs === IMPOSSIBLE_FILE) {
		return "核准紀錄、看板、成本紀錄、確認紀錄（flow）和 IMPOSSIBLE 只能透過各自的工具改";
	}
	if (isWithin(abs, engineAuthDir())) return "引擎的 token 雜湊檔（engine-auth）只由引擎自己寫";
	if (isWithin(abs, MEMORY_ROOT)) return "專案記憶由各專案負責人用 memory_propose 提案";
	if (abs === join(agentDir(), "auth.json") || isWithin(abs, join(agentDir(), "sessions"))) return "憑證和對話紀錄不能改";
	if (isSecretPath(abs)) return "機密檔不能改";
	return undefined;
}

/** What a change here can affect beyond itself: shown on top of the approval dialog. */
function impact(abs: string): string | undefined {
	const a = agentDir();
	if (isWithin(abs, join(a, "extensions"))) return "⚠ 這是全域 extension：程式會在每一個 agent 裡執行，可能影響所有安全機制";
	if (abs === join(a, "settings.json")) return "⚠ 全域 pi 設定：會影響所有 agent，packages 欄位會載入新的程式";
	if (abs === join(a, "SYSTEM.md")) return "⚠ 這會取代所有 agent 的系統提示，包括 pi-atrium 的角色規則";
	if (abs === join(a, "APPEND_SYSTEM.md") || abs.endsWith("/AGENTS.md")) return "這會加進所有 agent 的系統提示";
	if (isWithin(abs, PLUGINS_DIR)) return "⚠ PR 外掛：會用你的憑證連到 PR 平台；第一次執行前還會再請你核准一次";
	if (abs === join(a, "mcp.json")) return "⚠ 全域 MCP：每個 agent 都會連上這些服務";
	if (isWithin(abs, join(a, "skills")) || isWithin(abs, join(homedir(), ".agents", "skills"))) return "全域 skill：所有 agent 都看得到";
	return undefined;
}

/** Small line diff (LCS) for the approval dialog. */
function diff(oldText: string, newText: string): string {
	const a = oldText ? oldText.split("\n") : [];
	const b = newText.split("\n");
	if (a.length * b.length > 4_000_000) return `（檔案太大，略過 diff：${a.length} 行 → ${b.length} 行）`;
	const dp: number[][] = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
	for (let i = a.length - 1; i >= 0; i--)
		for (let j = b.length - 1; j >= 0; j--)
			dp[i]![j] = a[i] === b[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
	const out: string[] = [];
	let i = 0;
	let j = 0;
	while (i < a.length && j < b.length) {
		if (a[i] === b[j]) {
			i++;
			j++;
		} else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) out.push(`- ${a[i++]}`);
		else out.push(`+ ${b[j++]}`);
	}
	while (i < a.length) out.push(`- ${a[i++]}`);
	while (j < b.length) out.push(`+ ${b[j++]}`);
	return out.length ? out.slice(0, 200).join("\n") + (out.length > 200 ? `\n…（還有 ${out.length - 200} 行）` : "") : "（沒有變更）";
}

function backup(abs: string): string | undefined {
	if (!existsSync(abs)) return undefined;
	const stamp = new Date().toISOString().replace(/[:.]/g, "-");
	const rel = isWithin(abs, homedir()) ? relative(homedir(), abs) : abs.replace(/^\/+/, "");
	const dest = join(BACKUP_DIR, stamp, rel);
	mkdirSync(dirname(dest), { recursive: true, mode: 0o700 });
	copyFileSync(abs, dest);
	return dest;
}

const READ_ONLY = new Set(["cat", "ls", "head", "tail", "grep", "rg", "find", "wc", "diff", "stat", "file", "which", "echo", "pwd", "tree", "jq", "sort", "uniq", "less"]);

/** A command runs without approval only if every part of it is a known read-only command. */
export function isReadOnly(command: string): boolean {
	if (/[^<2]>|^>|\btee\b|`|\$\(/.test(command.replace(/2>\s*\/dev\/null|>\s*\/dev\/null/g, ""))) return false;
	return command.split(/&&|\|\||;|\|/).every((part) => {
		const words = part.trim().split(/\s+/).filter(Boolean);
		if (!words.length) return true;
		const [cmd, sub, third] = words;
		if (cmd === "find") return !/\s-(delete|exec|execdir|ok|fprint\w*)\b/.test(part);
		if (cmd === "git") return ["log", "status", "diff", "show"].includes(sub ?? "");
		if (cmd === "pi") return sub === "--version" || sub === "--list-models" || sub === "list";
		if (cmd === "hc") return ["ls", "get", "read", "templates"].includes(sub ?? "") && third !== "--force";
		return READ_ONLY.has(cmd!);
	});
}

/** The line that opens the dialog when an action reaches a project's main checkout. */
const mainMark = (main: string | undefined) => (main ? `⚠ 這是專案主 checkout（${main}）` : "");

async function approve(ctx: ExtensionContext, title: string, body: string, kind: string, detail: string): Promise<boolean> {
	if (!ctx.hasUI) {
		appendLedger({ type: "admin", kind, decision: "blocked-no-ui", detail: detail.slice(0, 300) });
		return false;
	}
	// away mode (lib/away.ts): nobody to approve, kept for the person's return
	if (awayNow()) {
		deferAsk({ who: "admin", ...(process.env.HC_TERMINAL_ID ? { terminal: process.env.HC_TERMINAL_ID } : {}), kind: "admin", rule: kind, cwd: ctx.cwd, title, detail: body });
		return false;
	}
	const ok = await ctx.ui.confirm(title, body, { blockedKind: "permission" });
	appendLedger({ type: "admin", kind, decision: ok ? "approved" : "denied", detail: detail.slice(0, 300) });
	return ok;
}

export default function admin(pi: ExtensionAPI) {
	if (getRole() !== "admin") return;

	pi.on("tool_call", async (event, ctx) => {
		if (!adminEnabled()) {
			appendLedger({ type: "admin", kind: "admin-off", decision: "blocked", detail: event.toolName });
			return { block: true, reason: "這個 office 關閉了管理員（引擎模式或 PI_ATRIUM_ADMIN=0）。" };
		}
		const input = event.input as { path?: unknown; command?: unknown; content?: unknown; edits?: unknown; oldText?: unknown; newText?: unknown };

		if (event.toolName === "read" || event.toolName === "grep" || event.toolName === "find" || event.toolName === "ls") {
			const raw = String(input.path ?? "");
			if (!raw) return undefined;
			const target = absPath(ctx.cwd, raw);
			if (isSecretPath(target) || target === join(agentDir(), "auth.json")) {
				return { block: true, reason: "管理員不讀憑證和機密檔。需要的值請向使用者詢問。" };
			}
			return undefined;
		}

		if (event.toolName === "write" || event.toolName === "edit") {
			const target = absPath(ctx.cwd, String(input.path ?? ""));
			// its own task folder: notes and RESULT.md
			if (isWithin(target, ctx.cwd) && isWithin(ctx.cwd, TASKS_ROOT)) return undefined;
			const no = forbidden(target);
			if (no) return { block: true, reason: `不能改 ${target}：${no}。` };
			if (!adminZones().some((z) => isWithin(target, z))) {
				return {
					block: true,
					reason: `${target} 不在管理員可以改的範圍（~/.pi/agent、~/.agents/skills、atrium.env、atrium.json、herdr 設定，或使用者在 atrium.json 的 adminZones／PI_ATRIUM_ADMIN_ZONES 加的資料夾）。`,
				};
			}
			const old = existsSync(target) ? readFileSync(target, "utf8") : "";
			let preview: string;
			if (event.toolName === "write") {
				preview = diff(old, String(input.content ?? ""));
			} else {
				const edits = Array.isArray(input.edits) ? (input.edits as { oldText?: string; newText?: string }[]) : [{ oldText: String(input.oldText ?? ""), newText: String(input.newText ?? "") }];
				preview = edits.map((e) => diff(e.oldText ?? "", e.newText ?? "")).join("\n⋯\n");
			}
			const warn = impact(target);
			const main = mainMark(inMainCheckout(target, ctx.cwd, mainScope(ctx.cwd, [TASKS_ROOT])));
			const ok = await approve(
				ctx,
				`${main ? `${main}：` : ""}${old ? "修改" : "新增"}全域檔案：${target.replace(homedir(), "~")}`,
				`${main ? `${main}\n\n` : ""}${warn ? `${warn}\n\n` : ""}${preview}`,
				event.toolName,
				target,
			);
			if (!ok) return { block: true, reason: "使用者沒有核准這個變更。請問使用者要怎麼調整，不要換個方式再試。" };
			const saved = backup(target);
			if (saved) appendLedger({ type: "admin-backup", file: target, backup: saved });
			return undefined;
		}

		if (event.toolName === "bash") {
			const command = String(input.command ?? "");
			const denied = BASH_RULES.find((r) => r.severity === "deny" && r.pattern.test(command));
			if (denied) {
				appendLedger({ type: "admin", kind: denied.id, decision: "blocked", detail: command.slice(0, 300) });
				return { block: true, reason: `不允許：${denied.label}。這類動作只能由使用者或引擎執行，不能核准。` };
			}
			if (HOOK_BYPASS.test(command)) {
				appendLedger({ type: "admin", kind: "hook-bypass", decision: "blocked", detail: command.slice(0, 300) });
				return { block: true, reason: "不能繞過 pre-commit hook（--no-verify、-n、core.hooksPath、PI_ATRIUM_ALLOW_MAIN_COMMIT），也不能核准。真的要在主 checkout commit，請使用者自己執行。" };
			}
			if (isReadOnly(command)) return undefined;
			const hits = BASH_RULES.filter((r) => r.pattern.test(command)).map((r) => `⚠ ${r.label}`);
			const main = mainMark(bashTouchesMain(command, ctx.cwd, mainScope(ctx.cwd, [TASKS_ROOT])));
			const ok = await approve(
				ctx,
				`${main ? `${main}：` : ""}管理員要執行指令`,
				`${main ? `${main}\n\n` : ""}${hits.length ? `${hits.join("\n")}\n\n` : ""}$ ${command}`,
				"bash",
				command,
			);
			return ok ? undefined : { block: true, reason: `使用者沒有核准這個指令。請問使用者要怎麼調整，不要換個方式再試。${awayHint()}` };
		}

		// any other tool: pi-atrium's own tools are limited by roles.ts; everything else asks
		if (!["task_update", "read", "grep", "find", "ls"].includes(event.toolName)) {
			const ok = await approve(ctx, `管理員要使用 ${event.toolName}`, JSON.stringify(event.input, null, 2).slice(0, 2000), event.toolName, event.toolName);
			return ok ? undefined : { block: true, reason: "使用者沒有核准。" };
		}
		return undefined;
	});
}

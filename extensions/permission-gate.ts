/**
 * permission-gate: ask before dangerous actions.
 *
 * - Interactive: shows a confirm dialog with blockedKind "permission".
 *   pi then reports `blocked (permission)` to herdr on its own, so the lead
 *   is notified and the person can approve from the herdr pane or phone.
 * - No UI (print/json mode): the action is blocked.
 *
 * Every decision is written to the ledger.
 */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { homedir } from "node:os";
import { join } from "node:path";
import { absPath, appendLedger, BOARD_DIR, getRole, IMPOSSIBLE_FILE, isWithin, KIT_HOME, MEMORY_ROOT, STATE_DIR } from "./lib/common.ts";

interface BashRule {
	id: string;
	label: string;
	pattern: RegExp;
}

export const BASH_RULES: BashRule[] = [
	{ id: "rm-recursive", label: "遞迴刪除檔案", pattern: /\brm\s+(-[a-zA-Z]*[rR][a-zA-Z]*|--recursive)\b/ },
	{ id: "git-push", label: "git push", pattern: /\bgit\s+push(\s|$)/ },
	{
		id: "git-destructive",
		label: "會丟掉變更的 git 指令",
		pattern: /\bgit\s+(reset\s+--hard|clean\s+-[a-zA-Z]*f[a-zA-Z]*|branch\s+-D|worktree\s+remove\s+--force|stash\s+(drop|clear))\b/,
	},
	{ id: "sudo", label: "sudo", pattern: /\bsudo\b/ },
	{ id: "curl-sh", label: "下載後直接執行", pattern: /\b(curl|wget)\b[^|;&]*\|\s*(sudo\s+)?(ba|z|da)?sh\b/ },
	{
		id: "production",
		label: "動到 production",
		pattern: /\b(RAILS_ENV|RACK_ENV|NODE_ENV|APP_ENV)=prod(uction)?\b|--env[= ]prod(uction)?\b|\bkamal\s+deploy\b|\bcap\s+production\b/,
	},
	{
		id: "db-destructive",
		label: "破壞性資料庫指令",
		pattern: /\bdb:(drop|reset|schema:load|truncate_all)\b|\bDROP\s+(TABLE|DATABASE)\b|\bTRUNCATE\s+TABLE\b/i,
	},
	{
		id: "secrets",
		label: "讀寫機密檔（.env、金鑰、雲端憑證）",
		pattern:
			/(^|[\s'"=/<>])\.env(?!\.(example|sample|template|dist)\b)(\.[\w.-]+)?(\s|$|['"])|\.aws\/(credentials|config|sso)|\.ssh\/|\.netrc\b|\.docker\/config\.json|\.config\/gh\/|\.pi\/agent\/auth\.json|\.pi\/kit\.env|\bmaster\.key\b|config\/credentials\/[\w.-]+\.key\b|\.(pem|p12|pfx)\b|\bid_(rsa|ed25519|ecdsa)\b|\bsecurity\s+find-(generic|internet)-password\b|\bcredentials:(show|edit)\b|\bprintenv\b|^\s*env\s*($|\|)/,
	},
	{
		id: "cloud-cli",
		label: "使用雲端 / 基礎設施 CLI（會用到你的權限）",
		pattern:
			/(^|[\s;&|(])(aws|gcloud|az)\s+(?!sts\s+get-caller-identity\b|sso\s+login\b|--version\b)\S|\bkubectl\s+(apply|delete|create|edit|exec|scale|rollout|patch|replace|drain)\b|\bterraform\s+(apply|destroy|import|state\s+rm)\b|\bpulumi\s+(up|destroy)\b/,
	},
	{
		id: "github-write",
		label: "在 GitHub 上做寫入動作",
		pattern:
			/\bgh\s+(repo\s+(create|delete|edit|rename|archive|fork)|pr\s+(create|merge|close|edit|comment|review)|issue\s+(create|close|delete|edit|comment)|release|secret|variable|workflow\s+(run|enable|disable)|run\s+(rerun|cancel|delete)|gist|ssh-key|auth\s+(token|refresh)|api\b.*(-X|--method)\s*(POST|PUT|PATCH|DELETE))\b/,
	},
	{
		id: "exfiltration",
		label: "把資料傳到外部",
		pattern:
			/\bcurl\b[^|;&]*(\s(-d|--data[\w-]*|-F|--form|-T|--upload-file)(\s|=|@)|\s-X\s*(POST|PUT|PATCH))|\bwget\b[^|;&]*--post-(data|file)|\b(scp|sftp)\s|\brsync\b[^|;&]*\s[\w.-]+@?[\w.-]+:|\b(nc|ncat|netcat|socat)\s|\b(ngrok|cloudflared)\s/,
	},
	{
		id: "hc-remote",
		label: "在其他機器上執行（herdr、ssh）",
		pattern: /\bssh\s+(?!-V\b)\S|\bhc\s+(run|exec|file|put|attach)\b[^|;&]*\s--on\b|\bhc\s+machine\s+(add|login|rm)\b/,
	},
	{ id: "hc-keys", label: "對其他 agent 按鍵（可能代為核准）", pattern: /\bhc\s+keys\b/ },
	{ id: "hc-force", label: "強制送訊息給 blocked 的 agent", pattern: /\bhc\s+send\b.*\s--force\b/ },
	{ id: "hc-server", label: "停止或重啟 herdr core", pattern: /\bhc\s+server\s+(stop|restart)\b/ },
	{
		id: "protected-config",
		label: "用 shell 改 pi-kit、pi 設定、專案記憶或 herdr 設定",
		pattern:
			/(\.pi\/(memory|kit|kit-state|board|agent|kit\.env|impossible\.json)|herdr-core\/|herdr-app\/)[^|;&]*(>|\btee\b|\bmv\b|\bcp\b|\brm\b|\bln\b|\bchmod\b|\bsed\s+-i\b|\bperl\s+-[a-z]*i)|(>|\btee\b|\bmv\b|\bcp\b|\brm\b|\bln\b|\bchmod\b|\bsed\s+-i\b|\bperl\s+-[a-z]*i)[^|;&]*(\.pi\/(memory|kit|kit-state|board|agent|kit\.env|impossible\.json)|herdr-core\/|herdr-app\/)|\bpi\s+(install|remove|uninstall|update|config)\b/,
	},
];

/** Files whose contents must not reach the model without your approval. */
export function isSecretPath(abs: string): boolean {
	const home = homedir();
	if (/(^|\/)\.env(\.[\w.-]+)?$/.test(abs) && !/\.env\.(example|sample|template|dist)$/.test(abs)) return true;
	if (/\.(pem|p12|pfx|key)$/.test(abs) || /(^|\/)id_(rsa|ed25519|ecdsa)(\.pub)?$/.test(abs)) return true;
	if (/(^|\/)config\/master\.key$/.test(abs) || /(^|\/)config\/credentials\/[^/]+\.key$/.test(abs)) return true;
	const homeSecrets = [".aws", ".ssh", ".netrc", ".docker/config.json", ".config/gh", ".pi/agent/auth.json", ".pi/kit.env", ".kube", ".gnupg"];
	return homeSecrets.some((p) => isWithin(abs, join(home, p)));
}

async function ask(ctx: ExtensionContext, label: string, detail: string, rule: string): Promise<boolean> {
	if (!ctx.hasUI) {
		appendLedger({ type: "gate", rule, decision: "blocked-no-ui", detail: detail.slice(0, 300) });
		return false;
	}
	const ok = await ctx.ui.confirm(`需要確認：${label}`, detail, { blockedKind: "permission" });
	appendLedger({ type: "gate", rule, decision: ok ? "allowed" : "denied", detail: detail.slice(0, 300) });
	return ok;
}

export default function permissionGate(pi: ExtensionAPI) {
	pi.on("tool_call", async (event, ctx) => {
		// bash
		if (event.toolName === "bash") {
			const command = String((event.input as { command?: unknown }).command ?? "");
			const hit = BASH_RULES.find((r) => r.pattern.test(command));
			if (!hit) return undefined;
			const ok = await ask(ctx, hit.label, command, hit.id);
			return ok ? undefined : { block: true, reason: `使用者未核准：${hit.label}。請換個做法，或請使用者自己執行。` };
		}

		// read / grep / find / ls on secrets
		if (event.toolName === "read" || event.toolName === "grep" || event.toolName === "find" || event.toolName === "ls") {
			const raw = String((event.input as { path?: unknown }).path ?? "");
			if (!raw) return undefined;
			const target = absPath(ctx.cwd, raw);
			if (isSecretPath(target)) {
				const ok = await ask(ctx, "讀取機密檔", target, "secrets-read");
				return ok ? undefined : { block: true, reason: `使用者未核准讀取機密檔：${target}。需要的值請向使用者詢問，不要自己讀。` };
			}
			return undefined;
		}

		// write / edit
		if (event.toolName === "write" || event.toolName === "edit") {
			const raw = String((event.input as { path?: unknown }).path ?? "");
			const target = absPath(ctx.cwd, raw);

			if (isWithin(target, STATE_DIR) || isWithin(target, KIT_HOME) || isWithin(target, BOARD_DIR) || target === IMPOSSIBLE_FILE) {
				appendLedger({ type: "gate", rule: "self-protect", decision: "blocked", detail: target });
					return { block: true, reason: "pi-kit 本身、核准紀錄和需求看板不能由 agent 直接修改（看板請用 req_update）。" };
			}
			if (isWithin(target, MEMORY_ROOT)) {
				appendLedger({ type: "gate", rule: "memory-direct", decision: "blocked", detail: target });
				return {
					block: true,
					reason:
						getRole() === "owner" || getRole() === "solo"
							? "專案記憶不能直接寫入，請改用 memory_propose，由使用者核准。"
							: "worker 和 reviewer 不能寫專案記憶。請把學到的東西寫進 .pi-task/SUMMARY.md。",
				};
			}
			if (isSecretPath(target)) {
				const ok = await ask(ctx, "修改機密檔", target, "secrets-file");
				return ok ? undefined : { block: true, reason: `使用者未核准修改機密檔：${target}` };
			}
			const tmp = process.env.TMPDIR ?? "/tmp";
			if (!isWithin(target, ctx.cwd) && !isWithin(target, tmp) && !isWithin(target, "/tmp")) {
				const ok = await ask(ctx, "寫到目前專案以外的位置", target, "outside-cwd");
				return ok ? undefined : { block: true, reason: `使用者未核准寫到專案外：${target}` };
			}
		}
		return undefined;
	});
}

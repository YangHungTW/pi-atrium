/**
 * The permission rules, shared by permission-gate (every role) and admin (its own stricter flow).
 */
import { homedir } from "node:os";
import { join } from "node:path";
import { isWithin } from "./common.ts";
import { dataDir } from "./config.ts";

/** Shell writes into one office's data root (PI_ATRIUM_DATA) are asked, like those into ~/.pi. */
function dataRules(): BashRule[] {
	const data = dataDir();
	if (!data) return [];
	const dir = data.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	const write = String.raw`(>|\btee\b|\bmv\b|\bcp\b|\brm\b|\bln\b|\bchmod\b|\bsed\s+-i\b|\bperl\s+-[a-z]*i)`;
	return [
		{
			id: "protected-data",
			label: "用 shell 改這個 office 的 pi-atrium 資料（PI_ATRIUM_DATA）",
			pattern: new RegExp(`${dir}(\\/|\\s|$)[^|;&]*${write}|${write}[^|;&]*${dir}(\\/|\\s|$)`),
		},
	];
}

export interface BashRule {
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
			/(^|[\s'"=/<>])\.env(?!\.(example|sample|template|dist)\b)(\.[\w.-]+)?(\s|$|['"])|\.aws\/(credentials|config|sso)|\.ssh\/|\.netrc\b|\.docker\/config\.json|\.config\/gh\/|\.pi\/agent\/auth\.json|\.pi\/(atrium|kit|atrium-credentials)\.env|\bmaster\.key\b|config\/credentials\/[\w.-]+\.key\b|\.(pem|p12|pfx)\b|\bid_(rsa|ed25519|ecdsa)\b|\bsecurity\s+find-(generic|internet)-password\b|\bcredentials:(show|edit)\b|\bprintenv\b|^\s*env\s*($|\|)/,
	},
	{
		id: "cloud-cli",
		label: "使用雲端 / 基礎設施 CLI（會用到你的權限）",
		pattern:
			/(^|[\s;&|(])(aws|gcloud|az)\s+(?!sts\s+get-caller-identity\b|sso\s+login\b|--version\b)\S|\bkubectl\s+(apply|delete|create|edit|exec|scale|rollout|patch|replace|drain)\b|\bterraform\s+(apply|destroy|import|state\s+rm)\b|\bpulumi\s+(up|destroy)\b/,
	},
	{
		id: "github-write",
		label: "在 GitHub、GitLab 上做寫入動作",
		pattern:
			/\bglab\s+(mr\s+(create|merge|close|approve|update|note|delete)|repo\s+(create|delete|archive|fork)|release|variable|auth\s+login|api\b.*(-X|--method)\s*(POST|PUT|PATCH|DELETE))\b|\bgh\s+(repo\s+(create|delete|edit|rename|archive|fork)|pr\s+(create|merge|close|edit|comment|review)|issue\s+(create|close|delete|edit|comment)|release|secret|variable|workflow\s+(run|enable|disable)|run\s+(rerun|cancel|delete)|gist|ssh-key|auth\s+(token|refresh)|api\b.*(-X|--method)\s*(POST|PUT|PATCH|DELETE))\b/,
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
		label: "用 shell 改 pi-atrium、pi 設定、專案記憶或 herdr 設定",
		pattern:
			/(\.pi\/(memory|atrium|atrium-state|atrium-plugins|atrium\.env|atrium\.json|atrium-credentials\.env|kit|kit-state|kit\.env|board|agent|impossible\.json)|herdr-core\/|herdr-app\/)[^|;&]*(>|\btee\b|\bmv\b|\bcp\b|\brm\b|\bln\b|\bchmod\b|\bsed\s+-i\b|\bperl\s+-[a-z]*i)|(>|\btee\b|\bmv\b|\bcp\b|\brm\b|\bln\b|\bchmod\b|\bsed\s+-i\b|\bperl\s+-[a-z]*i)[^|;&]*(\.pi\/(memory|atrium|atrium-state|atrium-plugins|atrium\.env|atrium\.json|atrium-credentials\.env|kit|kit-state|kit\.env|board|agent|impossible\.json)|herdr-core\/|herdr-app\/)|\bpi\s+(install|remove|uninstall|update|config)\b/,
	},
	...dataRules(),
];

/** Files whose contents must not reach the model without your approval. */
export function isSecretPath(abs: string): boolean {
	const home = homedir();
	if (/(^|\/)\.env(\.[\w.-]+)?$/.test(abs) && !/\.env\.(example|sample|template|dist)$/.test(abs)) return true;
	if (/\.(pem|p12|pfx|key)$/.test(abs) || /(^|\/)id_(rsa|ed25519|ecdsa)(\.pub)?$/.test(abs)) return true;
	if (/(^|\/)config\/master\.key$/.test(abs) || /(^|\/)config\/credentials\/[^/]+\.key$/.test(abs)) return true;
	const homeSecrets = [".aws", ".ssh", ".netrc", ".docker/config.json", ".config/gh", ".pi/agent/auth.json", ".pi/atrium.env", ".pi/kit.env", ".pi/atrium-credentials.env", ".kube", ".gnupg"];
	if (process.env.PI_ATRIUM_ENV && isWithin(abs, process.env.PI_ATRIUM_ENV)) return true; // one office's atrium.env
	return homeSecrets.some((p) => isWithin(abs, join(home, p)));
}


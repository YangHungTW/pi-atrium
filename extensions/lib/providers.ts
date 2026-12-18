/**
 * PR providers: where open_pr opens the PR and where merge state is checked.
 *
 * Built in (plugins/pr/ in pi-atrium): github (gh), gitlab (glab), bitbucket (Cloud), bitbucket-dc (Data Center / Server).
 * Chosen by the project setting `provider`, else from the origin remote's host:
 *   "provider": "gitlab"
 *   "provider": { "name": "bitbucket-dc", "url": "https://bitbucket.example.com" }
 *
 * Your own: an executable at ~/.pi/atrium-plugins/pr/<name> with the same protocol (see plugins/pr/_lib.mjs).
 * It runs with your credentials, so each file runs only after you approve that exact file; any change asks again.
 * Tokens live in ~/.pi/atrium-credentials.env and are read by the provider itself, never by the model.
 */
import { awayHint, awayNow, deferAsk } from "./away.ts";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { accessSync, constants, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { appendLedger, PLUGINS_DIR, QUICK_CMD_MS, STATE_DIR, getRole } from "./common.ts";

export const BUILTIN_PROVIDERS = ["github", "gitlab", "bitbucket", "bitbucket-dc"] as const;
const BUILTIN_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "plugins", "pr");
const APPROVALS = join(STATE_DIR, "plugin-approvals.json");

export interface ProviderSetting {
	name: string;
	url?: string;
}

export interface Provider {
	name: string;
	options: Record<string, unknown>;
	file: string;
	builtin: boolean;
	remote: string;
}

type Exec = (cmd: string, args: string[], opts?: { cwd?: string; timeout?: number }) => Promise<{ stdout: string; code: number }>;

/** Validate the project setting. */
export function parseProviderSetting(raw: unknown): ProviderSetting | undefined | { error: string } {
	if (raw === undefined) return undefined;
	const o = typeof raw === "string" ? { name: raw } : raw;
	if (!o || typeof o !== "object" || Array.isArray(o)) return { error: "provider 要是名稱字串，或 { \"name\": ..., \"url\": ... }" };
	const { name, url, ...rest } = o as Record<string, unknown>;
	if (Object.keys(rest).length) return { error: `provider 不認得這些欄位：${Object.keys(rest).join("、")}` };
	if (typeof name !== "string" || !/^[a-z0-9][a-z0-9-]{0,40}$/.test(name)) return { error: "provider 的 name 只能用小寫英數與 -" };
	if (url !== undefined && (typeof url !== "string" || !/^https?:\/\/[^\s]+$/.test(url))) return { error: "provider 的 url 要是 http(s) 網址" };
	return { name, ...(url ? { url } : {}) };
}

/** github / gitlab / bitbucket from the remote's host; undefined when it cannot tell. */
export function detectProvider(remote: string): string | undefined {
	const m = remote.match(/^[\w.-]+@([^:/]+):/) ?? remote.match(/^[a-z+]+:\/\/(?:[^@/]+@)?([^/:]+)/i);
	const host = m?.[1]?.toLowerCase() ?? "";
	if (host === "github.com" || /(^|\.)github\./.test(host)) return "github";
	if (host === "gitlab.com" || /(^|\.)gitlab\./.test(host)) return "gitlab";
	if (host === "bitbucket.org") return "bitbucket";
	if (/(^|\.)bitbucket\./.test(host)) return "bitbucket-dc";
	return undefined;
}

export async function resolveProvider(exec: Exec, dir: string, setting: ProviderSetting | undefined): Promise<Provider | { error: string }> {
	const r = await exec("git", ["-C", dir, "remote", "get-url", "origin"], { timeout: QUICK_CMD_MS });
	const remote = r.code === 0 ? r.stdout.trim() : "";
	if (!remote) return { error: "這個 repo 沒有 origin remote，不知道要在哪裡開 PR。" };
	const name = setting?.name ?? detectProvider(remote);
	if (!name) {
		return { error: `無法從 remote（${remote}）判斷 PR 平台。請在專案設定寫 provider：${BUILTIN_PROVIDERS.join("、")}，或你自己的外掛名稱。` };
	}
	const options = setting?.url ? { url: setting.url } : {};
	if ((BUILTIN_PROVIDERS as readonly string[]).includes(name)) {
		return { name, options, file: join(BUILTIN_DIR, `${name}.mjs`), builtin: true, remote };
	}
	const file = join(PLUGINS_DIR, "pr", name);
	if (!existsSync(file)) return { error: `找不到 PR 外掛「${name}」：內建的有 ${BUILTIN_PROVIDERS.join("、")}；自己的外掛要放在 ${file}。` };
	try {
		accessSync(file, constants.X_OK);
	} catch {
		return { error: `${file} 沒有執行權限（chmod +x）。` };
	}
	return { name, options, file, builtin: false, remote };
}

function loadApprovals(): Record<string, string> {
	try {
		return JSON.parse(readFileSync(APPROVALS, "utf8")) as Record<string, string>;
	} catch {
		return {};
	}
}

/** Your own plugin runs only after you approve this exact file. */
async function approvePlugin(p: Provider, ctx: ExtensionContext | undefined): Promise<true | string> {
	if (p.builtin) return true;
	const content = readFileSync(p.file);
	const fp = createHash("sha256").update(content).digest("hex");
	const approvals = loadApprovals();
	if (approvals[p.file] === fp) return true;
	if (!ctx?.hasUI) return `PR 外掛 ${p.file} 還沒經過使用者核准，或內容有變。請在互動模式執行，讓使用者核准。`;
	// away mode (lib/away.ts): nobody to approve it now
	if (awayNow()) {
		deferAsk({ who: getRole(), ...(process.env.HC_TERMINAL_ID ? { terminal: process.env.HC_TERMINAL_ID } : {}), kind: "plugin", title: "PR 外掛要先核准才能執行", detail: p.file });
		return `PR 外掛 ${p.file} 還沒經過使用者核准，或內容有變。${awayHint().trim()}`;
	}
	const preview = content.toString("utf8").split("\n").slice(0, 40).join("\n");
	const ok = await ctx.ui.confirm(
		approvals[p.file] ? "PR 外掛的內容有變更，要允許執行嗎？" : "第一次執行這個 PR 外掛，要允許嗎？",
		`${p.file}（sha256 ${fp.slice(0, 12)}）\n外掛會用你的憑證連到 PR 平台。\n\n${preview}`,
		{ blockedKind: "permission" },
	);
	appendLedger({ type: "plugin-approval", file: p.file, decision: ok ? "approved" : "denied" });
	if (!ok) return `使用者沒有核准 PR 外掛：${p.file}`;
	approvals[p.file] = fp;
	mkdirSync(STATE_DIR, { recursive: true, mode: 0o700 });
	writeFileSync(APPROVALS, JSON.stringify(approvals, null, 2), { mode: 0o600 });
	return true;
}

/** Run one action; JSON in on stdin, JSON out on stdout. */
export async function callProvider<T>(
	p: Provider,
	action: "create_pr" | "pr_status",
	input: Record<string, unknown>,
	ctx: ExtensionContext | undefined,
	timeoutMs = 120_000,
): Promise<{ ok: true; data: T } | { ok: false; error: string }> {
	const approved = await approvePlugin(p, ctx);
	if (approved !== true) return { ok: false, error: approved };
	const [cmd, args] = p.builtin ? [process.execPath, [p.file, action]] : [p.file, [action]];
	const payload = JSON.stringify({ ...input, remote: p.remote, options: p.options });
	const result = await new Promise<{ code: number; stdout: string; stderr: string }>((resolve) => {
		const child = spawn(cmd, args, { cwd: typeof input.dir === "string" ? input.dir : undefined, stdio: ["pipe", "pipe", "pipe"] });
		let stdout = "";
		let stderr = "";
		const timer = setTimeout(() => child.kill("SIGTERM"), timeoutMs);
		child.stdout.on("data", (d) => (stdout += d));
		child.stderr.on("data", (d) => (stderr += d));
		child.on("error", (e) => {
			clearTimeout(timer);
			resolve({ code: -1, stdout, stderr: e.message });
		});
		child.on("close", (code) => {
			clearTimeout(timer);
			resolve({ code: code ?? -1, stdout, stderr });
		});
		child.stdin.end(payload);
	});
	appendLedger({ type: "provider", provider: p.name, action, code: result.code });
	if (result.code !== 0) return { ok: false, error: `${p.name}（${action}）失敗：${(result.stderr || result.stdout).trim().slice(-800) || `exit ${result.code}`}` };
	try {
		return { ok: true, data: JSON.parse(result.stdout) as T };
	} catch {
		return { ok: false, error: `${p.name}（${action}）回傳的不是 JSON：${result.stdout.slice(0, 300)}` };
	}
}

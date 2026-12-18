/**
 * memory: per-project memory outside the repo, approved by the person.
 *
 * Location: ~/.pi/memory/<project key>/*.md
 *   project key = git remote "origin" (so worktrees of one repo share it),
 *   or local__<folder> when there is no remote. Client A's memory is never
 *   loaded in client B's repo.
 *
 * - Session start: only an index (file + title + one line) goes into the system prompt.
 * - memory_read: anyone reads a file in full when needed.
 * - memory_propose: owner/solo only. Shows a diff; written only if the person approves.
 */
import { awayNow, deferAsk } from "./lib/away.ts";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { appendLedger, getRole, isWithin, localKey, MEMORY_ROOT, QUICK_CMD_MS, remoteToKey } from "./lib/common.ts";

interface Entry {
	file: string;
	title: string;
	summary: string;
}

function indexOf(dir: string): Entry[] {
	if (!existsSync(dir)) return [];
	return readdirSync(dir)
		.filter((f) => f.endsWith(".md"))
		.sort()
		.map((file) => {
			const lines = readFileSync(join(dir, file), "utf8").split("\n");
			const title = lines.find((l) => l.startsWith("# "))?.slice(2).trim() ?? basename(file, ".md");
			const summary = lines.find((l) => l.trim() && !l.startsWith("#"))?.trim().slice(0, 140) ?? "";
			return { file, title, summary };
		});
}

/** Small line diff (LCS) for the approval dialog. */
function diff(oldText: string, newText: string): string {
	const a = oldText ? oldText.split("\n") : [];
	const b = newText.split("\n");
	if (a.length * b.length > 4_000_000) return `（檔案太大，略過 diff）\n+ ${b.length} 行`;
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
	return out.length ? out.join("\n") : "（沒有變更）";
}

export default function memory(pi: ExtensionAPI) {
	const role = getRole();
	let dir = "";
	let key = "";

	async function resolveDir(cwd: string): Promise<void> {
		const r = await pi.exec("git", ["-C", cwd, "remote", "get-url", "origin"], { timeout: QUICK_CMD_MS });
		if (r.code === 0 && r.stdout.trim()) {
			key = remoteToKey(r.stdout);
		} else {
			const top = await pi.exec("git", ["-C", cwd, "rev-parse", "--show-toplevel"], { timeout: QUICK_CMD_MS });
			key = localKey(top.code === 0 && top.stdout.trim() ? top.stdout.trim() : cwd);
		}
		dir = join(MEMORY_ROOT, key);
	}

	function safeFile(name: string): string | undefined {
		const file = name.endsWith(".md") ? name : `${name}.md`;
		const full = resolve(dir, file);
		return isWithin(full, dir) && full !== dir ? full : undefined;
	}

	pi.on("session_start", async (_event, ctx) => {
		await resolveDir(ctx.cwd);
	});

	pi.on("before_agent_start", async (event, ctx) => {
		// The dispatcher works across projects; it must not carry any one project's memory.
		if (role === "dispatcher" || role === "assistant" || role === "admin") return undefined;
		if (!dir) await resolveDir(ctx.cwd);
		const entries = indexOf(dir);
		const body = entries.length
			? entries.map((e) => `- ${e.file}: ${e.title}${e.summary ? `（${e.summary}）` : ""}`).join("\n")
			: "（目前沒有記憶）";
		const howTo =
			role === "owner" || role === "solo"
				? "需要內容時用 memory_read 讀取。要新增或修改時用 memory_propose，由使用者核准。"
				: "需要內容時用 memory_read 讀取。你不能寫記憶；學到不看 code 就不會知道的事，寫進 .pi-task/SUMMARY.md 的「給記憶的建議」。";
		// A section, never a returned systemPrompt (see roles.ts): MCP and other sections must survive.
		event.systemPromptOptions.sections.project_memory = `## 專案記憶（${key}）\n${body}\n${howTo}`;
		return undefined;
	});

	pi.registerTool({
		name: "memory_read",
		label: "Memory read",
		description: "Read one file of this project's memory (decisions, pitfalls, client constraints). The index is in the system prompt.",
		parameters: Type.Object({ file: Type.String({ description: "File name from the memory index, e.g. decisions.md" }) }),
		async execute(_id, params, _signal, _onUpdate, ctx) {
			if (!dir) await resolveDir(ctx.cwd);
			const full = safeFile(params.file);
			if (!full || !existsSync(full)) {
				return { content: [{ type: "text", text: `找不到記憶檔：${params.file}` }], details: { found: false } };
			}
			return { content: [{ type: "text", text: readFileSync(full, "utf8") }], details: { found: true } };
		},
	});

	pi.registerTool({
		name: "memory_propose",
		label: "Memory propose",
		description:
			"Propose creating or replacing one memory file. The person sees a diff and approves or rejects. Only record what someone could not learn by reading the code: decisions and why, pitfalls, client constraints. Start the file with '# Title' and a one-line summary.",
		parameters: Type.Object({
			file: Type.String({ description: "File name, e.g. decisions.md" }),
			content: Type.String({ description: "The complete new content of the file" }),
			reason: Type.String({ description: "One line: why this is worth remembering" }),
		}),
		async execute(_id, params, _signal, _onUpdate, ctx) {
			if (role !== "owner" && role !== "solo") {
				return { content: [{ type: "text", text: "只有專案負責人能提案寫記憶。" }], details: { written: false } };
			}
			if (!dir) await resolveDir(ctx.cwd);
			const full = safeFile(params.file);
			if (!full) return { content: [{ type: "text", text: `不合法的檔名：${params.file}` }], details: { written: false } };
			if (!ctx.hasUI) {
				return { content: [{ type: "text", text: "沒有互動介面，無法請使用者核准，未寫入。" }], details: { written: false } };
			}
			const old = existsSync(full) ? readFileSync(full, "utf8") : "";
			// away mode (lib/away.ts): nobody to approve; kept for the person's return, proposed again then
			if (awayNow()) {
				deferAsk({ who: role, ...(process.env.HC_TERMINAL_ID ? { terminal: process.env.HC_TERMINAL_ID } : {}), kind: "memory", cwd: ctx.cwd, project: key, title: `寫入專案記憶：${key}/${basename(full)}`, detail: `理由：${params.reason}` });
				return { content: [{ type: "text", text: `使用者現在不在（離開模式），沒有請他核准，未寫入。這不是拒絕：使用者回來後再提一次。` }], details: { written: false } };
			}
			const ok = await ctx.ui.confirm(
				`寫入專案記憶：${key}/${basename(full)}`,
				`理由：${params.reason}\n\n${diff(old, params.content)}`,
				{ blockedKind: "permission" },
			);
			appendLedger({ type: "memory", file: `${key}/${basename(full)}`, decision: ok ? "approved" : "rejected" });
			if (!ok) return { content: [{ type: "text", text: "使用者拒絕這次記憶變更。" }], details: { written: false } };
			mkdirSync(dir, { recursive: true, mode: 0o700 });
			writeFileSync(full, params.content.endsWith("\n") ? params.content : `${params.content}\n`, { mode: 0o600 });
			return { content: [{ type: "text", text: `已寫入 ${full}` }], details: { written: true } };
		},
	});

	pi.registerCommand("memory", {
		description: "Show where this project's memory lives and its index",
		handler: async (_args, ctx) => {
			if (!dir) await resolveDir(ctx.cwd);
			const entries = indexOf(dir);
			ctx.ui.notify(
				[`專案記憶：${dir}`, ...(entries.length ? entries.map((e) => `- ${e.file}: ${e.title}`) : ["（目前沒有記憶）"])].join("\n"),
				"info",
			);
		},
	});
}

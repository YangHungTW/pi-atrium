/**
 * impossible: what the agents tried and could not do yet, so it can be retried when models improve.
 *
 *   ~/.pi/impossible.json   kept outside client repos
 *
 * Each entry keeps the task, where the full prompt lives, how to check success, why it failed and
 * which models were used. When the configured models change, the dispatcher can see which entries
 * were never tried with the current ones.
 *
 * Tool `impossible`: owner logs; dispatcher lists, marks retried / solved.  Command /impossible.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { appendLedger, getRole, IMPOSSIBLE_FILE } from "./lib/common.ts";

export interface Entry {
	n: number;
	ts: string;
	project: string;
	req?: string;
	task: string;
	prompt: string;
	check: string;
	failure: string;
	models: string[];
	status: "open" | "retrying" | "solved";
	tries: { ts: string; models: string[]; result: string }[];
}

export function currentModels(): string[] {
	return [process.env.PI_OWNER_MODEL ?? process.env.PI_LEAD_MODEL, process.env.PI_WORKER_MODEL]
		.filter((m): m is string => Boolean(m))
		.filter((m, i, a) => a.indexOf(m) === i);
}

function load(): Entry[] {
	try {
		return JSON.parse(readFileSync(IMPOSSIBLE_FILE, "utf8")) as Entry[];
	} catch {
		return [];
	}
}

function save(entries: Entry[]): void {
	mkdirSync(dirname(IMPOSSIBLE_FILE), { recursive: true, mode: 0o700 });
	writeFileSync(IMPOSSIBLE_FILE, JSON.stringify(entries, null, 2), { mode: 0o600 });
}

/** Open entries whose last attempt used different models than the ones configured now. */
export function retryable(entries = load(), models = currentModels()): Entry[] {
	return entries.filter((e) => {
		if (e.status === "solved") return false;
		const last = e.tries.at(-1)?.models ?? e.models;
		return models.length > 0 && models.some((m) => !last.includes(m));
	});
}

function render(entries: Entry[]): string {
	if (!entries.length) return "IMPOSSIBLE 是空的。";
	const fresh = new Set(retryable(entries).map((e) => e.n));
	return entries
		.map(
			(e) =>
				`#${e.n} [${e.project}${e.req ? `/${e.req}` : ""}] ${e.status === "solved" ? "✓ 已解決" : e.status === "retrying" ? "重試中" : "未解決"}${
					fresh.has(e.n) ? "　★ 模型更新過，可以重試" : ""
				}\n  任務：${e.task}\n  失敗原因：${e.failure}\n  怎麼驗證：${e.check}\n  prompt：${e.prompt}\n  記錄時的模型：${e.models.join("、")}${
					e.tries.length ? `\n  重試：${e.tries.map((t) => `${t.ts.slice(0, 10)} ${t.models.join("、")} → ${t.result}`).join("；")}` : ""
				}`,
		)
		.join("\n");
}

export default function impossible(pi: ExtensionAPI) {
	const role = getRole();

	pi.registerTool({
		name: "impossible",
		label: "IMPOSSIBLE",
		description:
			"The list of tasks the agents could not do yet. action=log (owner): record a task that failed after a real attempt, with where the full prompt is, how success would be checked, and why it failed. action=list: show entries (★ = configured models changed since the last try). action=retry (dispatcher): mark an entry as being retried, after handing it to the project owner as a new requirement. action=resolve (dispatcher): record the outcome of a retry.",
		parameters: Type.Object({
			action: Type.String({ description: "log, list, retry or resolve" }),
			project: Type.Optional(Type.String()),
			req: Type.Optional(Type.String({ description: "Requirement id, if any" })),
			task: Type.Optional(Type.String({ description: "log: what was asked, in one or two lines" })),
			prompt: Type.Optional(Type.String({ description: "log: where the full prompt / REQ.md is" })),
			check: Type.Optional(Type.String({ description: "log: how success would be verified (commands, criteria)" })),
			failure: Type.Optional(Type.String({ description: "log: what went wrong after a real attempt" })),
			n: Type.Optional(Type.Number({ description: "retry / resolve: entry number" })),
			solved: Type.Optional(Type.Boolean({ description: "resolve: true if the retry worked" })),
			result: Type.Optional(Type.String({ description: "resolve: one line on what happened" })),
		}),
		async execute(_id, p) {
			const entries = load();
			const out = (t: string) => ({ content: [{ type: "text" as const, text: t }], details: {} });
			if (p.action === "list") return out(render(entries));
			if (p.action === "log") {
				if (role !== "owner" && role !== "solo") return out("只有專案負責人能新增 IMPOSSIBLE。");
				if (!p.project || !p.task || !p.prompt || !p.check || !p.failure) return out("log 需要 project、task、prompt、check、failure。");
				const e: Entry = {
					n: (entries.at(-1)?.n ?? 0) + 1,
					ts: new Date().toISOString(),
					project: p.project,
					req: p.req,
					task: p.task,
					prompt: p.prompt,
					check: p.check,
					failure: p.failure,
					models: currentModels(),
					status: "open",
					tries: [],
				};
				save([...entries, e]);
				appendLedger({ type: "impossible", n: e.n, project: e.project, req: e.req ?? null });
				return out(`已記到 IMPOSSIBLE #${e.n}。模型更新後總管會提醒重試。`);
			}
			if (role !== "dispatcher" && role !== "solo") return out("只有總管能標記重試或結果。");
			const e = entries.find((x) => x.n === p.n);
			if (!e) return out(`找不到 #${p.n}`);
			if (p.action === "retry") {
				e.status = "retrying";
				e.tries.push({ ts: new Date().toISOString(), models: currentModels(), result: "進行中" });
				save(entries);
				return out(`#${e.n} 標記為重試中（${currentModels().join("、")}）。`);
			}
			if (p.action === "resolve") {
				const last = e.tries.at(-1);
				if (last && last.result === "進行中") last.result = p.result ?? (p.solved ? "成功" : "失敗");
				else e.tries.push({ ts: new Date().toISOString(), models: currentModels(), result: p.result ?? (p.solved ? "成功" : "失敗") });
				e.status = p.solved ? "solved" : "open";
				save(entries);
				return out(`#${e.n} ${p.solved ? "已解決" : "仍然做不到，保留"}。`);
			}
			return out(`不認識的 action：${p.action}`);
		},
	});

	pi.registerCommand("impossible", {
		description: "Tasks the agents could not do yet (★ = can be retried with the current models)",
		handler: async (_args, ctx) => {
			ctx.ui.notify(existsSync(IMPOSSIBLE_FILE) ? render(load()) : "IMPOSSIBLE 是空的。", "info");
		},
	});
}

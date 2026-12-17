/**
 * How pi-atrium's tool calls read in the transcript (extensions/tool-views.ts): one line naming what the call is about
 * (who a message goes to, which requirement, the verdict), and a short result, the whole of it when expanded. Pure:
 * text in, lines out; the extension colors them by tone.
 */

/** pi-atrium's tools: only these are drawn here, every other tool keeps pi's own drawing. */
export const ATRIUM_TOOLS = new Set([
	"agent_send",
	"board",
	"impossible",
	"memory_propose",
	"memory_read",
	"metrics",
	"open_pr",
	"owner_dispatch",
	"owner_reply",
	"owner_report",
	"projects_list",
	"req_define",
	"req_branch",
	"req_kill",
	"req_realign",
	"req_update",
	"req_verify",
	"req_worktree",
	"research_report",
	"research_start",
	"reviewer_start",
	"run_gate",
	"stage_approve",
	"stage_done",
	"task_accept",
	"task_start",
	"task_update",
	"terminals",
	"verifier_start",
	"verify_report",
	"worker_start",
]);

/** Lines of a result shown before it is expanded. */
export const COLLAPSED = 3;

type Args = Record<string, unknown>;

const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v : undefined);

/** One line, at most `max` characters. */
export function brief(s: string, max = 60): string {
	const one = s.replace(/[ \t\r\n]+/g, " ").trim();
	return one.length > max ? `${one.slice(0, max - 1)}…` : one;
}

/** verify_report's items: how many hold, out of how many. */
function passed(items: unknown): string | undefined {
	if (!Array.isArray(items) || !items.length) return undefined;
	const ok = items.filter((i) => (i as { pass?: unknown })?.pass === true).length;
	return `${ok}/${items.length} 條成立`;
}

/** What the call is about, after the tool's name: "→ q-20261216-scope：也看一下退款", "20261216-cart → implementing". */
export function callSummary(tool: string, a: Args = {}): string {
	const id = str(a.id) ?? str(a.req);
	const where = [str(a.project), id].filter(Boolean).join(" ");
	switch (tool) {
		case "agent_send":
			return `→ ${str(a.name) ?? "?"}${str(a.text) ? `：${brief(a.text as string)}` : ""}`;
		case "owner_dispatch":
			return `→ ${str(a.project) ?? "?"}${str(a.request) ? `：${brief(a.request as string)}` : ""}`;
		case "owner_reply":
		case "owner_report":
		case "research_report":
			return [str(a.kind), id, str(a.text) && `：${brief(a.text as string, 50)}`].filter(Boolean).join(" ").replace(" ：", "：");
		case "research_start":
			return `${id ?? "?"}${str(a.question) ? `：${brief(a.question as string)}` : ""}`;
		case "task_start":
			return brief(str(a.title) ?? id ?? "");
		case "req_update":
		case "task_update":
			return [id, str(a.status) && `→ ${a.status as string}`, str(a.note) && `（${brief(a.note as string, 40)}）`].filter(Boolean).join(" ");
		case "verify_report": {
			const verdict = a.verdict === "pass" ? "通過" : a.verdict === "fail" ? "沒過" : str(a.verdict);
			return [verdict, passed(a.items)].filter(Boolean).join("，");
		}
		case "req_branch":
			return [id, str(a.branch) ? `→ ${a.branch as string}` : str(a.ticket) && `→ ticket ${a.ticket as string}`].filter(Boolean).join(" ");
		case "worker_start":
			return [id, str(a.tier) && `（${a.tier as string}）`].filter(Boolean).join(" ");
		case "board":
			return [str(a.project), str(a.view)].filter(Boolean).join(" ");
		case "open_pr":
		case "req_verify":
			return [where, str(a.env) && `→ ${a.env as string}`].filter(Boolean).join(" ");
		case "run_gate":
			return [id, str(a.dir) && !id ? a.dir : undefined, a.force === true ? "（重跑）" : undefined].filter(Boolean).join(" ");
		case "memory_propose":
			return [str(a.file), str(a.reason) && `：${brief(a.reason as string, 50)}`].filter(Boolean).join("");
		case "impossible":
			return [str(a.action), str(a.project), str(a.req) ?? str(a.task)].filter(Boolean).join(" ");
		default:
			return where;
	}
}

export type Tone = "success" | "error" | "warning" | "muted";

/** The result text's lines to show: the first few, or all when expanded; its tone; how many lines are hidden. */
export function resultView(tool: string, a: Args, text: string, isError: boolean, expanded: boolean): { lines: string[]; tone: Tone; hidden: number } {
	const all = text.replace(/\s+$/, "").split("\n");
	while (all.length && !all[0]!.trim()) all.shift();
	let lines = expanded ? all : all.slice(0, COLLAPSED);
	if (!expanded && tool === "verify_report" && Array.isArray(a.items)) {
		// the items say more than the confirmation: ✓ / ✗ per item of the definition of done
		lines = (a.items as { done?: unknown; pass?: unknown; how?: unknown }[]).map(
			(i) => `${i?.pass === true ? "✓" : "✗"} ${typeof i?.done === "number" ? `${i.done}. ` : ""}${brief(String(i?.how ?? ""), 70)}`,
		);
		return { lines, tone: isError ? "error" : a.verdict === "pass" ? "success" : "warning", hidden: 0 };
	}
	const tone: Tone = isError ? "error" : /^(✗|錯誤|失敗|不行|拒絕|沒有通過)/.test(all[0] ?? "") ? "warning" : "muted";
	return { lines, tone, hidden: expanded ? 0 : Math.max(0, all.length - lines.length) };
}

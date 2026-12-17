/**
 * role-views: what each pi-atrium agent shows of its own work, beyond the owner's requirements (lib/owner-widget.ts):
 * - the dispatcher, above its input box: what waits for the person, permission asks first (pointing at /asks);
 * - a worker, reviewer or verifier: its requirement's contract (definition of done), with the last acceptance
 *   round's verdict on each item;
 * - a researcher: the question it is answering (.pi-task/research/<id>/QUESTION.md, written by research_start);
 * - every role: a terminal title saying what it is on ("負責人 · shop · 2 進行中"), so tabs and other windows tell
 *   the agents apart; the owner also a footer status with its open count and its context against owner.compactAtTokens.
 * Pure here: extensions/role-views.ts reads the board, herdr and the files, and sets them.
 * No pi imports: plain node.
 */
import type { Requirement } from "./board-store.ts";
import { ATTENTION_LABEL, type EngineStatus } from "./engine.ts";
import { PERMISSION, type QuestionItem } from "./ask-view.ts";

/** Each group lists at most this many items; the rest are counted. */
export const MAX_ITEMS = 3;
/** A line longer than this is cut with "…". */
export const MAX_LINE = 100;

export const cut = (s: string, n = MAX_LINE) => {
	// spaces and line breaks only: the full-width space between an id and its title stays
	const one = s.replace(/[ \t\r\n]+/g, " ").trim();
	return one.length > n ? `${one.slice(0, n - 1)}…` : one;
};

const listed = <T>(items: T[], line: (i: T) => string) => [
	...items.slice(0, MAX_ITEMS).map((i) => `  • ${cut(line(i))}`),
	...(items.length > MAX_ITEMS ? [`  …還有 ${items.length - MAX_ITEMS} 個`] : []),
];

/** How many things wait for the person: every attention item (a permission ask is one of the questions). */
export function waitingCount(s: Pick<EngineStatus, "attention">): number {
	return s.attention.reduce((n, g) => n + g.items.length, 0);
}

/**
 * The dispatcher's widget: permission asks first (they hold an agent still), then each attention group with its count
 * and first items. Nothing waiting: no lines (the widget is cleared).
 */
export function dispatcherWidgetLines(s: Pick<EngineStatus, "awaiting" | "attention">, asksCommand = true): string[] {
	const perms = s.awaiting.items.filter((i): i is QuestionItem => i.kind === "question" && i.confirmKind === PERMISSION);
	const isPerm = (i: { project: string; id: string; title: string }) => perms.some((p) => p.project === i.project && p.id === i.id && p.title === i.title);
	const lines: string[] = [];
	if (perms.length) {
		lines.push(`■ 等你核准的權限（${perms.length}）${asksCommand ? "：輸入 /asks 回答" : ""}`);
		lines.push(...listed(perms, (p) => `[${p.project}] ${p.title}`));
	}
	for (const g of s.attention) {
		const items = g.kind === "question" ? g.items.filter((i) => !isPerm(i)) : g.items;
		if (!items.length) continue;
		lines.push(`■ ${ATTENTION_LABEL[g.kind]}（${items.length}）`);
		lines.push(...listed(items, (i) => `${g.kind === "accept" ? "" : `[${i.project}] `}${i.id}　${i.title}${i.detail ? `：${i.detail}` : ""}`));
	}
	return lines;
}

/**
 * A worker's, reviewer's or verifier's widget: its requirement and each item of the definition of done, marked by the
 * last acceptance round when there is one (✓ passed, ✗ failed, □ not checked yet), and that round's verdict.
 * No contract yet: the requirement alone.
 */
export function reqWidgetLines(r: Pick<Requirement, "id" | "title" | "spec" | "acceptance" | "acceptanceFails">): string[] {
	const lines = [cut(`需求 ${r.id}　${r.title}`)];
	const done = r.spec?.done ?? [];
	const a = r.acceptance;
	if (a) lines.push(a.verdict === "pass" ? `驗收第 ${a.round} 輪：通過` : `驗收第 ${a.round} 輪沒過${r.acceptanceFails ? `（連續 ${r.acceptanceFails} 輪）` : ""}：✗ 的要修`);
	if (!done.length) return [...lines, "還沒有合約（完成定義）"];
	lines.push("完成定義：");
	done.forEach((d, i) => {
		const item = a?.items.find((x) => x.done === i + 1);
		lines.push(`  ${item ? (item.pass ? "✓" : "✗") : "□"} ${i + 1}. ${cut(d, MAX_LINE - 6)}`);
	});
	return lines;
}

/** A researcher's widget: the question's first lines. No question file: the id alone. */
export function researchWidgetLines(id: string, question: string | undefined): string[] {
	const q = (question ?? "").trim();
	if (!q) return [`研究 ${id}`];
	const shown = q.split("\n").map((l) => l.trim()).filter(Boolean);
	return [`研究 ${id} 的問題：`, ...shown.slice(0, 3).map((l) => `  ${cut(l)}`), ...(shown.length > 3 ? ["  …"] : [])];
}

/** The owner's footer status: open requirements, agents waiting for /asks, and context against the compact limit. */
export function ownerStatus(open: number, waiting: number, tokens: number | null | undefined, limit: number | null): string {
	const parts = [`${open} 個需求進行中`];
	if (waiting) parts.push(`${waiting} 個等你核准`);
	if (tokens != null && limit != null) parts.push(`context ${Math.round(tokens / 1000)}k／壓縮門檻 ${Math.round(limit / 1000)}k`);
	return parts.join(" · ");
}

const ROLE_TITLE: Record<string, string> = {
	dispatcher: "總管",
	owner: "負責人",
	worker: "worker",
	reviewer: "reviewer",
	verifier: "驗收員",
	researcher: "研究員",
	assistant: "助理",
	admin: "管理員",
};

/** A terminal title: the role, what it is on, and a count when it has one ("負責人 · shop · 2 進行中"). */
export function titleText(role: string, what?: string, count?: string): string {
	return [ROLE_TITLE[role] ?? role, what, count].filter(Boolean).join(" · ");
}

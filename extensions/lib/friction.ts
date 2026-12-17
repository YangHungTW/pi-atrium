/**
 * friction: what a requirement cost the person and the clock, read from the records pi-atrium already keeps.
 *
 * - the engine's events (events.jsonl): when the requirement was created and each change of status: the time line.
 * - the flow store (flow/events.jsonl): every confirmation asked for it (confirm.asked, with its kind and the
 *   requirement as subject) and who answered (confirm.answered: the person, or pi-atrium under a policy). One
 *   answered by the person is an interruption; from asked to answered is how long the work waited for them.
 * - the ledger: gate runs, permission-gate decisions, acceptance rounds, agents started. A ledger line belongs to
 *   the requirement when it names it (project and id, "req:<project>/<id>", or its worktree or agents by the id).
 *
 * interruptBudget (config owner.interruptBudget, owner.simpleChangeLines): a small change should not interrupt the
 * person more than a few times; open_pr counts, records it in the ledger ("interrupt-budget") and tells the owner to
 * explain when it is over.
 *
 * replay: would each of those interruptions still be asked with the rules as they are now? A permission ask is read
 * again with routineReason; a gate-command ask with the per-command approvals of lib/gate-core.ts. Everything else
 * (the plan, a prod PR, a kill) is asked as before, on purpose.
 *
 * Pure functions over parsed lines, and one reader of the files. No pi imports.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { LEDGER_DIR, realPath, STATE_DIR } from "./common.ts";
import { sameCommand } from "./gate-core.ts";
import { routineReason, worktreeContext } from "./routine.ts";

type Line = Record<string, unknown>;

export interface Ask {
	id: string;
	kind: string;
	title: string;
	detail: string;
	askedAt: string;
	answeredAt?: string;
	/** "person", or the host's name when a policy answered. */
	by?: string;
	policy?: string;
	choice?: string;
	/** permission asks: the rule, the folder and the command, from the detail. */
	rule?: string;
	where?: string;
	command?: string;
}

const str = (v: unknown): string => (typeof v === "string" ? v : "");

/** The requirement's confirmations, oldest first. */
export function asksOf(flow: Line[], project: string, req: string): Ask[] {
	const answers = new Map<string, Line>();
	for (const e of flow) if (e.type === "confirm.answered") answers.set(str(e.id), e);
	const out: Ask[] = [];
	for (const e of flow) {
		const subject = e.subject as { project?: string; req?: string } | undefined;
		if (e.type !== "confirm.asked" || subject?.project !== project || subject.req !== req) continue;
		const a = answers.get(str(e.id));
		const by = a?.by as { kind?: string; name?: string } | undefined;
		const detail = str(e.detail);
		const ask: Ask = {
			id: str(e.id),
			kind: str(e.kind),
			title: str(e.title),
			detail,
			askedAt: str(e.ts),
			...(a ? { answeredAt: str(a.ts), by: by?.kind === "person" ? "person" : (by?.name ?? by?.kind ?? "?"), choice: str(a.choice) } : {}),
			...(a && typeof a.policy === "string" ? { policy: a.policy } : {}),
		};
		if (ask.kind === "permission") {
			const [first = "", ...rest] = detail.split("\n");
			ask.rule = /規則 (\S+)/.exec(first)?.[1];
			ask.where = /位置 (.+)$/.exec(first)?.[1]?.trim();
			ask.command = rest.join("\n");
		}
		out.push(ask);
	}
	return out.sort((a, b) => a.askedAt.localeCompare(b.askedAt));
}

export const interruptions = (asks: Ask[]): Ask[] => asks.filter((a) => a.by === "person");
const waitMs = (a: Ask): number => (a.answeredAt ? Math.max(0, Date.parse(a.answeredAt) - Date.parse(a.askedAt)) : 0);
/** What an interruption was about: "permission:<rule>", or the confirmation's kind. */
export const category = (a: Ask): string => (a.kind === "permission" ? `permission:${a.rule ?? "?"}` : a.kind);

export interface Phase {
	status: string;
	from: string;
	to: string;
	ms: number;
}

/** The requirement's statuses in order, each with how long it lasted; the last one ends at its last event. */
export function timelineOf(events: Line[], project: string, req: string): Phase[] {
	const mine = events.filter((e) => e.project === project && e.id === req && typeof e.ts === "string").sort((a, b) => str(a.ts).localeCompare(str(b.ts)));
	const out: Phase[] = [];
	let status = "";
	let since = "";
	for (const e of mine) {
		const next = e.type === "req.created" ? "created" : e.type === "req.status" ? str(e.to) : "";
		if (!next) continue;
		if (status && next !== status) out.push({ status, from: since, to: str(e.ts), ms: Date.parse(str(e.ts)) - Date.parse(since) });
		if (next !== status) {
			status = next;
			since = str(e.ts);
		}
	}
	const last = str(mine.at(-1)?.ts);
	if (status && last) out.push({ status, from: since, to: last, ms: Date.parse(last) - Date.parse(since) });
	return out;
}

export interface Step {
	at: string;
	to: string;
	/** blocked: why (decision, dependency, permission…), when the record says. */
	reason?: string;
	/** What the owner wrote when it changed the status. */
	note: string;
}

/** Each change of status with what was said about it: why the requirement stopped, went back or went on. */
export function storyOf(events: Line[], project: string, req: string): Step[] {
	return events
		.filter((e) => e.project === project && e.id === req && e.type === "req.status" && typeof e.ts === "string")
		.sort((a, b) => str(a.ts).localeCompare(str(b.ts)))
		.map((e) => ({ at: str(e.ts), to: str(e.to), ...(typeof e.reason === "string" ? { reason: e.reason } : {}), note: str(e.note) }));
}

/** The time spent in each status, summed, largest first. */
export function totalsOf(phases: Phase[]): { status: string; ms: number; times: number }[] {
	const by = new Map<string, { ms: number; times: number }>();
	for (const p of phases) {
		const t = by.get(p.status) ?? { ms: 0, times: 0 };
		by.set(p.status, { ms: t.ms + p.ms, times: t.times + 1 });
	}
	return [...by].map(([status, t]) => ({ status, ...t })).sort((a, b) => b.ms - a.ms);
}

export interface LedgerCounts {
	gateRuns: number;
	gateFails: number;
	gateReuses: number;
	acceptanceRounds: number;
	acceptanceFails: number;
	agentsStarted: number;
	/** The command each failed gate run stopped at, counted. */
	failedCommands: Record<string, number>;
	/** permission-gate decisions by "<decision> <rule>". */
	rules: Record<string, number>;
}

/** The ledger lines that name the requirement, counted. */
export function ledgerOf(ledger: Line[], project: string, req: string): LedgerCounts {
	const key = `req:${project}/${req}`;
	const c: LedgerCounts = { gateRuns: 0, gateFails: 0, gateReuses: 0, acceptanceRounds: 0, acceptanceFails: 0, agentsStarted: 0, failedCommands: {}, rules: {} };
	for (const e of ledger) {
		const named = (e.project === project && e.id === req) || e.req === key || e.file === key;
		if (!named && !JSON.stringify(e).includes(req)) continue;
		if (e.type === "gate-run") {
			c.gateRuns++;
			if (e.pass === false) {
				c.gateFails++;
				const failed = str(e.failed) || "（沒有記錄是哪一條）";
				c.failedCommands[failed] = (c.failedCommands[failed] ?? 0) + 1;
			}
		} else if (e.type === "gate-reuse") c.gateReuses++;
		else if (e.type === "acceptance") {
			c.acceptanceRounds++;
			if (e.verdict === "fail") c.acceptanceFails++;
		} else if (e.type === "dispatch") c.agentsStarted++;
		else if (e.type === "gate" && typeof e.rule === "string") {
			const k = `${str(e.decision)} ${e.rule}`;
			c.rules[k] = (c.rules[k] ?? 0) + 1;
		}
	}
	return c;
}

export interface Budget {
	count: number;
	budget: number;
	lines: number;
	/** The change is small enough for the budget to apply. */
	simple: boolean;
	over: boolean;
	byCategory: Record<string, number>;
}

/** `budget` or `simpleLines` null: no budget, never over. */
export function interruptBudget(asks: Ask[], lines: number, budget: number | null, simpleLines: number | null): Budget {
	const mine = interruptions(asks);
	const byCategory: Record<string, number> = {};
	for (const a of mine) byCategory[category(a)] = (byCategory[category(a)] ?? 0) + 1;
	const simple = simpleLines !== null && lines < simpleLines;
	return { count: mine.length, budget: budget ?? 0, lines, simple, over: budget !== null && simple && mine.length > budget, byCategory };
}

/** What open_pr tells the owner when a small change went over the budget. */
export function budgetNote(b: Budget): string {
	if (!b.over) return "";
	const what = Object.entries(b.byCategory).sort((x, y) => y[1] - x[1]).map(([k, n]) => `${k} ${n} 次`).join("、");
	return `\n\n⚠ 插斷預算超標：這個需求只改了 ${b.lines} 行，卻讓使用者確認了 ${b.count} 次（目標 ${b.budget} 次以內）：${what}。在給總管的回報裡用一兩句說明原因（哪幾次本來可以避免、之後怎麼避免），不要略過。`;
}

export interface Replayed {
	ask: Ask;
	/** Why it would not be asked now; undefined: still asked. */
	now?: string;
}

/**
 * Each interruption read again with today's rules. `asks`: all of the requirement's, in order (the ones a policy
 * answered count as approved commands too).
 */
export function replay(asks: Ask[]): Replayed[] {
	const known = new Map<string, Set<string>>();
	const out: Replayed[] = [];
	for (const ask of asks) {
		let now: string | undefined;
		if (ask.kind === "permission" && ask.rule && ask.where && ask.command) {
			const top = realPath(ask.where);
			const ctx = worktreeContext(ask.where) ?? { cwd: ask.where, top, services: new Set<string>() }; // the worktree is gone: taken as it was named
			now = routineReason(ask.rule, ask.command.trim(), ctx);
		} else if (ask.kind === "approve_gate_cmds") {
			const [key = "", ...rest] = ask.detail.split("\n");
			const commands = rest.filter((l) => l.startsWith("$ ")).map((l) => sameCommand(l.slice(2).replace(/　（已核准過）$/, "")));
			// a requirement's checks also count what was approved for the project's gate (any key that is a file)
			const have = new Set([...(known.get(key) ?? []), ...(key.startsWith("req:") ? [...known].filter(([k]) => !k.startsWith("req:")).flatMap(([, v]) => [...v]) : [])]);
			if (commands.length && commands.every((c) => have.has(c))) now = "commands-already-approved";
			if (ask.choice === "approve") known.set(key, new Set([...(known.get(key) ?? []), ...commands]));
		}
		if (ask.by === "person") out.push({ ask, ...(now ? { now } : {}) });
	}
	return out;
}

const mins = (ms: number): string => (ms >= 3_600_000 ? `${(ms / 3_600_000).toFixed(1)} 小時` : ms >= 60_000 ? `${Math.round(ms / 60_000)} 分` : `${Math.round(ms / 1000)} 秒`);
const hhmm = (ts: string): string => ts.slice(5, 16).replace("T", " ");

/** The report, as markdown. */
export function frictionReport(project: string, req: string, events: Line[], flow: Line[], ledger: Line[], opts: { replay?: boolean; budget?: number | null; full?: boolean } = {}): string {
	const phases = timelineOf(events, project, req);
	const asks = asksOf(flow, project, req);
	const mine = interruptions(asks);
	const counts = ledgerOf(ledger, project, req);
	if (!phases.length && !asks.length) return `找不到 ${project}/${req} 的紀錄（事件、確認都沒有）。這台機器的紀錄裡沒有這個需求。`;
	const total = phases.reduce((n, p) => n + p.ms, 0);
	const waited = mine.reduce((n, a) => n + waitMs(a), 0);
	const lines: string[] = [`# ${project}/${req}：流程花在哪裡`, ""];
	lines.push("## 總覽");
	if (phases.length) lines.push(`- 全程：${mins(total)}（${hhmm(phases[0]!.from)} 到 ${hhmm(phases.at(-1)!.to)}，UTC）`);
	lines.push(`- 插斷使用者：${mine.length} 次，等使用者回答合計 ${mins(waited)}${total ? `（佔全程 ${Math.round((waited / total) * 100)}%）` : ""}`);
	lines.push(`- 由政策自動回答、沒有打擾使用者：${asks.filter((a) => a.by && a.by !== "person").length} 次；還沒回答：${asks.filter((a) => !a.by).length} 次`);
	lines.push(`- 閘門實際執行 ${counts.gateRuns} 次（沒過 ${counts.gateFails} 次），沿用 ${counts.gateReuses} 次；驗收 ${counts.acceptanceRounds} 輪（沒過 ${counts.acceptanceFails} 輪）；啟動 agent ${counts.agentsStarted} 次`);
	if (opts.budget !== undefined && opts.budget !== null) lines.push(`- 插斷預算 ${opts.budget} 次：${mine.length > opts.budget ? `超過 ${mine.length - opts.budget} 次` : "以內"}`);
	if (phases.length) {
		lines.push("", "## 時間合計（依狀態）", "| 狀態 | 幾段 | 合計 | 佔比 |", "|---|---|---|---|");
		for (const t of totalsOf(phases)) lines.push(`| ${t.status} | ${t.times} | ${mins(t.ms)} | ${total ? Math.round((t.ms / total) * 100) : 0}% |`);
	}
	const story = storyOf(events, project, req);
	if (story.length) {
		// why it stopped, went back or went on, in the owner's own words: the cause of the time above
		lines.push("", "## 經過（每次狀態改變時負責人寫的說明）", "| 時間（UTC） | 變成 | 上一段多久 | 說明 |", "|---|---|---|---|");
		story.forEach((s, i) => {
			const before = phases.find((p) => p.to === s.at && p.status !== s.to);
			const note = s.note.replace(/\s+/g, " ").replace(/\|/g, "¦").slice(0, opts.full ? 600 : 160);
			lines.push(`| ${hhmm(s.at)} | ${s.to}${s.reason ? `（${s.reason}）` : ""} | ${before ? mins(before.ms) : i ? "" : "—"} | ${note} |`);
		});
	}
	const failed = Object.entries(counts.failedCommands).sort((a, b) => b[1] - a[1]);
	if (failed.length) lines.push("", "## 閘門沒過時停在哪一條指令", ...failed.map(([k, n]) => `- ${n} 次：\`${k.replace(/\s+/g, " ").slice(0, 200)}\``));
	if (phases.length) {
		lines.push("", "## 各階段時間", "| 階段 | 開始（UTC） | 多久 | 佔比 |", "|---|---|---|---|");
		for (const p of phases) lines.push(`| ${p.status} | ${hhmm(p.from)} | ${mins(p.ms)} | ${total ? Math.round((p.ms / total) * 100) : 0}% |`);
	}
	const groups = new Map<string, { n: number; ms: number }>();
	for (const a of mine) {
		const g = groups.get(category(a)) ?? { n: 0, ms: 0 };
		groups.set(category(a), { n: g.n + 1, ms: g.ms + waitMs(a) });
	}
	if (groups.size) {
		lines.push("", "## 摩擦點（插斷的種類）", "| 種類 | 次數 | 等使用者合計 |", "|---|---|---|");
		for (const [k, g] of [...groups].sort((a, b) => b[1].n - a[1].n)) lines.push(`| ${k} | ${g.n} | ${mins(g.ms)} |`);
	}
	const replayed = opts.replay ? new Map(replay(asks).map((r) => [r.ask.id, r])) : undefined;
	if (mine.length) {
		lines.push("", "## 每一次插斷", `| 時間（UTC） | 種類 | 等了多久 | 內容 |${replayed ? " 現在還會問嗎 |" : ""}`, `|---|---|---|---|${replayed ? "---|" : ""}`);
		for (const a of mine) {
			const what = (a.kind === "permission" ? (a.command ?? "") : a.title).replace(/\s+/g, " ").replace(/\|/g, "¦").slice(0, 90);
			const r = replayed?.get(a.id);
			lines.push(`| ${hhmm(a.askedAt)} | ${category(a)} | ${mins(waitMs(a))} | ${what} |${replayed ? ` ${r?.now ? `不會（${r.now}）` : "會"} |` : ""}`);
		}
	}
	if (replayed) {
		const still = [...replayed.values()].filter((r) => !r.now).length;
		lines.push("", "## 回放", `用現在的規則重讀這 ${mine.length} 次插斷：${mine.length - still} 次不會再問，剩 ${still} 次。`, "權限確認是用現在的權限規則重讀指令；閘門和檢查指令是照「核准過的指令不再問」重算。計畫核准、開 PR、殺掉需求照舊會問，這是刻意的。worktree 已經不在時，是照紀錄裡的位置當成 worktree 來讀。");
	}
	if (opts.full) {
		// what the table cuts short: the whole command or detail of each interruption (of those still asked, with replay)
		const shown = mine.filter((a) => !replayed || !replayed.get(a.id)?.now);
		lines.push("", `## 完整內容${replayed ? "（現在還會問的）" : ""}`);
		for (const a of shown) lines.push("", `### ${hhmm(a.askedAt)}　${category(a)}${a.where ? `　位置 ${a.where}` : ""}`, "```", (a.kind === "permission" ? (a.command ?? "") : a.detail).trim(), "```");
	}
	const rules = Object.entries(counts.rules).sort((a, b) => b[1] - a[1]);
	if (rules.length) lines.push("", "## 權限規則（ledger）", ...rules.map(([k, n]) => `- ${k}：${n} 次`));
	return lines.join("\n");
}

function jsonl(file: string): Line[] {
	if (!existsSync(file)) return [];
	const out: Line[] = [];
	for (const l of readFileSync(file, "utf8").split("\n")) {
		if (!l.trim()) continue;
		try {
			out.push(JSON.parse(l) as Line);
		} catch {
			// a torn line: skipped
		}
	}
	return out;
}

/** The flow store's events alone: what open_pr needs to count interruptions. */
export function readFlow(state: string = STATE_DIR): Line[] {
	return jsonl(join(state, "flow", "events.jsonl"));
}

/** The records on this machine: the engine's events, the flow store's, every ledger file. */
export function readRecords(dirs: { state?: string; ledger?: string } = {}): { events: Line[]; flow: Line[]; ledger: Line[] } {
	const state = dirs.state ?? STATE_DIR;
	const ledgerDir = dirs.ledger ?? LEDGER_DIR;
	const files = existsSync(ledgerDir) ? readdirSync(ledgerDir).filter((f) => f.endsWith(".jsonl")).sort() : [];
	return { events: jsonl(process.env.PI_ATRIUM_EVENTS ?? join(state, "events.jsonl")), flow: jsonl(join(state, "flow", "events.jsonl")), ledger: files.flatMap((f) => jsonl(join(ledgerDir, f))) };
}

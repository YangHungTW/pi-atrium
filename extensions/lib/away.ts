/**
 * Away mode: the person is not there (asleep, out), so nothing may wait for them.
 *
 * On (<STATE>/away.json, set by the person with /away on in the dispatcher's pane: extensions/away.ts):
 * - a permission dialog (lib/permission-ask.ts) or the admin's approval (admin.ts) is not shown: the action is
 *   refused, the agent is told the person is away (awayHint: not a denial, do what does not need it, say so
 *   with status blocked when nothing else is left), and what it asked is kept (away-deferred.jsonl);
 * - a confirm of the flow (lib/ask-bridge.ts confirmVia: a prod PR, a risky stage command, changed gate
 *   commands) is not shown either: as in a session with no UI, the ask stays open in the flow store and the
 *   tool answers that nobody could be asked (noAskWhy). What a policy answers (a staging PR with an approved
 *   plan) goes on as always;
 * - a report for the person (lib/herdr.ts reportToDispatcherWith) is kept in the outbox instead of waking the
 *   dispatcher, which does not take the outbox while away.
 * Nothing is approved in the person's place: away mode only refuses and keeps. The dispatcher (the person's
 * own pane), a solo pi and engine mode are never away.
 *
 * Off (/away off): the kept asks and reports are given to the dispatcher as one list (awayReport), and each
 * agent that had an ask refused is told it may try again.
 *
 * No pi imports: plain node.
 */
import { appendFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { appendLedger, clock, getRole, STATE_DIR } from "./common.ts";
import { engineMode } from "./config.ts";

export const AWAY_FILE = join(STATE_DIR, "away.json");
export const AWAY_DEFERRED_FILE = join(STATE_DIR, "away-deferred.jsonl");

export interface AwayState {
	/** When the person left (ISO). */
	since: string;
}

/** An ask that was not shown because the person was away. */
export interface DeferredAsk {
	ts: string;
	/** Who asked, as the person is told ("worker - Mina · add-cart (t3p)"). */
	who: string;
	/** Its herdr terminal, when it runs in herdr: told to try again when the person is back. */
	terminal?: string;
	/** permission (a permission-gate dialog), admin (the admin's approval) or the flow's confirm kind. */
	kind: string;
	rule?: string;
	cwd?: string;
	project?: string;
	req?: string;
	title: string;
	detail: string;
}

/** The away state as the file has it; undefined when the person is there (or the file cannot be read). */
export function awayState(file = AWAY_FILE): AwayState | undefined {
	try {
		const s = JSON.parse(readFileSync(file, "utf8")) as Partial<AwayState>;
		return typeof s.since === "string" && s.since ? { since: s.since } : undefined;
	} catch {
		return undefined;
	}
}

/**
 * Whether this session must not wait for the person now. Never the dispatcher (the person's own pane: whoever
 * types there is there), a solo pi (the person's own) or engine mode (its front end answers).
 */
export function awayNow(role: string = getRole()): boolean {
	if (role === "dispatcher" || role === "solo" || engineMode()) return false;
	return awayState() !== undefined;
}

/** The person leaves. Returns the state now (the earlier one when away mode was on already). */
export function startAway(file = AWAY_FILE): AwayState {
	const on = awayState(file);
	if (on) return on;
	const state: AwayState = { since: clock().toISOString() };
	mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
	writeFileSync(file, `${JSON.stringify(state)}\n`, { mode: 0o600 });
	appendLedger({ type: "away", on: true, since: state.since });
	return state;
}

/** The person is back: the state that ended and every ask kept meanwhile (both removed). undefined: it was not on. */
export function endAway(file = AWAY_FILE, deferredFile = AWAY_DEFERRED_FILE): { state: AwayState; deferred: DeferredAsk[] } | undefined {
	const state = awayState(file);
	if (!state) return undefined;
	const deferred = readDeferred(deferredFile);
	rmSync(file, { force: true });
	rmSync(deferredFile, { force: true });
	appendLedger({ type: "away", on: false, since: state.since, deferred: deferred.length });
	return { state, deferred };
}

/** Keep an ask that was not shown. Never throws: one that cannot be kept is in the ledger all the same. */
export function deferAsk(ask: Omit<DeferredAsk, "ts">, file = AWAY_DEFERRED_FILE): void {
	const full: DeferredAsk = { ts: clock().toISOString(), ...ask, detail: ask.detail.slice(0, 2000) };
	appendLedger({ type: "away-deferred", kind: ask.kind, rule: ask.rule ?? null, who: ask.who, project: ask.project ?? null, id: ask.req ?? null, detail: ask.detail.slice(0, 300) });
	try {
		mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
		appendFileSync(file, `${JSON.stringify(full)}\n`, { mode: 0o600 });
	} catch (e) {
		appendLedger({ type: "away-deferred-lost", error: (e as Error).message });
	}
}

export function readDeferred(file = AWAY_DEFERRED_FILE): DeferredAsk[] {
	let raw = "";
	try {
		raw = readFileSync(file, "utf8");
	} catch {
		return [];
	}
	const out: DeferredAsk[] = [];
	for (const line of raw.split("\n")) {
		if (!line.trim()) continue;
		try {
			const a = JSON.parse(line) as DeferredAsk;
			if (typeof a.title === "string" && typeof a.who === "string") out.push(a);
		} catch {}
	}
	return out;
}

/** Added to what an agent is told when its action was refused because nobody could be asked; "" when the person is there. */
export function awayHint(role: string = getRole()): string {
	if (!awayNow(role)) return "";
	const how =
		role === "assistant" || role === "admin"
			? "task_update（status=blocked，reason=permission）"
			: role === "owner"
				? "req_update（status=blocked，reason=permission）"
				: role === "researcher"
					? "research_report（kind=stuck）"
					: role === "verifier"
						? "verify_report"
						: "owner_report（kind=stuck）";
	return `\n使用者現在不在（離開模式）：這不是拒絕，只是沒有人能核准，所以沒有跳確認視窗。先做不需要這個動作的部分；真的非它不可時，用 ${how}說明要做什麼、為什麼，使用者回來會看到。不要換個寫法繞過，也不要重複嘗試。`;
}

/** Why a confirm was not shown, for a tool's answer: the person is away, or the session has no UI. */
export function noAskWhy(role: string = getRole()): string {
	return awayNow(role) ? "使用者現在不在（離開模式），沒有跳確認視窗；這個確認留著，使用者回來會看到" : "沒有互動介面";
}

/** The same asks of one agent, said once with how often. */
function grouped(deferred: DeferredAsk[]): { ask: DeferredAsk; times: number }[] {
	const seen = new Map<string, { ask: DeferredAsk; times: number }>();
	for (const a of deferred) {
		const key = `${a.who}\n${a.kind}\n${a.rule ?? ""}\n${a.detail}`;
		const g = seen.get(key);
		if (g) g.times++;
		else seen.set(key, { ask: a, times: 1 });
	}
	return [...seen.values()];
}

/** At most this many kept asks are listed (the newest); the ledger has the rest (type away-deferred). */
export const AWAY_SHOWN = 20;

/**
 * What waited while the person was away, as one message for the dispatcher's own session: the asks that were
 * not shown, then the kept reports (lib/outbox.ts outboxMessage, given as text). "" is never returned: a quiet
 * absence is said too.
 */
export function awayReport(state: AwayState, deferred: DeferredAsk[], reports: string, max = AWAY_SHOWN): string {
	const groups = grouped(deferred);
	const shown = groups.slice(-max);
	const lines = shown.map(({ ask: a, times }) => {
		const where = a.project ? `[${a.project}${a.req ? `/${a.req}` : ""}] ` : "";
		const first = a.detail.split("\n").find((l) => l.trim()) ?? "";
		return `- ${where}${a.who}：${a.title}${a.rule ? `（規則 ${a.rule}）` : ""}${times > 1 ? `，試了 ${times} 次` : ""}\n  ${first.slice(0, 300)}`;
	});
	if (groups.length > shown.length) lines.unshift(`- （還有 ${groups.length - shown.length} 筆更早的沒列出，在 ledger 裡 type 為 away-deferred）`);
	return [
		`<atrium-away since="${state.since}" asks="${groups.length}">`,
		"使用者回來了，離開模式結束。把下面整理成一份清單告訴使用者，需要他決定的排在前面：",
		groups.length
			? `離開期間沒有跳出來的確認（當時都擋下了，沒有任何一個被代為核准）。提出的 agent 已經收到通知可以再試，再試時會照常跳確認，請使用者用 /asks 處理：\n${lines.join("\n")}`
			: "離開期間沒有被擋下的確認。",
		reports ? `離開期間要給使用者的回報：\n${reports}` : "離開期間沒有要給使用者的回報。",
		"</atrium-away>",
	].join("\n");
}

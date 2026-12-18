/**
 * Messages between agents through herdr-core (`hc send`). Best effort: never blocks a tool,
 * every attempt is written to the ledger.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { appendLedger, getRole, ownerOf, STATE_DIR } from "./common.ts";
import { awayNow } from "./away.ts";
import { engineMode } from "./config.ts";
import { queueReport } from "./outbox.ts";
import { noteProgress } from "./progress.ts";

/** Written by the dispatcher at session start, read by everyone who reports to it. */
export const DISPATCHER_FILE = join(STATE_DIR, "dispatcher.json");

export function dispatcherAddress(): string | undefined {
	try {
		const d = JSON.parse(readFileSync(DISPATCHER_FILE, "utf8")) as { address?: string };
		return d.address;
	} catch {
		return undefined;
	}
}

export function hcSend(pi: ExtensionAPI, to: string | undefined, text: string): string {
	return hcSendWith((cmd, args, opts) => pi.exec(cmd, args, opts), to, text);
}

/** How hcSend runs `hc`: pi.exec in a session, a child process in bin/pi-atrium (lib/engine-write.ts). */
export type Exec = (cmd: string, args: string[], opts: { timeout: number }) => Promise<{ code: number }>;

export function hcSendWith(exec: Exec, to: string | undefined, text: string): string {
	if (!to) return "（沒有可回報的對象：總管沒有在 herdr 裡執行）";
	if (to === process.env.HC_TERMINAL_ID) return "";
	void exec("hc", ["send", to, text], { timeout: 90_000 })
		.then((r) => appendLedger({ type: "report", to, ok: r.code === 0, text: text.slice(0, 200) }))
		.catch(() => appendLedger({ type: "report", to, ok: false, text: text.slice(0, 200) }));
	return `已回報給 ${to}`;
}

/**
 * A message for an owner or an assistant that must not be lost (lib/blocked.ts: what it waited for is over).
 * Like hcSend, but when `hc send` fails or there is nobody to send to (its terminal is gone), the message is
 * kept in the outbox, so the dispatcher learns of it within a minute and can hand the work over again.
 */
export function sendOrKeepWith(exec: Exec, to: string | undefined, text: string, forOwner?: { project: string; req: string }): string {
	const keep = !engineMode() && getRole() !== "solo";
	const failed = () => {
		if (keep) queueReport({ ...(to ? { to } : {}), text: `（沒送到${to ? ` ${to}` : "負責人"}，它的終端可能不在了）${text}`, why: "send-failed", ...forOwner });
	};
	if (!to) {
		failed();
		return "";
	}
	if (to === process.env.HC_TERMINAL_ID) return "";
	void exec("hc", ["send", to, text], { timeout: 90_000 })
		.then((r) => {
			appendLedger({ type: "report", to, ok: r.code === 0, text: text.slice(0, 200) });
			if (r.code !== 0) failed();
		})
		.catch(() => {
			appendLedger({ type: "report", to, ok: false, text: text.slice(0, 200) });
			failed();
		});
	return `已通知 ${to}`;
}

/**
 * A report for a requirement's owner (verify_report). To the terminal the board has (r.owner); when that send
 * fails, or there is none, to owner-<project>, the project's owner now (it may have taken over); when that fails
 * too, kept in the outbox with the project and requirement, which sends it to owner-<project> again before
 * the dispatcher gets it (lib/outbox.ts redeliverToOwners). Returns what to tell the caller.
 */
export function reportToOwnerWith(exec: Exec, r: { project: string; id: string; owner?: string }, text: string): string {
	const keep = !engineMode() && getRole() !== "solo";
	const me = process.env.HC_TERMINAL_ID;
	if (r.owner && r.owner === me) return "";
	const name = ownerOf(r.project);
	const tries = [...new Set([r.owner, name])].filter((to): to is string => !!to && to !== me);
	if (!tries.length) return "";
	const send = (to: string) =>
		exec("hc", ["send", to, text], { timeout: 90_000 }).then(
			(res) => (appendLedger({ type: "report", to, ok: res.code === 0, text: text.slice(0, 200) }), res.code === 0),
			() => (appendLedger({ type: "report", to, ok: false, text: text.slice(0, 200) }), false),
		);
	void (async () => {
		for (const to of tries) if (await send(to)) return;
		if (keep) queueReport({ to: r.owner ?? name, text, why: "send-failed", project: r.project, req: r.id });
	})();
	return `已回報給 ${tries[0]}${tries.length > 1 ? `（送不到時改送 ${tries[1]}）` : ""}`;
}

/**
 * A report for the dispatcher (the person's window). Like hcSend, but never dropped: when no dispatcher is
 * known, or `hc send` fails, the report is kept in the outbox (lib/outbox.ts) and the dispatcher takes it within a
 * minute of running. Returns what to tell the caller.
 */
export function reportToDispatcher(pi: ExtensionAPI, text: string, o: { quiet?: boolean } = {}): string {
	return reportToDispatcherWith((cmd, args, opts) => pi.exec(cmd, args, opts), text, undefined, o);
}

/** What a report kept for an absent person answers its caller. */
export const AWAY_NOTE = "（使用者現在不在：回報已存起來，他回來時會一起看到。不用等他，繼續做不需要他的部分）";

/** What a quiet report answers its caller: the agent must not think the person was told. */
export const QUIET_NOTE = "（只是進度：已記在看板，沒有另外通知總管和使用者；總管下次對話時會看到）";

/**
 * `quiet`: only progress, nothing the person has to do (lib/progress.ts). It is not sent: the dispatcher is not woken
 * for it, and reads it the next time a turn starts.
 */
export function reportToDispatcherWith(exec: Exec, text: string, to = dispatcherAddress(), o: { quiet?: boolean } = {}): string {
	// engine mode reports through events.jsonl (atrium reads it), and a solo pi has no office: nothing to keep
	const keep = !engineMode() && getRole() !== "solo";
	if (o.quiet) {
		if (!keep) return "";
		appendLedger({ type: "report", quiet: true, text: text.slice(0, 200) });
		noteProgress(text);
		return QUIET_NOTE;
	}
	if (!to) {
		if (!keep) return "（沒有可回報的對象：總管沒有在 herdr 裡執行）";
		queueReport({ text, why: "no-dispatcher" });
		return "（總管目前沒有在 herdr 裡執行：回報先存起來，總管下次啟動時會收到）";
	}
	if (to === process.env.HC_TERMINAL_ID) return "";
	// away mode (lib/away.ts): the dispatcher is not woken for someone who is not there; given as one list on /away off
	if (keep && awayNow()) {
		queueReport({ to, text, why: "away" });
		return AWAY_NOTE;
	}
	const failed = () => {
		if (keep) queueReport({ to, text, why: "send-failed" });
	};
	void exec("hc", ["send", to, text], { timeout: 90_000 })
		.then((r) => {
			appendLedger({ type: "report", to, ok: r.code === 0, text: text.slice(0, 200) });
			if (r.code !== 0) failed();
		})
		.catch(() => {
			appendLedger({ type: "report", to, ok: false, text: text.slice(0, 200) });
			failed();
		});
	return `已回報給 ${to}`;
}

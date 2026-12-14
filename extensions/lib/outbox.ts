/**
 * Reports to the dispatcher that could not be sent: <STATE>/outbox.jsonl, one JSON object a line.
 *
 * A report to the dispatcher (lib/herdr.ts reportToDispatcherWith) goes out with `hc send`, which can fail:
 * the dispatcher is not running, its terminal is gone, herdr does not answer. Such a report is kept here,
 * and the dispatcher takes everything here once a minute (board.ts), so a result always
 * reaches the person's window, if late.
 *
 * takeOutbox renames the file first, then reads it: a report appended meanwhile starts a new file and is
 * taken next time, never lost or taken twice.
 */
import { appendFileSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { appendLedger, clock, STATE_DIR } from "./common.ts";

export const OUTBOX_FILE = process.env.PI_ATRIUM_OUTBOX ?? join(STATE_DIR, "outbox.jsonl");

export interface OutboxEntry {
	ts: string;
	/** The address the report was meant for; absent when no dispatcher was known. */
	to?: string;
	text: string;
	/** no-dispatcher: no dispatcher address on file; send-failed: hc send failed or did not run. */
	why: "no-dispatcher" | "send-failed";
	/** Who wrote it: the sender's herdr terminal, when it runs in herdr. */
	from?: string;
}

/** Keep a report for the dispatcher. Never throws: a report that cannot be kept is logged to the ledger. */
export function queueReport(entry: Omit<OutboxEntry, "ts" | "from">, file = OUTBOX_FILE): void {
	const full: OutboxEntry = { ts: clock().toISOString(), ...entry, ...(process.env.HC_TERMINAL_ID ? { from: process.env.HC_TERMINAL_ID } : {}) };
	try {
		mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
		appendFileSync(file, `${JSON.stringify(full)}\n`, { mode: 0o600 });
		appendLedger({ type: "report-queued", why: entry.why, to: entry.to ?? null, text: entry.text.slice(0, 200) });
	} catch (e) {
		appendLedger({ type: "report-lost", why: entry.why, error: (e as Error).message, text: entry.text.slice(0, 200) });
	}
}

/**
 * Every kept report, oldest first, and the file emptied. Also takes what an earlier take left behind
 * (a dispatcher that ended between the rename and the read).
 */
export function takeOutbox(file = OUTBOX_FILE): OutboxEntry[] {
	const dir = dirname(file);
	const base = file.slice(dir.length + 1);
	const taking = `${file}.taking-${process.pid}-${Date.now()}`;
	try {
		renameSync(file, taking);
	} catch {
		// nothing new; a leftover may still be there
	}
	let names: string[] = [];
	try {
		names = readdirSync(dir)
			.filter((f) => f.startsWith(`${base}.taking-`))
			.sort();
	} catch {
		return [];
	}
	const out: OutboxEntry[] = [];
	for (const name of names) {
		const path = join(dir, name);
		let raw = "";
		try {
			raw = readFileSync(path, "utf8");
		} catch {
			continue;
		}
		for (const line of raw.split("\n")) {
			if (!line.trim()) continue;
			try {
				const e = JSON.parse(line) as OutboxEntry;
				if (typeof e.text === "string") out.push(e);
			} catch {
				appendLedger({ type: "report-unreadable", line: line.slice(0, 200) });
			}
		}
		try {
			unlinkSync(path);
		} catch {}
	}
	return out.sort((a, b) => a.ts.localeCompare(b.ts));
}

/** At most this many kept reports go into one message (the newest); the board has the rest's outcome. */
export const OUTBOX_SHOWN = 20;

/** The kept reports as one message for the dispatcher's own session; "" when there are none. */
export function outboxMessage(entries: OutboxEntry[], max = OUTBOX_SHOWN): string {
	if (!entries.length) return "";
	const shown = entries.slice(-max);
	const lines = shown.map((e) => `- ${e.ts}　${e.text}`);
	if (entries.length > shown.length) lines.unshift(`- （還有 ${entries.length - shown.length} 則更早的回報沒列出，在 ledger 裡 type 為 report-queued；需要時用 board 看最新狀態）`);
	return [
		`<atrium-outbox count="${entries.length}">`,
		"這些回報當時沒送到你這裡（你沒在跑，或 hc send 失敗），現在補上。請照常轉告使用者，已經處理過的就略過：",
		...lines,
		"</atrium-outbox>",
	].join("\n");
}

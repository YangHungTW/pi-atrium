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
 *
 * A report meant for a project's owner (project and req set: lib/herdr.ts reportToOwnerWith) is first sent again
 * to owner-<project>, the owner now (redeliverToOwners); only when that fails too does the dispatcher get it.
 */
import { appendFileSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { appendLedger, clock, ownerOf, STATE_DIR } from "./common.ts";

export const OUTBOX_FILE = process.env.PI_ATRIUM_OUTBOX ?? join(STATE_DIR, "outbox.jsonl");

export interface OutboxEntry {
	ts: string;
	/** The address the report was meant for; absent when no dispatcher was known. */
	to?: string;
	text: string;
	/** no-dispatcher: no dispatcher address on file; send-failed: hc send failed or did not run; away: the person is away (lib/away.ts), kept until they are back. */
	why: "no-dispatcher" | "send-failed" | "away";
	/** Who wrote it: the sender's herdr terminal, when it runs in herdr. */
	from?: string;
	/** The sender's display name ("worker - Mina · add-cart (t3p)", lib/agent-names.ts), when its session set one. */
	name?: string;
	/** Meant for this project's owner (with `req`, the requirement): sent again to owner-<project> first (redeliverToOwners). */
	project?: string;
	req?: string;
	/** Set by redeliverToOwners: sending it again to the project's owner failed too (skipped: not tried, it failed just before). */
	redelivery?: "failed" | "skipped";
}

/** Keep a report for the dispatcher. Never throws: a report that cannot be kept is logged to the ledger. */
export function queueReport(entry: Omit<OutboxEntry, "ts" | "from" | "name">, file = OUTBOX_FILE): void {
	// agent-names.ts setSelfLabel (read here directly: that module imports the board, which comes back here)
	const name = (globalThis as { [k: symbol]: unknown })[Symbol.for("pi-atrium.selfLabel")];
	const full: OutboxEntry = {
		ts: clock().toISOString(),
		...entry,
		...(process.env.HC_TERMINAL_ID ? { from: process.env.HC_TERMINAL_ID } : {}),
		...(typeof name === "string" && name ? { name } : {}),
	};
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

/**
 * Put taken reports back as they are (their time and sender kept), for a later take: what is for the person
 * while they are away (lib/away.ts). Never throws: what cannot be kept is in the ledger.
 */
export function keepOutbox(entries: OutboxEntry[], file = OUTBOX_FILE): void {
	if (!entries.length) return;
	try {
		mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
		appendFileSync(file, entries.map((e) => `${JSON.stringify(e)}\n`).join(""), { mode: 0o600 });
	} catch (e) {
		for (const lost of entries) appendLedger({ type: "report-lost", why: lost.why, error: (e as Error).message, text: lost.text.slice(0, 200) });
	}
}

type Exec = (cmd: string, args: string[], opts: { timeout: number }) => Promise<{ code: number }>;

/**
 * The taken reports meant for a project's owner (project and req set) are sent again, to owner-<project>
 * (the owner now, whoever took over). Sent: dropped here, in the ledger (report-redelivered). Not sent: kept,
 * marked, for the dispatcher (outboxMessage), so each is given to it once. Every other report is kept as it is.
 * Once a project's owner did not take one, its other reports in this round are not tried (marked skipped).
 * Until it returns, the owner reports are in a file takeOutbox takes too: a dispatcher that ends meanwhile
 * loses none (the next take gets them, and they may reach the owner twice). Its caller hands the result to
 * the dispatcher right away, with no await in between.
 */
export async function redeliverToOwners(entries: OutboxEntry[], exec: Exec, file = OUTBOX_FILE): Promise<OutboxEntry[]> {
	const mine = entries.filter((e) => e.project && e.req);
	if (!mine.length) return entries;
	const hold = `${file}.taking-hold-${process.pid}-${Date.now()}`;
	try {
		mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
		writeFileSync(hold, mine.map((e) => `${JSON.stringify(e)}\n`).join(""), { mode: 0o600 });
	} catch (e) {
		// cannot keep them while sending: the dispatcher gets them now, not sent again
		appendLedger({ type: "report-redeliver-skipped", error: (e as Error).message, count: mine.length });
		return entries;
	}
	const left: OutboxEntry[] = [];
	const down = new Set<string>();
	for (const e of entries) {
		if (!e.project || !e.req) {
			left.push(e);
			continue;
		}
		const to = ownerOf(e.project);
		if (down.has(to)) {
			appendLedger({ type: "report-redelivered", project: e.project, id: e.req, to, ok: false, skipped: true, text: e.text.slice(0, 200) });
			left.push({ ...e, redelivery: "skipped" });
			continue;
		}
		let ok = false;
		try {
			ok = (await exec("hc", ["send", to, `（這則${e.name ? `是 ${e.name} 的回報，` : ""}稍早沒送到，現在補上）${e.text}`], { timeout: 30_000 })).code === 0;
		} catch {}
		appendLedger({ type: "report-redelivered", project: e.project, id: e.req, to, ok, text: e.text.slice(0, 200) });
		if (ok) continue;
		down.add(to);
		left.push({ ...e, redelivery: "failed" });
	}
	try {
		unlinkSync(hold);
	} catch {}
	return left;
}

/** One kept report as the dispatcher reads it: one meant for a project's owner says whose it was and where it goes now. */
function outboxLine(e: OutboxEntry): string {
	const by = e.name ? `來自 ${e.name}：` : "";
	if (!e.project || !e.req) return `- ${e.ts}　${by}${e.text}`;
	const to = ownerOf(e.project);
	const failed = e.redelivery === "failed" ? "，自動重送也失敗" : e.redelivery === "skipped" ? "，自動重送也失敗：同一個負責人這輪剛送不到，這則沒有再試" : "";
	const was = e.to ? `（原收件人 ${e.to}）` : "";
	return `- ${e.ts}　原本要給 ${e.project} 的負責人（需求 ${e.req}）${failed}${was}。請轉給 ${to}（負責人不在就用 owner_dispatch 交給它）：${by}${e.text}`;
}

/** At most this many kept reports go into one message (the newest); the board has the rest's outcome. */
export const OUTBOX_SHOWN = 20;

/** The kept reports as one message for the dispatcher's own session; "" when there are none. */
export function outboxMessage(entries: OutboxEntry[], max = OUTBOX_SHOWN): string {
	if (!entries.length) return "";
	const shown = entries.slice(-max);
	const lines = shown.map(outboxLine);
	if (entries.length > shown.length) lines.unshift(`- （還有 ${entries.length - shown.length} 則更早的回報沒列出，在 ledger 裡 type 為 report-queued；需要時用 board 看最新狀態）`);
	return [
		`<atrium-outbox count="${entries.length}">`,
		"這些回報當時沒送到你這裡（你沒在跑、hc send 失敗，或使用者不在），現在補上。請照常轉告使用者，已經處理過的就略過：",
		...lines,
		"</atrium-outbox>",
	].join("\n");
}

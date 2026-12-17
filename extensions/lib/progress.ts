/**
 * Progress the person does not have to act on: <STATE>/progress.jsonl, one JSON object a line.
 *
 * A report to the dispatcher wakes it: a model turn with its whole context, and a reply to the person. Most reports
 * are only progress (planning, implementing, verifying): the board and the dispatcher's view above its input box
 * already show them. Those are kept here instead of sent (lib/herdr.ts reportToDispatcherWith, quiet), and the
 * dispatcher gets them as background the next time something does start a turn (the person writes, or a report that
 * needs the person arrives): extensions/progress.ts. So its picture stays current without a turn per stage change.
 *
 * takeProgress renames the file first, then reads it (like the outbox): a line appended meanwhile starts a new file.
 */
import { appendFileSync, mkdirSync, readFileSync, renameSync, unlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { appendLedger, clock, STATE_DIR } from "./common.ts";

export const PROGRESS_FILE = process.env.PI_ATRIUM_PROGRESS ?? join(STATE_DIR, "progress.jsonl");

/** Statuses that are only progress: nothing for the person to do or decide. */
const PROGRESS_ONLY = new Set(["queued", "planning", "implementing", "verifying"]);

/**
 * Whether a status change is only progress (kept quiet) or something for the person (sent to the dispatcher): a plan
 * to approve, a block that needs them, a PR, an end (done, delivered, cancelled, killed). A block that only waits for
 * another requirement is progress too.
 */
export function progressOnly(status: string, blockedReason?: string): boolean {
	if (status === "blocked") return blockedReason === "dependency";
	return PROGRESS_ONLY.has(status);
}

/** Lines shown to the dispatcher at once; the older ones are counted. */
export const PROGRESS_SHOWN = 20;

export interface ProgressEntry {
	ts: string;
	text: string;
}

/** Keep one line of progress. Never throws: what cannot be kept is logged to the ledger. */
export function noteProgress(text: string, file = PROGRESS_FILE): void {
	try {
		mkdirSync(dirname(file), { recursive: true });
		appendFileSync(file, `${JSON.stringify({ ts: clock().toISOString(), text } satisfies ProgressEntry)}\n`);
	} catch (e) {
		appendLedger({ type: "progress-error", error: (e as Error).message, text: text.slice(0, 200) });
	}
}

/** Everything kept so far, oldest first; the file is emptied. */
export function takeProgress(file = PROGRESS_FILE): ProgressEntry[] {
	const taken = `${file}.${process.pid}.taken`;
	try {
		renameSync(file, taken);
	} catch {
		return [];
	}
	const out: ProgressEntry[] = [];
	try {
		for (const line of readFileSync(taken, "utf8").split("\n")) {
			if (!line.trim()) continue;
			try {
				const e = JSON.parse(line) as ProgressEntry;
				if (typeof e.text === "string") out.push(e);
			} catch {
				// a torn line: skipped
			}
		}
	} finally {
		try {
			unlinkSync(taken);
		} catch {}
	}
	return out;
}

/**
 * The progress as background for the dispatcher: a requirement that moved more than once shows its last line only
 * (the lines start "[project] id「title」："), the newest PROGRESS_SHOWN lines, the rest counted.
 */
export function progressMessage(entries: ProgressEntry[], max = PROGRESS_SHOWN): string {
	const last = new Map<string, string>();
	for (const e of entries) {
		const key = /^(\[[^\]]+\] [^\s「]+)/.exec(e.text)?.[1] ?? e.text;
		last.delete(key);
		last.set(key, e.text.replace(/\s+/g, " ").trim());
	}
	const lines = [...last.values()];
	const shown = lines.slice(-max);
	const more = lines.length - shown.length;
	return [
		"<atrium-progress>",
		"自上次以來的進度（已經記在看板上，只是讓你知道現況）。不要因為這些另外回覆或轉述給使用者；使用者問起，或和他現在問的事有關時才提。",
		...(more > 0 ? [`（更早還有 ${more} 筆，用 board 看）`] : []),
		...shown.map((l) => `- ${l}`),
		"</atrium-progress>",
	].join("\n");
}

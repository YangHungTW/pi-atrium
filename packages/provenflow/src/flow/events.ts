/**
 * The event stream's lines (moved from pi-atrium's lib/events.ts): one JSON object per line, each
 * with `seq` (its line number, from 1) and `ts`. The host owns the file, the lock and the clock;
 * this is what a line looks like and how a reader picks lines.
 */
import { utf8Length } from "./text.ts";

/** Every line stays under this many bytes (a single small O_APPEND write is never interleaved). */
export const MAX_LINE = 4096;

/** What a writer gives: the event type and its fields (project, id, ...). seq and ts are added by the store. */
export interface NewEvent {
	type: string;
	[field: string]: unknown;
}

/** One line of the stream. */
export interface StoredEvent extends NewEvent {
	seq: number;
	ts: string;
}

/** The lines of one write: consecutive seq after `lastSeq`, one ts. */
export function eventLines(events: NewEvent[], lastSeq: number, ts: string): string[] {
	return events.map((e, i) => eventLine({ seq: lastSeq + i + 1, ts, ...e }));
}

/** The JSON line for one event, shortened (note, title) until it is under MAX_LINE bytes. */
export function eventLine(e: StoredEvent): string {
	let line = `${JSON.stringify(e)}\n`;
	for (let keep = 1000; utf8Length(line) >= MAX_LINE && keep > 0; keep = Math.floor(keep / 2)) {
		const short = { ...e };
		for (const k of ["note", "title"]) if (typeof short[k] === "string") short[k] = cut(short[k] as string, keep);
		line = `${JSON.stringify(short)}\n`;
	}
	return line;
}

const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);

/**
 * The seq of the last whole line in the end of a stream (`text`: its last bytes, decoded). What
 * follows the last "\n" is not a whole line yet; a line that does not parse (or the cut-off start
 * of the window) is passed over. 0 when there is none.
 */
export function lastSeqIn(text: string): number {
	const lines = text.split("\n");
	lines.pop(); // after the last "\n": empty, or a torn line
	for (let i = lines.length - 1; i >= 0; i--) {
		try {
			const seq = (JSON.parse(lines[i]!) as { seq?: unknown }).seq;
			if (Number.isInteger(seq)) return seq as number;
		} catch {
			// a broken line: look further back
		}
	}
	return 0;
}

/**
 * The events a reader takes from whole lines, in order: only well-formed ones, each seq once and
 * only above `after`; with `since` (ms since the epoch), only those with a later ts. `after` is
 * where the reader resumes next time.
 */
export function readEventLines(lines: string[], after: number, since?: number): { events: StoredEvent[]; after: number } {
	const events: StoredEvent[] = [];
	for (const line of lines) {
		let e: StoredEvent;
		try {
			e = JSON.parse(line) as StoredEvent;
		} catch {
			continue; // a broken line is skipped
		}
		if (!Number.isInteger(e.seq) || typeof e.type !== "string" || typeof e.ts !== "string") continue;
		if (e.seq <= after) continue;
		after = e.seq;
		if (since !== undefined && !(Date.parse(e.ts) > since)) continue;
		events.push(e);
	}
	return { events, after };
}

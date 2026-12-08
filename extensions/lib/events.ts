/**
 * The event stream of the engine interface (docs/engine-protocol.md, `events`):
 * <STATE_DIR>/events.jsonl (PI_ATRIUM_EVENTS), one event per line, each with `seq`.
 *
 * `seq` is the line number (from 1) and the cursor a reader resumes from: it never repeats or skips,
 * even when several pi processes write at once, because writers hold a lock file while they read
 * the last seq and append. Lines are appended with O_APPEND, each under 4 KB.
 *
 * The ledger (~/.pi/ledger) keeps its own job (cost and audit records); events are not written there.
 * No pi imports: bin/pi-atrium reads this with plain node.
 */
import { appendFileSync, closeSync, fstatSync, mkdirSync, openSync, readSync, statSync, unlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { eventLines, lastSeqIn, MAX_LINE, type NewEvent, readEventLines, type StoredEvent } from "../../packages/provenflow/src/flow/events.ts";
import { clock, STATE_DIR } from "./common.ts";

// What a line holds and how a reader picks lines live in the shared core (packages/provenflow/src/flow/events.ts);
// the file, the lock and the clock stay here.
export { MAX_LINE, type NewEvent, type StoredEvent } from "../../packages/provenflow/src/flow/events.ts";

export const EVENTS_FILE = process.env.PI_ATRIUM_EVENTS ?? join(STATE_DIR, "events.jsonl");
/** A lock older than this was left by a process that died while writing: take it over. */
const STALE_LOCK_MS = 10_000;

/**
 * Append the events of one change: one write, one timestamp, consecutive seq numbers.
 * Never throws (like the ledger): the board write that caused them has already happened.
 */
export function appendEvents(events: NewEvent[], now = clock()): void {
	if (!events.length) return;
	try {
		mkdirSync(dirname(EVENTS_FILE), { recursive: true, mode: 0o700 });
		withLock(() => {
			const { seq, torn } = tail();
			const lines = eventLines(events, seq, now.toISOString());
			// a line cut short by a crash would swallow ours: end it first
			appendFileSync(EVENTS_FILE, (torn ? "\n" : "") + lines.join(""), { mode: 0o600 });
		});
	} catch {
		// best effort, like the ledger: never break the agent over it
	}
}

/** The seq of the last event written (0 when there is none). */
export function lastSeq(): number {
	try {
		return tail().seq;
	} catch {
		return 0;
	}
}

/** The last whole line's seq, and whether the file ends in a line that was never finished. */
function tail(): { seq: number; torn: boolean } {
	let fd: number;
	try {
		fd = openSync(EVENTS_FILE, "r");
	} catch {
		return { seq: 0, torn: false }; // no events yet
	}
	try {
		const size = fstatSync(fd).size;
		if (size === 0) return { seq: 0, torn: false };
		// lines are under MAX_LINE, so the last whole one is inside the last 2 * MAX_LINE bytes
		const len = Math.min(size, 2 * MAX_LINE);
		const buf = Buffer.alloc(len);
		readSync(fd, buf, 0, len, size - len);
		return { seq: lastSeqIn(buf.toString("utf8")), torn: buf[len - 1] !== 0x0a };
	} finally {
		closeSync(fd);
	}
}

/** Run fn while holding <EVENTS_FILE>.lock, so only one process at a time picks the next seq. */
function withLock(fn: () => void): void {
	const lock = `${EVENTS_FILE}.lock`;
	const pause = new Int32Array(new SharedArrayBuffer(4));
	for (;;) {
		try {
			closeSync(openSync(lock, "wx", 0o600));
			break;
		} catch (e) {
			if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
			try {
				if (Date.now() - statSync(lock).mtimeMs > STALE_LOCK_MS) unlinkSync(lock);
			} catch {
				// gone already: try again
			}
			Atomics.wait(pause, 0, 0, 2);
		}
	}
	try {
		fn();
	} finally {
		try {
			unlinkSync(lock);
		} catch {
			// taken over as stale: nothing to release
		}
	}
}

/**
 * Reads events.jsonl: first everything after the cursor, then on each poll only whole lines added
 * since (a line still being written waits for the next poll). Never returns a seq twice, even if
 * the file is replaced.
 */
export class EventReader {
	private after: number;
	private readonly since: number | undefined;
	private offset = 0;

	/** sinceSeq: only events with a larger seq. since: only events with a later ts (ms since the epoch). */
	constructor({ sinceSeq = 0, since }: { sinceSeq?: number; since?: number } = {}) {
		this.after = sinceSeq;
		this.since = since;
	}

	poll(): StoredEvent[] {
		const { events, after } = readEventLines(this.newLines(), this.after, this.since);
		this.after = after;
		return events;
	}

	private newLines(): string[] {
		let fd: number;
		try {
			fd = openSync(EVENTS_FILE, "r");
		} catch {
			return []; // no events yet
		}
		try {
			const size = fstatSync(fd).size;
			if (size < this.offset) this.offset = 0; // replaced: read again, seq keeps us from repeating
			if (size === this.offset) return [];
			const buf = Buffer.alloc(size - this.offset);
			readSync(fd, buf, 0, buf.length, this.offset);
			const end = buf.lastIndexOf(0x0a);
			if (end < 0) return [];
			this.offset += end + 1;
			return buf.subarray(0, end).toString("utf8").split("\n").filter(Boolean);
		} finally {
			closeSync(fd);
		}
	}
}

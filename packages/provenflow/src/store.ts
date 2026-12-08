/**
 * Where a host keeps the state and the event stream. The core never touches storage itself:
 * the host loads, calls step, and commits what step returned.
 *
 * Rules every store keeps (checked by testkit/conformance.ts, storeConformance):
 * - seq starts at 1, rises by one per event, never repeats or skips, and survives a restart.
 *   In a file store it is the event's line number in events.jsonl.
 * - The events of one commit get consecutive seq numbers and the same ts (the commit's `at`),
 *   and a reader sees all of them or none.
 * - readEvents(afterSeq) returns only events with seq > afterSeq, in seq order.
 * - commit with expectRev is refused (conflict) when the store has moved on since that rev;
 *   nothing of a refused commit is kept.
 */
import type { FlowEvent, FlowState } from "./types.ts";

export type CommitResult<E = FlowEvent> =
	| { ok: true; rev: number; events: (E & { seq: number; ts: string })[] }
	| { ok: false; conflict: true; rev: number };

export interface CommitInput<S = FlowState, E = FlowEvent> {
	state: S;
	events: E[];
	/** ISO time: the ts of every event in this commit. */
	at: string;
	/** The rev the state was loaded at; omit to commit whatever the store holds now. */
	expectRev?: number;
}

export interface FlowStore<S = FlowState, E = FlowEvent> {
	/** The state and the rev it was committed at (rev 0, state undefined: nothing committed yet). */
	load(): Promise<{ state: S | undefined; rev: number }>;
	commit(input: CommitInput<S, E>): Promise<CommitResult<E>>;
	readEvents(afterSeq: number, limit?: number): Promise<(E & { seq: number; ts: string })[]>;
	lastSeq(): Promise<number>;
}

/** JSON in, JSON out: what a caller holds is never the store's own object. */
const copy = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

/** Keeps everything in memory: for tests, golden runs and hosts that keep state elsewhere. */
export class MemoryStore<S = FlowState, E = FlowEvent> implements FlowStore<S, E> {
	private state: S | undefined;
	private rev = 0;
	private readonly log: (E & { seq: number; ts: string })[] = [];

	async load(): Promise<{ state: S | undefined; rev: number }> {
		return { state: this.state === undefined ? undefined : copy(this.state), rev: this.rev };
	}

	async commit(input: CommitInput<S, E>): Promise<CommitResult<E>> {
		if (input.expectRev !== undefined && input.expectRev !== this.rev) return { ok: false, conflict: true, rev: this.rev };
		const first = this.log.length + 1;
		// seq and ts are the store's to give: whatever the caller put there is replaced
		const stored = input.events.map((e, i) => ({ ...copy(e), seq: first + i, ts: input.at }));
		this.state = copy(input.state);
		this.rev += 1;
		this.log.push(...stored);
		return { ok: true, rev: this.rev, events: copy(stored) };
	}

	async readEvents(afterSeq: number, limit?: number): Promise<(E & { seq: number; ts: string })[]> {
		const from = Math.max(0, Math.floor(afterSeq));
		const out = this.log.slice(from, limit === undefined ? undefined : from + Math.max(0, limit));
		return copy(out);
	}

	async lastSeq(): Promise<number> {
		return this.log.length;
	}
}

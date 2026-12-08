/**
 * provenflow's FlowStore in files, for pi-atrium: the host keeps the core's state and event stream,
 * the core never touches storage (packages/provenflow/src/store.ts). Passes provenflow's
 * storeConformance (test/flow-store.test.mjs).
 *
 * <dir>/state.json    { rev, seq, bytes, state }: the state, its rev, the last seq and how many bytes of
 *                     events.jsonl belong to committed events. Replaced whole (write, then rename).
 * <dir>/events.jsonl  one stored event per line, `seq` and `ts` first.
 * <dir>/.lock         held while a commit reads and writes, so several pi processes can commit at once.
 *
 * A commit appends its events, then renames the new state.json into place: until the rename, readers
 * see neither (they read events.jsonl only up to `bytes`). Events written by a commit that died before
 * its rename are cut off by the next commit.
 *
 * The directory: PI_ATRIUM_FLOW, else <PI_ATRIUM_DATA>/flow, else flow/ in the state directory
 * (PI_ATRIUM_STATE, else ~/.pi/atrium-state), like every other piece of pi-atrium data (config.ts dataPath).
 */
import { closeSync, constants, fstatSync, ftruncateSync, mkdirSync, openSync, readFileSync, readSync, renameSync, statSync, unlinkSync, writeFileSync, writeSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { CommitInput, CommitResult, FlowStore } from "../../packages/provenflow/src/store.ts";
import type { FlowEvent, FlowState } from "../../packages/provenflow/src/types.ts";
import { dataPath } from "./config.ts";

/** A lock older than this was left by a process that died while committing: take it over. */
const STALE_LOCK_MS = 10_000;

type Env = Record<string, string | undefined>;

/** Where the flow store lives (see the top of this file). */
export function flowDir(env: Env = process.env): string {
	const stateDir = dataPath(env.PI_ATRIUM_STATE, "atrium-state", join(homedir(), ".pi", "atrium-state"), env);
	return dataPath(env.PI_ATRIUM_FLOW, "flow", join(stateDir, "flow"), env);
}

interface Meta<S> {
	rev: number;
	seq: number;
	bytes: number;
	state: S | undefined;
}

type Stored<E> = E & { seq: number; ts: string };

export class FileStore<S = FlowState, E = FlowEvent> implements FlowStore<S, E> {
	readonly dir: string;
	private readonly stateFile: string;
	private readonly eventsFile: string;

	constructor(dir: string = flowDir()) {
		this.dir = dir;
		this.stateFile = join(dir, "state.json");
		this.eventsFile = join(dir, "events.jsonl");
	}

	async load(): Promise<{ state: S | undefined; rev: number }> {
		const { state, rev } = this.meta();
		return { state, rev };
	}

	async commit(input: CommitInput<S, E>): Promise<CommitResult<E>> {
		mkdirSync(this.dir, { recursive: true, mode: 0o700 });
		return this.withLock((): CommitResult<E> => {
			const meta = this.meta();
			if (input.expectRev !== undefined && input.expectRev !== meta.rev) return { ok: false, conflict: true, rev: meta.rev };
			// seq and ts are the store's to give: whatever the caller put there is replaced
			const stored = input.events.map((e, i) => {
				const { seq: _seq, ts: _ts, ...rest } = JSON.parse(JSON.stringify(e)) as Stored<E>;
				return { seq: meta.seq + 1 + i, ts: input.at, ...rest } as Stored<E>;
			});
			const bytes = stored.length ? this.append(meta.bytes, stored.map((e) => `${JSON.stringify(e)}\n`).join("")) : meta.bytes;
			const next: Meta<S> = { rev: meta.rev + 1, seq: meta.seq + stored.length, bytes, state: JSON.parse(JSON.stringify(input.state)) as S };
			const tmp = `${this.stateFile}.${process.pid}.tmp`;
			writeFileSync(tmp, JSON.stringify(next), { mode: 0o600 });
			renameSync(tmp, this.stateFile);
			return { ok: true, rev: next.rev, events: JSON.parse(JSON.stringify(stored)) as Stored<E>[] };
		});
	}

	async readEvents(afterSeq: number, limit?: number): Promise<Stored<E>[]> {
		const { bytes } = this.meta();
		if (bytes === 0) return [];
		const fd = openSync(this.eventsFile, "r");
		let text: string;
		try {
			const buf = Buffer.alloc(bytes);
			const n = readSync(fd, buf, 0, bytes, 0);
			text = buf.subarray(0, n).toString("utf8");
		} finally {
			closeSync(fd);
		}
		const after = text
			.split("\n")
			.filter(Boolean)
			.map((l) => JSON.parse(l) as Stored<E>)
			.filter((e) => e.seq > afterSeq);
		return limit === undefined ? after : after.slice(0, Math.max(0, limit));
	}

	async lastSeq(): Promise<number> {
		return this.meta().seq;
	}

	/** state.json; nothing committed yet: rev 0. A file that is there but unreadable is an error, never a fresh start. */
	private meta(): Meta<S> {
		let raw: string;
		try {
			raw = readFileSync(this.stateFile, "utf8");
		} catch (e) {
			if ((e as NodeJS.ErrnoException).code === "ENOENT") return { rev: 0, seq: 0, bytes: 0, state: undefined };
			throw e;
		}
		return JSON.parse(raw) as Meta<S>;
	}

	/** Write text at `at` in events.jsonl, dropping anything after it (a commit that died); the new length. */
	private append(at: number, text: string): number {
		const rw = openSync(this.eventsFile, constants.O_RDWR | constants.O_CREAT, 0o600);
		try {
			if (fstatSync(rw).size !== at) ftruncateSync(rw, at);
			const buf = Buffer.from(text, "utf8");
			writeSync(rw, buf, 0, buf.length, at);
			return at + buf.length;
		} finally {
			closeSync(rw);
		}
	}

	/** Run fn while holding <dir>/.lock. fn is synchronous, so commits in one process never interleave either. */
	private withLock<T>(fn: () => T): T {
		const lock = join(this.dir, ".lock");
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
			return fn();
		} finally {
			try {
				unlinkSync(lock);
			} catch {
				// taken over as stale: nothing to release
			}
		}
	}
}

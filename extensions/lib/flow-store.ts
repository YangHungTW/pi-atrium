/**
 * provenflow's FlowStore in files, for pi-atrium: the host keeps the core's state and event stream,
 * the core never touches storage (packages/provenflow/src/store.ts). Passes provenflow's
 * storeConformance (test/flow-store.test.mjs).
 *
 * <dir>/state.json    { rev, seq, bytes, state }: the state, its rev, the last seq and how many bytes of
 *                     events.jsonl belong to committed events. Replaced whole (write, then rename).
 * <dir>/events.jsonl  one stored event per line, `seq` and `ts` first.
 * <dir>/.lock         held while a commit reads and writes, so several pi processes can commit at once.
 *                     It names its owner ({ pid, host }), so a lock whose owner died is taken over at once.
 *                     It is never empty: written whole as .lock.<pid>.tmp, then linked into place.
 * <dir>/.lock.break   held for a moment by the one process taking over a dead owner's lock (made the same way).
 *
 * A commit appends its events, then renames the new state.json into place: until the rename, readers
 * see neither (they read events.jsonl only up to `bytes`). Events written by a commit that died before
 * its rename are cut off by the next commit, and the state.json.<pid>.tmp it left is removed by the next
 * commit or load, like a .lock.<pid>.tmp or .lock.break.<pid>.tmp whose process is gone.
 *
 * Waiting for the lock never blocks the process: between tries it sleeps on a timer, so pi stays
 * responsive while another process commits.
 *
 * The directory: PI_ATRIUM_FLOW, else <PI_ATRIUM_DATA>/flow, else flow/ in the state directory
 * (PI_ATRIUM_STATE, else ~/.pi/atrium-state), like every other piece of pi-atrium data (config.ts dataPath).
 */
import { randomUUID } from "node:crypto";
import {
	closeSync,
	constants,
	fstatSync,
	ftruncateSync,
	linkSync,
	mkdirSync,
	openSync,
	readdirSync,
	readFileSync,
	readSync,
	renameSync,
	statSync,
	unlinkSync,
	writeFileSync,
	writeSync,
} from "node:fs";
import { homedir, hostname } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { CommitInput, CommitResult, FlowStore } from "../../packages/provenflow/src/store.ts";
import type { FlowEvent, FlowState } from "../../packages/provenflow/src/types.ts";
import { dataPath } from "./config.ts";

/**
 * A lock whose owner cannot be checked (another host, an unreadable lock file) or whose pid is alive is
 * taken over only once it is older than this: the pid may have been reused. A commit holds the lock for
 * milliseconds.
 */
const STALE_LOCK_MS = 10_000;
/**
 * An empty lock file: this version never writes one (create links a whole file into place). Only an older
 * version that was killed between creating the file and writing its owner leaves one behind, so it is
 * taken over almost at once.
 */
const EMPTY_LOCK_MS = 100;
/** How much of events.jsonl readEvents reads at a time. */
const CHUNK_BYTES = 64 * 1024;
const STATE_TMP = /^state\.json\.(\d+)\.tmp$/;
const LOCK_TMP = /^\.lock(?:\.break)?\.(\d+)\.tmp$/;

type Env = Record<string, string | undefined>;

/** Where the flow store lives (see the top of this file). */
export function flowDir(env: Env = process.env): string {
	const stateDir = dataPath(env.PI_ATRIUM_STATE, "atrium-state", join(homedir(), ".pi", "atrium-state"), env);
	return dataPath(env.PI_ATRIUM_FLOW, "flow", join(stateDir, "flow"), env);
}

export interface FileStoreOptions {
	/** Bytes readEvents reads at a time (default 64 KiB). */
	chunkBytes?: number;
	/**
	 * For tests: called once a dead owner's lock was read again and is to be removed, just before removing it
	 * (only the holder of .lock.break gets here).
	 */
	beforeBreak?: () => void;
}

interface Meta<S> {
	rev: number;
	seq: number;
	bytes: number;
	state: S | undefined;
}

interface Owner {
	pid: number;
	host: string;
	token: string;
}

type Stored<E> = E & { seq: number; ts: string };

/** Whether the process is gone: kill(pid, 0) checks without sending anything (EPERM: it is there). */
function gone(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return false;
	} catch (e) {
		return (e as NodeJS.ErrnoException).code === "ESRCH";
	}
}

function unlinkQuietly(path: string): void {
	try {
		unlinkSync(path);
	} catch {
		// gone already
	}
}

export class FileStore<S = FlowState, E = FlowEvent> implements FlowStore<S, E> {
	readonly dir: string;
	/** Bytes the last readEvents read from events.jsonl, and the most it held at once (for tests). */
	readonly readStats = { bytes: 0, held: 0 };
	private readonly stateFile: string;
	private readonly eventsFile: string;
	private readonly lockFile: string;
	private readonly chunkBytes: number;
	private readonly beforeBreak?: () => void;
	/** Where the last readEvents stopped: the event `seq` ends at byte `offset`. */
	private cursor = { seq: 0, offset: 0 };

	constructor(dir: string = flowDir(), opts: FileStoreOptions = {}) {
		this.dir = dir;
		this.stateFile = join(dir, "state.json");
		this.eventsFile = join(dir, "events.jsonl");
		this.lockFile = join(dir, ".lock");
		this.chunkBytes = Math.max(1, Math.floor(opts.chunkBytes ?? CHUNK_BYTES));
		this.beforeBreak = opts.beforeBreak;
	}

	async load(): Promise<{ state: S | undefined; rev: number }> {
		this.removeTmp(false);
		const { state, rev } = this.meta();
		return { state, rev };
	}

	async commit(input: CommitInput<S, E>): Promise<CommitResult<E>> {
		mkdirSync(this.dir, { recursive: true, mode: 0o700 });
		return this.withLock((): CommitResult<E> => {
			this.removeTmp(true);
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

	/**
	 * The committed events after `afterSeq`, read a chunk at a time: never the whole file as one string.
	 * It starts where the last call stopped when that is at or before `afterSeq`, else at the beginning.
	 */
	async readEvents(afterSeq: number, limit?: number): Promise<Stored<E>[]> {
		this.readStats.bytes = 0;
		this.readStats.held = 0;
		const { bytes, seq } = this.meta();
		const max = limit === undefined ? Infinity : Math.max(0, limit);
		if (max === 0 || afterSeq >= seq || bytes === 0) return [];
		const from = this.cursor.seq <= afterSeq && this.cursor.offset <= bytes && this.cursor.seq <= seq ? this.cursor : { seq: 0, offset: 0 };
		const out = this.scan(from, bytes, afterSeq, max);
		if (out) return out;
		// the cursor did not point at the next event (the directory was replaced): read from the start
		this.cursor = { seq: 0, offset: 0 };
		return this.scan(this.cursor, bytes, afterSeq, max) ?? [];
	}

	async lastSeq(): Promise<number> {
		return this.meta().seq;
	}

	/** Read events.jsonl from `from` to `end`; undefined when the first line there is not event from.seq + 1. */
	private scan(from: { seq: number; offset: number }, end: number, afterSeq: number, max: number): Stored<E>[] | undefined {
		const out: Stored<E>[] = [];
		const fd = openSync(this.eventsFile, "r");
		try {
			const chunk = Buffer.alloc(Math.min(this.chunkBytes, end - from.offset));
			let pos = from.offset;
			let lineStart = from.offset;
			let rest = Buffer.alloc(0);
			let first = true;
			while (pos < end && out.length < max) {
				const n = readSync(fd, chunk, 0, Math.min(chunk.length, end - pos), pos);
				if (n === 0) break;
				pos += n;
				this.readStats.bytes += n;
				const buf = rest.length ? Buffer.concat([rest, chunk.subarray(0, n)]) : chunk.subarray(0, n);
				this.readStats.held = Math.max(this.readStats.held, buf.length);
				let at = 0;
				for (let nl = buf.indexOf(10, at); nl !== -1 && out.length < max; nl = buf.indexOf(10, at)) {
					const e = JSON.parse(buf.toString("utf8", at, nl)) as Stored<E>;
					if (first && e.seq !== from.seq + 1) return undefined;
					first = false;
					lineStart += nl + 1 - at;
					at = nl + 1;
					this.cursor = { seq: e.seq, offset: lineStart };
					if (e.seq > afterSeq) out.push(e);
				}
				rest = Buffer.from(buf.subarray(at));
			}
		} finally {
			closeSync(fd);
		}
		return out;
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

	/**
	 * Remove the state.json.<pid>.tmp files of commits that died. Holding the lock, every one is left over
	 * (only the holder writes one); without it, only those of processes that are gone, or of this one
	 * (a commit of this process never stops half way while this runs). The .lock.<pid>.tmp and
	 * .lock.break.<pid>.tmp files are written outside the lock, so only those two kinds count for them.
	 */
	private removeTmp(locked: boolean): void {
		let names: string[];
		try {
			names = readdirSync(this.dir);
		} catch {
			return;
		}
		for (const name of names) {
			const state = STATE_TMP.exec(name);
			const m = state ?? LOCK_TMP.exec(name);
			if (!m) continue;
			const pid = Number(m[1]);
			if ((state && locked) || pid === process.pid || gone(pid)) unlinkQuietly(join(this.dir, name));
		}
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

	/**
	 * Run fn while holding <dir>/.lock. fn is synchronous, so the lock is never held across an await:
	 * commits in one process never interleave either, and a lock naming this process is left over.
	 */
	private async withLock<T>(fn: () => T): Promise<T> {
		const me: Owner = { pid: process.pid, host: hostname(), token: randomUUID() };
		for (let wait = 1; ; wait = Math.min(wait * 2, 20)) {
			if (this.create(this.lockFile, me)) break;
			if (this.breakDead()) continue;
			await sleep(wait);
		}
		try {
			return fn();
		} finally {
			// only our own: a lock taken over as stale (STALE_LOCK_MS) belongs to someone else now
			if (this.owner(this.lockFile)?.token === me.token) unlinkQuietly(this.lockFile);
		}
	}

	/**
	 * Create a lock file naming its owner; false when it is there already. The owner is written to a file of
	 * this process first and linked into place, so the lock appears whole: a process killed half way leaves
	 * no lock, or only its tmp file (removeTmp), never an empty lock that others must wait out.
	 */
	private create(path: string, owner: Owner): boolean {
		const tmp = `${path}.${process.pid}.tmp`;
		writeFileSync(tmp, JSON.stringify(owner), { mode: 0o600 });
		try {
			linkSync(tmp, path);
			return true;
		} catch (e) {
			if ((e as NodeJS.ErrnoException).code === "EEXIST") return false;
			throw e;
		} finally {
			unlinkQuietly(tmp);
		}
	}

	/** The owner a lock file names; null when it cannot be read as one, undefined when there is no lock. */
	private owner(path: string): Owner | null | undefined {
		let raw: string;
		try {
			raw = readFileSync(path, "utf8");
		} catch {
			return undefined;
		}
		try {
			const o = JSON.parse(raw) as Owner;
			return typeof o?.pid === "number" && typeof o.host === "string" && typeof o.token === "string" ? o : null;
		} catch {
			return null;
		}
	}

	/** Whether a lock's owner is gone (see STALE_LOCK_MS); a lock that is not there is not dead. */
	private dead(path: string, owner: Owner | null | undefined): boolean {
		if (owner === undefined) return false;
		if (owner && owner.host === hostname() && (owner.pid === process.pid || gone(owner.pid))) return true;
		try {
			const st = statSync(path);
			return Date.now() - st.mtimeMs > (owner === null && st.size === 0 ? EMPTY_LOCK_MS : STALE_LOCK_MS);
		} catch {
			return false;
		}
	}

	/**
	 * Remove the lock if its owner is gone; true when the lock may now be free (try again at once).
	 * Only the holder of .lock.break removes it, after reading it again: a dead owner never removes its
	 * lock, and other takers wait, so it removes exactly the dead owner's lock, never a new holder's.
	 */
	private breakDead(): boolean {
		const owner = this.owner(this.lockFile);
		if (owner === undefined) return true;
		if (!this.dead(this.lockFile, owner)) return false;
		const breaker = `${this.lockFile}.break`;
		const me: Owner = { pid: process.pid, host: hostname(), token: randomUUID() };
		if (!this.create(breaker, me)) {
			// another process is taking it over; one that died doing so leaves .lock.break behind
			if (this.dead(breaker, this.owner(breaker))) unlinkQuietly(breaker);
			return false;
		}
		try {
			const now = this.owner(this.lockFile);
			if (now === undefined) return true;
			if (JSON.stringify(now) !== JSON.stringify(owner) || !this.dead(this.lockFile, now)) return false;
			this.beforeBreak?.();
			unlinkQuietly(this.lockFile);
			return true;
		} finally {
			if (this.owner(breaker)?.token === me.token) unlinkQuietly(breaker);
		}
	}
}

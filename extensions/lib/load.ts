/**
 * Waiting for the machine before an agent is started.
 *
 * Several workers running tests and builds at once slow each other down until gates time out. When the person
 * set load.maxPerCpu, worker_start, reviewer_start and verifier_start first look at the 1-minute load average
 * per CPU: above the limit they wait (looking again every POLL_MS) until it is below, at most
 * load.maxWaitMinutes, and then start the agent anyway. Nothing is ever refused, so nothing has to be tried
 * again later: the owner's tool call just takes longer, and its answer says how long it waited.
 * Off by default (maxPerCpu null). Windows has no load average: never waits there.
 *
 * No pi imports: plain node.
 */
import { availableParallelism, loadavg } from "node:os";

export const POLL_MS = 15_000;

/** The 1-minute load average per CPU; undefined where the system has none (Windows gives 0). */
export function loadPerCpu(): number | undefined {
	const one = loadavg()[0];
	const cpus = availableParallelism();
	return process.platform === "win32" || !(one > 0) || !(cpus > 0) ? undefined : one / cpus;
}

export interface LoadWait {
	/** How long it waited; 0: it did not. */
	waitedMs: number;
	/** The load per CPU when it stopped waiting (or looked the one time). */
	load?: number;
	/** The wait ended at its limit with the machine still busy. */
	stillBusy: boolean;
}

export interface LoadDeps {
	load?: () => number | undefined;
	sleep?: (ms: number) => Promise<void>;
	now?: () => number;
	signal?: AbortSignal;
}

/** Wait while the machine is busier than opts.maxPerCpu, at most opts.maxWaitMinutes. Never throws; an abort ends the wait. */
export async function waitForLoad(opts: { maxPerCpu: number | null; maxWaitMinutes: number }, deps: LoadDeps = {}): Promise<LoadWait> {
	const read = deps.load ?? loadPerCpu;
	const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
	const now = deps.now ?? Date.now;
	if (opts.maxPerCpu === null) return { waitedMs: 0, stillBusy: false };
	const start = now();
	const limit = opts.maxWaitMinutes * 60_000;
	for (;;) {
		const load = read();
		const waitedMs = now() - start;
		if (load === undefined || load <= opts.maxPerCpu) return { waitedMs, ...(load === undefined ? {} : { load }), stillBusy: false };
		if (waitedMs >= limit || deps.signal?.aborted) return { waitedMs, load, stillBusy: true };
		await sleep(Math.min(POLL_MS, limit - waitedMs));
	}
}

/** What the tool's answer adds after a wait; "" when it did not wait. */
export function loadNote(w: LoadWait): string {
	if (!w.waitedMs) return "";
	const secs = Math.round(w.waitedMs / 1000);
	const took = secs >= 60 ? `${Math.round(secs / 60)} 分鐘` : `${secs} 秒`;
	return w.stillBusy
		? `（機器負載高，等了 ${took}還是沒降下來（每顆 CPU ${w.load?.toFixed(1)}），已經照常啟動；它可能跑得比較慢。）`
		: `（機器負載高，等了 ${took}才啟動。）`;
}

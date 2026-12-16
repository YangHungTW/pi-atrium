/**
 * Which model a requirement's worker runs on (worker_start's tier, extensions/dispatch.ts):
 *   standard  pi-worker         PI_WORKER_MODEL
 *   fast      pi-worker --fast  PI_FAST_MODEL (PI_WORKER_MODEL when unset)
 * The owner picks; left out, the tier the worker last ran on stays (standard the first time). A fast worker whose
 * acceptance failed FAST_MAX_FAILS rounds in a row goes back to standard: the cheap model has had its chance.
 * The board keeps the tier the worker was started on (r.workerTier), so a change of tier is seen and the running
 * worker replaced. No pi imports.
 */
import type { Requirement } from "./board-store.ts";

export type WorkerTier = "fast" | "standard";
/** Failed acceptance rounds in a row after which a fast worker is replaced by a standard one. */
export const FAST_MAX_FAILS = 2;

export interface TierChoice {
	tier: WorkerTier;
	/** Asked for fast, given standard because acceptance kept failing. */
	escalated: boolean;
	/** A worker was started on another tier before: the running one (if any) is replaced. */
	changed: boolean;
}

export function chooseTier(asked: WorkerTier | undefined, r: Pick<Requirement, "workerTier" | "acceptanceFails">): TierChoice {
	const want = asked ?? r.workerTier ?? "standard";
	const escalated = want === "fast" && (r.acceptanceFails ?? 0) >= FAST_MAX_FAILS;
	const tier = escalated ? "standard" : want;
	return { tier, escalated, changed: r.workerTier !== undefined && r.workerTier !== tier };
}

/** The launcher's arguments before the task: `pi-worker --fast` or `pi-worker`. */
export const workerLauncher = (tier: WorkerTier): string[] => (tier === "fast" ? ["pi-worker", "--fast"] : ["pi-worker"]);

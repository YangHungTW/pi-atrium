/**
 * What a board write means (moved from pi-atrium's lib/board-store.ts): the events one write makes,
 * which PRs wait on the person, experiments past their kill date. The host reads and writes the
 * board files and appends the events; the time comes from the host.
 */
import type { NewEvent } from "./events.ts";
import { isOpen, type Requirement } from "./requirement.ts";

/** A PR waiting on the person: opened, and neither verified nor (for the last env) merged/done. */
export function awaitingPerson(r: Requirement): string[] {
	if (!isOpen(r)) return [];
	return Object.keys(r.prs).filter((env) => !r.verified[env]);
}

export interface AwaitingPr {
	project: string;
	id: string;
	/** Why it waits on the person, as atrium's attention kind (Need.kind): a PR to verify. pi-atrium's own attention kinds differ; only verify is shared. */
	kind: "verify";
	/** The requirement's kind, as in the engine's requirement.kind. */
	reqKind: "requirement" | "task";
	title: string;
	env: string;
	url: string;
}

/** Every PR waiting on the person, one entry per PR (a requirement may have more than one). */
export function awaitingPrs(reqs: Requirement[]): AwaitingPr[] {
	return reqs.flatMap((r) =>
		awaitingPerson(r).map((env) => ({
			project: r.project,
			id: r.id,
			kind: "verify" as const,
			reqKind: r.type === "task" ? ("task" as const) : ("requirement" as const),
			title: r.title,
			env,
			url: r.prs[env]!.url,
		})),
	);
}

/**
 * The events one write makes, in this order: req.created, req.status, req.stage, pr.opened (each),
 * pr.verified (each), awaiting.changed (when `awaiting`, the new board-wide count and the limit, is given).
 */
export function reqEvents(before: Requirement | undefined, after: Requirement, awaiting?: { count: number; limit: number | null }): NewEvent[] {
	const out: NewEvent[] = [];
	const ev = (type: string, fields: Record<string, unknown> = {}) => out.push({ type, project: after.project, id: after.id, ...fields });
	if (!before) ev("req.created", { title: after.title, kind: after.type === "task" ? "task" : "requirement" });
	if (before && before.status !== after.status) ev("req.status", { from: before.status, to: after.status, note: after.history.at(-1)?.note ?? "" });
	if ((before?.stage?.id ?? null) !== (after.stage?.id ?? null)) {
		ev("req.stage", { stage: after.stage ? { id: after.stage.id, name: after.stage.name, type: after.stage.type, who: after.stage.who } : null });
	}
	for (const env of Object.keys(after.prs)) if (!before?.prs[env]) ev("pr.opened", { env, url: after.prs[env]!.url });
	for (const env of Object.keys(after.verified)) if (!before?.verified[env]) ev("pr.verified", { env });
	if (awaiting !== undefined) {
		out.push({ type: "awaiting.changed", count: awaiting.count, limit: awaiting.limit });
	}
	return out;
}

/** Whether a write changes how many PRs of this requirement wait on the person (then awaiting.changed is due). */
export function awaitingChanged(before: Requirement | undefined, after: Requirement): boolean {
	return (before ? awaitingPerson(before).length : 0) !== awaitingPerson(after).length;
}

/**
 * Whole days from `now` to the end of `date` (YYYY-MM-DD), negative once it has passed.
 * The end of the day is in the host's local time zone, as pi-atrium has always counted it.
 */
export function daysUntil(date: string, now: Date): number {
	const end = Date.parse(`${date}T23:59:59`);
	return Math.ceil((end - now.getTime()) / 86_400_000);
}

/** Days an open experiment is past its kill date; undefined when it is not. */
export function overdueExperiment(r: Requirement, now: Date): number | undefined {
	if (!isOpen(r) || r.spec?.kind !== "experiment" || !r.spec.killBy) return undefined;
	const d = daysUntil(r.spec.killBy, now);
	return d < 0 ? -d : undefined;
}

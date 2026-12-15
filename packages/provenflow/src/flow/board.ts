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
	// a merged PR is past the person: nothing left there to verify
	return Object.keys(r.prs).filter((env) => !r.verified[env] && !r.prs[env]?.merged);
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
 * req.status to "blocked" carries the reason when the requirement has one (reason, and terminal or waitsOn);
 * it is also made when a requirement stays blocked and these change.
 */
export function reqEvents(before: Requirement | undefined, after: Requirement, awaiting?: { count: number; limit: number | null }): NewEvent[] {
	const out: NewEvent[] = [];
	const ev = (type: string, fields: Record<string, unknown> = {}) => out.push({ type, project: after.project, id: after.id, ...fields });
	if (!before) ev("req.created", { title: after.title, kind: after.type === "task" ? "task" : "requirement" });
	const why = (r: Requirement): Record<string, string> => {
		const b = r.status === "blocked" ? r.blocked : undefined;
		return b ? { reason: b.reason, ...(b.terminal ? { terminal: b.terminal } : {}), ...(b.waitsOn ? { waitsOn: b.waitsOn } : {}) } : {};
	};
	if (before && (before.status !== after.status || JSON.stringify(why(before)) !== JSON.stringify(why(after)))) {
		ev("req.status", { from: before.status, to: after.status, note: after.history.at(-1)?.note ?? "", ...why(after) });
	}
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
 * How the host counts the days left until the end of a date (YYYY-MM-DD), negative once it has passed.
 * The host owns the clock and the time zone, so it decides where a day ends (pi-atrium: its local time);
 * the core only reads the count.
 */
export type DaysLeft = (date: string) => number;

/** Days an open experiment is past its kill date; undefined when it is not. */
export function overdueExperiment(r: Requirement, daysLeft: DaysLeft): number | undefined {
	if (!isOpen(r) || r.spec?.kind !== "experiment" || !r.spec.killBy) return undefined;
	const d = daysLeft(r.spec.killBy);
	return d < 0 ? -d : undefined;
}

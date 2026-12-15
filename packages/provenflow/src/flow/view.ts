/**
 * What the engine interface shows of a board (moved from pi-atrium's lib/engine.ts; docs/engine-protocol.md,
 * protocol 1): a requirement as the protocol shows it (with its stages, index and total) and what
 * waits for the person. Reading the board, the project's settings and the clock stay in the host.
 */
import { awaitingPerson, type DaysLeft, overdueExperiment } from "./board.ts";
import type { Say } from "./messages.ts";
import { type BlockedOn, blockedOn, finderIn, isOpen, type PrInfo, type Requirement, type Spec, type Status } from "./requirement.ts";

export interface EngineStage {
	id: string;
	/** The stage type: one of engine info's stageKinds. */
	kind: string;
	name: string;
	index: number;
}

export interface EngineRequirement {
	project: string;
	id: string;
	kind: "requirement" | "task";
	title: string;
	status: Status;
	statusLabel: string;
	open: boolean;
	branch: string;
	worktree: string | null;
	projectPath: string;
	owner: string | null;
	created: string;
	updated: string;
	stage: { id: string; name: string; type: string; who: "person" | "owner" } | null;
	/** The whole flow, in order (empty for tasks, which have none). */
	stages: EngineStage[];
	/**
	 * Index of the current stage in `stages`; `total` once every stage is done. null without a flow
	 * (tasks), or when the current stage is not in the flow (total is then above 0).
	 */
	index: number | null;
	total: number;
	stagesDone: Record<string, { at: string; by: string; note?: string }>;
	spec: Spec | null;
	prs: Record<string, PrInfo>;
	verified: Record<string, string>;
	awaiting: string[];
	evidence: { at: string; commit: string; gate: boolean; reqChecks?: { passed: number; total: number } } | null;
	killed: { at: string; reason: string } | null;
	rework: number;
	/** Only while status is "blocked": why, and whether the person has anything to do. */
	blocked?: BlockedOn;
}

export type AttentionKind = "verify" | "overdue_experiment" | "accept" | "approve" | "plan_review" | "blocked";

export interface AttentionItem {
	project: string;
	id: string;
	title: string;
	detail: string;
}

export interface Attention {
	kind: AttentionKind;
	items: AttentionItem[];
}

/** A requirement that only waits for another one: nothing for the person to do. */
export interface OnHoldItem extends AttentionItem {
	waitsOn: string;
	waitsOnStatus: Status;
}

const lastNote = (r: Requirement) => r.history.at(-1)?.note ?? "";

/**
 * Blocked requirements that wait on another requirement and not on the person (blockedOn), with that
 * requirement's status now. `reqs`: the whole board (closed ones too), so the other one is found.
 */
export function onHold(reqs: Requirement[], say: Say): OnHoldItem[] {
	return reqs.flatMap((r) => {
		const b = blockedOn(r, finderIn(reqs, r.project));
		if (!b || b.needsPerson) return [];
		const detail = say({ code: "attention.blocked", note: lastNote(r), ...b });
		return [{ project: r.project, id: r.id, title: r.title, detail, waitsOn: b.waitsOn!, waitsOnStatus: b.waitsOnStatus! }];
	});
}

/** A flow as a requirement records it (Requirement.flow), or as the host derives it from the project. */
export type FlowSnapshot = { id: string; kind: string; name: string }[];

/**
 * What waits for the person, most urgent first: verification is the bottleneck. Only kinds with items.
 * `daysLeft` (the host's calendar) decides which experiments are past their kill date; `say` words the details.
 * blocked lists only what needs the person: a requirement that waits on another one is in onHold instead.
 */
export function attention(reqs: Requirement[], daysLeft: DaysLeft, say: Say): Attention[] {
	const open = reqs.filter(isOpen);
	const item = (r: Requirement, detail: string): AttentionItem => ({ project: r.project, id: r.id, title: r.title, detail });
	const all: Attention[] = [
		{
			kind: "verify",
			items: open.flatMap((r) => {
				const envs = awaitingPerson(r);
				return envs.length ? [item(r, say({ code: "attention.verify", prs: envs.map((env) => ({ env, url: r.prs[env]!.url })) }))] : [];
			}),
		},
		{
			kind: "overdue_experiment",
			items: open
				.filter((r) => overdueExperiment(r, daysLeft) !== undefined)
				.map((r) => item(r, say({ code: "attention.overdue", days: overdueExperiment(r, daysLeft)!, metric: r.spec!.metric! }))),
		},
		{ kind: "accept", items: open.filter((r) => r.status === "delivered").map((r) => item(r, `${r.worktree}/RESULT.md`)) },
		{ kind: "approve", items: open.filter((r) => r.stage?.type === "approve").map((r) => item(r, r.stage!.name)) },
		{
			kind: "plan_review",
			items: open.filter((r) => r.status === "plan_review" && r.stage?.type !== "approve").map((r) => item(r, r.spec?.goal ?? "")),
		},
		{
			kind: "blocked",
			items: open.flatMap((r) => {
				const b = blockedOn(r, finderIn(reqs, r.project));
				if (!b?.needsPerson) return [];
				// a plain decision (or no reason, as before reasons): the note as it is
				return [item(r, b.reason === "decision" ? lastNote(r) : say({ code: "attention.blocked", note: lastNote(r), ...b }))];
			}),
		},
	];
	return all.filter((a) => a.items.length);
}

/**
 * The requirement's flow: its own snapshot, else `projectFlow()` (the project's settings, read by
 * the host only when needed: older requirements); none for tasks.
 */
export function engineStages(r: Requirement, projectFlow: () => FlowSnapshot | undefined): EngineStage[] {
	if (r.type === "task") return [];
	const flow = r.flow ?? projectFlow() ?? [];
	return flow.map((s, index) => ({ id: s.id, kind: s.kind, name: s.name, index }));
}

/**
 * Where the requirement is in its flow. null in two cases: there is no flow (tasks), or its current
 * stage is not in the flow (an older requirement without a snapshot, whose project's flow changed since).
 */
export function stageIndex(r: Requirement, stages: EngineStage[]): number | null {
	if (!stages.length) return null;
	if (r.stage) {
		const i = stages.findIndex((s) => s.id === r.stage!.id);
		return i < 0 ? null : i;
	}
	// not pointed yet, or finished: the first stage not done
	const i = stages.findIndex((s) => !r.stages?.[s.id]);
	return i < 0 ? stages.length : i;
}

/**
 * The board file as the protocol shows it: every field present (but `blocked`, there only while it is
 * blocked), internal ones left out. `say` words statusLabel. `find` looks up the requirement a blocked one waits on (same project); without it none is found.
 */
export function toEngineRequirement(
	r: Requirement,
	projectFlow: () => FlowSnapshot | undefined,
	say: Say,
	find: (id: string) => Requirement | undefined = () => undefined,
): EngineRequirement {
	const stages = engineStages(r, projectFlow);
	const blocked = blockedOn(r, find);
	return {
		project: r.project,
		id: r.id,
		kind: r.type === "task" ? "task" : "requirement",
		title: r.title,
		status: r.status,
		statusLabel: blocked && r.blocked ? say({ code: "status.blocked", ...blocked }) : say({ code: "status", status: r.status }),
		open: isOpen(r),
		branch: r.branch,
		worktree: r.worktree ?? null,
		projectPath: r.projectPath,
		owner: r.owner ?? null,
		created: r.created,
		updated: r.updated,
		stage: r.stage ? { id: r.stage.id, name: r.stage.name, type: r.stage.type, who: r.stage.who } : null,
		stages,
		index: stageIndex(r, stages),
		total: stages.length,
		stagesDone: r.stages ?? {},
		spec: r.spec ?? null,
		prs: r.prs,
		verified: r.verified,
		awaiting: awaitingPerson(r),
		evidence: r.evidence
			? { at: r.evidence.at, commit: r.evidence.commit, gate: r.evidence.gate, ...(r.evidence.reqChecks ? { reqChecks: r.evidence.reqChecks } : {}) }
			: null,
		killed: r.killed ?? null,
		rework: r.rework ?? 0,
		...(blocked ? { blocked } : {}),
	};
}

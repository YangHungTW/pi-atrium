/**
 * A requirement as pi-atrium keeps it on its board (one JSON file each), and the statuses it goes
 * through. The host reads and writes the files; everything here works on the values.
 */

export const STATUSES = [
	"queued",
	"planning",
	"plan_review",
	"implementing",
	"verifying",
	"in_pr",
	"delivered",
	"blocked",
	"done",
	"killed",
	"cancelled",
] as const;
export type Status = (typeof STATUSES)[number];
export const CLOSED: readonly Status[] = ["done", "killed", "cancelled"];

export interface PrInfo {
	url: string;
	base: string;
	opened: string;
	lines: number;
	files: number;
	commit?: string;
}

/** The contract: what done means and how to check it. Written before any code. */
export interface Spec {
	kind: "feature" | "experiment";
	goal: string;
	guardrails: string[];
	done: string[];
	checks: string[];
	/** If this had to ship tomorrow: what really stands in the way (security review, client IT...). */
	constraints: string[];
	/** experiments only */
	metric?: string;
	killBy?: string; // YYYY-MM-DD
	scope?: string; // blast radius: who sees it
}

export interface Evidence {
	at: string;
	commit: string;
	dir: string;
	gate: boolean;
	reqChecks?: { passed: number; total: number };
	/**
	 * What it is evidence of besides the commit: digests of the gate commands and of the requirement's check
	 * commands that ran (the host's hashes, the same ones a plan approval keeps), and whether the tree was
	 * clean, at `commit`, before and after the run. Absent on evidence recorded before these were kept.
	 */
	gateHash?: string;
	checksHash?: string;
	clean?: boolean;
}

/** A PR environment: its name and the branch its PR goes to. */
export interface Environment {
	name: string;
	base: string;
}

export interface Requirement {
	/** "task": no project, no PRs; done when the person accepts the delivery. */
	type?: "task";
	id: string;
	project: string;
	projectPath: string;
	title: string;
	status: Status;
	branch: string;
	worktree?: string;
	owner?: string;
	created: string;
	updated: string;
	spec?: Spec;
	evidence?: Evidence;
	prs: Record<string, PrInfo>;
	verified: Record<string, string>;
	killed?: { at: string; reason: string };
	/** The flow stage it is at (absent: before flows, or not started). */
	stage?: { id: string; name: string; type: string; who: "person" | "owner" };
	/** The flow it goes through, as of the last time it moved (pointTo); absent: before that. */
	flow?: { id: string; kind: string; name: string }[];
	/** Flow stages done, by stage id. */
	stages?: Record<string, { at: string; by: string; note?: string }>;
	/** times work went back after a PR was opened, or after done (slop signal) */
	rework?: number;
	/** `by` is the host's role name (pi-atrium: dispatcher, owner, worker...). */
	history: { ts: string; status: Status; note: string; by: string }[];
}

export const ID_RE = /^[a-z0-9][a-z0-9-]{2,63}$/;

export const isOpen = (r: Requirement) => !CLOSED.includes(r.status);

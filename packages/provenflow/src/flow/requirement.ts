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

/**
 * Why a requirement is `blocked`: the person must decide something; an agent waits at a permission dialog;
 * it only waits for another requirement (nothing for the person to do).
 */
export const BLOCK_REASONS = ["decision", "permission", "dependency"] as const;
export type BlockReason = (typeof BLOCK_REASONS)[number];

/** Kept on a requirement while it is `blocked`. Older board files have none: read as a decision. */
export interface Blocked {
	/** One of BLOCK_REASONS; a board file may hold one this version does not know (then it waits on the person). */
	reason: string;
	/** permission: the terminal (agent name) waiting at the dialog. */
	terminal?: string;
	/** dependency: the id of the requirement it waits for, in the same project. */
	waitsOn?: string;
	/** dependency: the closed status of `waitsOn` its owner was told of (so it is told once). */
	told?: Status;
}

/** A blocked requirement as it is shown: its reason, and whether the person has anything to do. */
export interface BlockedOn {
	/** "decision" when the board file has none; an unknown one is kept as written. */
	reason: string;
	/** false only for a dependency on a requirement that is on the board and neither killed nor cancelled. */
	needsPerson: boolean;
	terminal?: string;
	waitsOn?: string;
	/** The status of `waitsOn` now; absent when it is not on the board. */
	waitsOnStatus?: Status;
}

export interface PrInfo {
	url: string;
	base: string;
	opened: string;
	lines: number;
	files: number;
	commit?: string;
	/** When it was seen merged (ISO): it no longer waits on the person. */
	merged?: string;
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
	/** Why it is blocked; only while status is "blocked". */
	blocked?: Blocked;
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

/**
 * What a blocked requirement waits on (undefined when it is not blocked). `find` looks a requirement of the
 * same project up by id. Everything waits on the person except a dependency that can still come, or has
 * come (done: its owner continues): a missing reason, an unknown one, a dependency that was killed,
 * cancelled or is not on the board all need the person.
 */
export function blockedOn(r: Requirement, find: (id: string) => Requirement | undefined): BlockedOn | undefined {
	if (r.status !== "blocked") return undefined;
	const b = r.blocked;
	if (!b || typeof b.reason !== "string" || !b.reason) return { reason: "decision", needsPerson: true };
	const out: BlockedOn = { reason: b.reason, needsPerson: true };
	if (b.reason === "permission" && b.terminal) out.terminal = b.terminal;
	if (b.reason === "dependency" && b.waitsOn) {
		out.waitsOn = b.waitsOn;
		const dep = b.waitsOn === r.id ? undefined : find(b.waitsOn);
		if (dep) {
			out.waitsOnStatus = dep.status;
			out.needsPerson = dep.status === "killed" || dep.status === "cancelled";
		}
	}
	return out;
}

/** `find` for blockedOn over a list of requirements (any projects). */
export const finderIn = (reqs: Requirement[], project: string) => (id: string) => reqs.find((x) => x.project === project && x.id === id);

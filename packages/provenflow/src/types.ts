/**
 * provenflow: the shared flow core of atrium and pi-atrium. Types only.
 *
 * step(state, command, env) -> { state, events, effects, reply }. The core decides; the host does
 * (runs commands, asks the person, opens PRs, dispatches agents) and reports back with commands.
 * Events are facts in the shared event stream (docs/engine-protocol.md, protocol 1); the store adds
 * `seq` and `ts`. Names and fields of the protocol-1 events do not change; new ones are additions.
 *
 * Words: a stage of kind `verify` is the person verifying an environment; an item's own command is
 * its `proof`; a `check` is acceptance by someone who did not write the work; the `gate` is the
 * command for the whole result, run on a clean checkout.
 */

// ---- who sends a command ---------------------------------------------------------------------

/**
 * Who sends a command. The core does not check identity: it trusts `by` as given. Only the host may
 * write `person`, and only after it has made sure at its own door that the person is there (atrium R1:
 * a request from this machine proves nothing by itself; checking Host and Origin is not enough).
 *
 * - person: the human the office works for. Only a person answers an ask (ask.answer).
 * - agent: an LLM at work. `role` is the host's word for its job (AGENT_ROLES lists the known ones);
 *   `office` says which office it works in, where a host has several (atrium).
 * - host: the program itself, or one part of it: `name` says which (HOST_NAMES lists the known ones).
 *   A routine is started by the host (name "routine") and carried out by an agent: the routine's
 *   own commands come from that agent.
 */
export type Actor =
	| { kind: "person"; name?: string }
	| { kind: "agent"; role: string; name: string; office?: string }
	| { kind: "host"; name: string };

/** Agent roles in use. atrium: desk, manager, worker, checker, post. pi-atrium: the rest. Others are allowed. */
export const AGENT_ROLES = ["desk", "manager", "worker", "checker", "post", "dispatcher", "owner", "reviewer", "verifier", "assistant", "admin", "solo"] as const;

/**
 * Host names in use. atrium's hub and its parts (verify and gate runs, PR following, a restart's
 * restore, auto-approval), routines, and pi-atrium. Others are allowed.
 */
export const HOST_NAMES = ["hub", "hub:verify", "hub:gate", "hub:pr", "hub:restore", "hub:auto-approve", "routine", "pi-atrium"] as const;

// ---- commands --------------------------------------------------------------------------------

export interface Command<T extends string = string, P = unknown> {
	type: T;
	/** ISO time, given by the host. */
	at: string;
	by: Actor;
	/** Idempotency key: the same cmdId again is a noop. */
	cmdId: string;
	payload: P;
}

/**
 * What an ask is about (README, "Confirm kinds", says which confirm of each host uses which).
 * atrium: approve_plan, approve_gate_cmds, accept, merge. pi-atrium: open_pr, verify_env, kill, run_hook,
 * approve_stage, approve_flow, approve_gate_cmds, permission. Either host: choice, free_text.
 */
export const CONFIRM_KINDS = [
	"approve_plan",
	"approve_gate_cmds",
	"accept",
	"merge",
	"kill",
	"open_pr",
	"verify_env",
	"approve_stage",
	"approve_flow",
	"run_hook",
	"permission",
	"choice",
	"free_text",
] as const;
export type ConfirmKind = (typeof CONFIRM_KINDS)[number];

export interface Choice {
	id: string;
	label: string;
	risk?: string;
	default?: boolean;
}

/** What an ask is about, when it is about a requirement or a plan. */
export interface Subject {
	project?: string;
	req?: string;
	plan?: string;
	item?: string;
}

export interface AskOpenPayload {
	kind: ConfirmKind;
	title: string;
	/** Absent: the ask has no detail, and neither have the Ask nor its confirm.asked event. */
	detail?: string;
	/** Empty for free_text; otherwise at least one, unique ids, at most one default. */
	choices: Choice[];
	allowNote?: boolean;
	subject?: Subject;
	/**
	 * Policies under which the host may answer this ask itself (ask.autoAnswer), e.g.
	 * "single-project-with-gate". Absent or empty: only the person answers it.
	 */
	autoPolicies?: string[];
	/** Passed on to the host with the effect. The core never expires an ask by itself. */
	deadlineMs?: number;
}

export interface AskAnswerPayload {
	id: string;
	/** A choice id; absent for free_text. */
	choice?: string;
	/** The person's note (allowNote) or the answer of a free_text ask. */
	note?: string;
}

/** The host answers an ask itself, under a policy the ask declared when it was opened. */
export interface AskAutoAnswerPayload {
	id: string;
	choice: string;
	policy: string;
}

export const WITHDRAW_REASONS = ["superseded", "expired", "cancelled"] as const;
export type WithdrawReason = (typeof WITHDRAW_REASONS)[number];

export interface AskWithdrawPayload {
	id: string;
	reason: WithdrawReason;
}

export const OUTCOMES = ["ok", "failed", "cancelled", "guard_denied"] as const;
/** guard_denied: the host's own guard (permission gate, the person) refused to run the effect. */
export type Outcome = (typeof OUTCOMES)[number];

export interface EffectReportPayload {
	effectId: string;
	outcome: Outcome;
	data?: Record<string, unknown>;
	reason?: string;
}

export interface AttentionDismissPayload {
	key: string;
}

export type AskOpen = Command<"ask.open", AskOpenPayload>;
export type AskAnswer = Command<"ask.answer", AskAnswerPayload>;
export type AskAutoAnswer = Command<"ask.autoAnswer", AskAutoAnswerPayload>;
export type AskWithdraw = Command<"ask.withdraw", AskWithdrawPayload>;
export type EffectReport = Command<"effect.report", EffectReportPayload>;
export type AttentionDismiss = Command<"attention.dismiss", AttentionDismissPayload>;
export type KnownCommand = AskOpen | AskAnswer | AskAutoAnswer | AskWithdraw | EffectReport | AttentionDismiss;

// ---- effects ---------------------------------------------------------------------------------

interface EffectBase<K extends string> {
	effectId: string;
	kind: K;
	/** How long the host may take before it reports; the core does not time anything itself. */
	deadlineMs?: number;
}

export interface AskPersonEffect extends EffectBase<"ask.person"> {
	askId: string;
}
export interface ProofRunEffect extends EffectBase<"proof.run"> {
	subject: Subject;
	command: string;
}
export interface GateRunEffect extends EffectBase<"gate.run"> {
	plan: string;
	commands: string[];
}
export interface PrOpenEffect extends EffectBase<"pr.open"> {
	subject: Subject;
	env: string;
	base: string;
	branch: string;
}
export interface PrMergeEffect extends EffectBase<"pr.merge"> {
	url: string;
}
export interface PrCloseEffect extends EffectBase<"pr.close"> {
	url: string;
	reason: string;
}
export interface DispatchEffect extends EffectBase<"agent.dispatch"> {
	item: string;
	role: string;
	project: string | null;
	brief: string;
	readOnly: boolean;
}
export interface IntegrateEffect extends EffectBase<"git.integrate"> {
	plan: string;
	item: string;
}
export interface LandEffect extends EffectBase<"git.land"> {
	plan: string;
}
export interface NotifyEffect extends EffectBase<"notify"> {
	to: "person" | "dispatcher" | "owner" | "manager";
	code: string;
	data?: Record<string, unknown>;
}

export type Effect =
	| AskPersonEffect
	| ProofRunEffect
	| GateRunEffect
	| PrOpenEffect
	| PrMergeEffect
	| PrCloseEffect
	| DispatchEffect
	| IntegrateEffect
	| LandEffect
	| NotifyEffect;
export type EffectKind = Effect["kind"];

// ---- events ----------------------------------------------------------------------------------

export interface StageRef {
	id: string;
	name: string;
	type: string;
	who: "person" | "owner";
}

export interface AttentionItem {
	/** Stable key, e.g. `confirm:<ask id>`, `guard:<effect id>`. */
	key: string;
	kind: "confirm" | "guard_denied";
	title: string;
	subject?: Subject;
	/** confirm */
	ask?: string;
	/** guard_denied */
	effectId?: string;
	effect?: string;
	reason?: string;
	since: string;
}

export const SEVERITIES = ["info", "warning", "error"] as const;
export type Severity = (typeof SEVERITIES)[number];

/**
 * pi-atrium's protocol-1 events (docs/engine-protocol.md: req.*, pr.opened, pr.verified, awaiting.changed),
 * then those agreed with atrium but not yet in pi-atrium (attention ... usage), then the additions.
 */
export type FlowEvent =
	| { type: "req.created"; project: string; id: string; title: string; kind: "requirement" | "task" }
	| { type: "req.status"; project: string; id: string; from: string; to: string; note: string }
	| { type: "req.stage"; project: string; id: string; stage: StageRef | null }
	| { type: "pr.opened"; project: string; id: string; env: string; url: string }
	| { type: "pr.verified"; project: string; id: string; env: string }
	| { type: "awaiting.changed"; count: number; limit: number | null }
	| { type: "attention"; rev: number; items: AttentionItem[] }
	| { type: "confirm.asked"; id: string; effectId: string; kind: ConfirmKind; title: string; detail?: string; choices: Choice[]; allowNote: boolean; subject?: Subject; autoPolicies?: string[] }
	| { type: "confirm.withdrawn"; id: string; reason: WithdrawReason }
	/** by: the person (ask.answer), or the host with the policy it answered under (ask.autoAnswer). */
	| { type: "confirm.answered"; id: string; choice: string | null; by: Actor; note?: string; policy?: string }
	| { type: "pr.prepared"; effectId: string; project: string; id: string; env: string; base: string; branch: string }
	| { type: "merge.requested"; effectId: string; url: string; subject?: Subject }
	| { type: "close.requested"; effectId: string; url: string; reason: string; subject?: Subject }
	| { type: "usage"; model: string; tokens: number; cost: number; subject?: Subject }
	| { type: "dispatch.requested"; effectId: string; item: string; role: string; project: string | null; brief: string; readOnly: boolean }
	| { type: "land.requested"; effectId: string; plan: string }
	/** The host reported its git.land ok: the plan's work is in the person's checkout. Its status stays done. */
	| { type: "plan.landed"; plan: string; effectId: string }
	| { type: "plan.status"; plan: string; from: PlanStatus | null; to: PlanStatus }
	| { type: "item.status"; plan: string; item: string; from: ItemStatus | null; to: ItemStatus }
	| { type: "finding"; severity: Severity; what: string; subject?: Subject; effectId?: string; note?: string };
export type EventType = FlowEvent["type"];

/** An event as the store keeps it: seq (its place in the stream, from 1) and ts added. */
export type StoredEvent = FlowEvent & { seq: number; ts: string };

// ---- state -----------------------------------------------------------------------------------

/** Landed is not a status: a done plan stays done, landed or not (atrium: Plan.landed). */
export const PLAN_STATUSES = ["proposed", "running", "gating", "done", "blocked", "rejected", "cancelled"] as const;
export type PlanStatus = (typeof PLAN_STATUSES)[number];
export const ITEM_STATUSES = ["planned", "queued", "running", "done", "failed", "blocked", "cancelled"] as const;
export type ItemStatus = (typeof ITEM_STATUSES)[number];

export interface Ask {
	id: string;
	effectId: string;
	kind: ConfirmKind;
	title: string;
	/** Absent when ask.open had none. */
	detail?: string;
	choices: Choice[];
	allowNote: boolean;
	subject?: Subject;
	/** Policies the host may answer it under; absent: the person only. */
	autoPolicies?: string[];
	askedAt: string;
}

/**
 * What the host reported on an effect (effect.report), kept as it was said: what only the host
 * knows (a land refused and the files in the way, an exit code, the commits that went in) is
 * part of the state, so a projector can show it from (before, after) like any other change.
 */
export interface EffectResult {
	effectId: string;
	kind: EffectKind;
	outcome: Outcome;
	at: string;
	by: Actor;
	/** The report's data, as sent. */
	data?: Record<string, unknown>;
	reason?: string;
	/** The plan the effect was for (git.integrate, git.land, gate.run). */
	plan?: string;
	subject?: Subject;
}

/** When and by which report a plan's work went into the person's checkout. */
export interface Landed {
	at: string;
	by: Actor;
	effectId: string;
	/** The commit per repository, when the host reported them (data.commits). */
	commits: Record<string, string>;
}

/**
 * A plan, as far as the core keeps it so far. Its items and the rules that move it (submit,
 * approve, schedule, gate) come with S5; until then hosts and tests place plans in the state.
 */
export interface Plan {
	id: string;
	status: PlanStatus;
	/** Present once a land went in. Landing never changes the status. */
	landed?: Landed;
	/** The last report on a land of this plan, whatever its outcome. */
	lastLand?: EffectResult;
}

/** A PR waiting on the person (one per requirement and environment). */
export interface AwaitingPr {
	project: string;
	id: string;
	env: string;
	url: string;
}

export interface FlowState {
	/** Format of this object, for hosts that keep it. */
	version: 1;
	config: { maxAwaiting: number | null };
	/** Open asks, by id. An ask leaves when it is answered or withdrawn. */
	asks: Record<string, Ask>;
	/** Effects handed to the host and not yet reported, by effectId. */
	pending: Record<string, Effect>;
	/** What only the person can clear (a refused effect...), by attention key. */
	notices: Record<string, AttentionItem>;
	/** The last attention list sent, and its rev (rises by one each time it changes). */
	attention: { rev: number; items: AttentionItem[] };
	/** PRs waiting on the person; kept by the requirement part of the core (later). */
	awaitingPrs: AwaitingPr[];
	/** The waiting count last sent in awaiting.changed. */
	awaitingSent: number;
	/** Recent cmdIds that took effect, oldest first (bounded). */
	seen: string[];
	/** Plans, by id. */
	plans: Record<string, Plan>;
	/** The host's recent reports on effects, oldest first (bounded, RESULTS_LIMIT). */
	results: EffectResult[];
	/**
	 * Ids of the asks answered or withdrawn, oldest first: an ask id is used once in a state, so ask.open
	 * refuses one that is open or listed here (id_taken). Absent in a state kept before it: read as [].
	 */
	closedAsks?: string[];
}

// ---- step ------------------------------------------------------------------------------------

export interface StepEnv {
	/** ISO time of this step, given by the host. */
	now: string;
	/** A new id, unique within the host's state, e.g. newId("ask") -> "ask-7". */
	newId: (prefix: string) => string;
}

/** Codes only, never text for people: each host words them itself. */
export type Reply =
	| { ok: true; noop?: true; data?: Record<string, unknown> }
	| { ok: false; code: string; detail?: Record<string, unknown> };

export interface StepResult {
	state: FlowState;
	events: FlowEvent[];
	effects: Effect[];
	reply: Reply;
}

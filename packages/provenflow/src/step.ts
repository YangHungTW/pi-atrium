/**
 * step(state, command, env) -> { state, events, effects, reply }: the whole core, as one pure
 * function. It reads no clock, no files and no environment; the input state is never changed.
 *
 * A refused command (unknown type, wrong sender, bad payload, a rule) changes nothing: the reply
 * says why with a code, and there are no events or effects. A cmdId seen before is a noop.
 * awaiting.changed and attention are derived: after each command the core compares what is
 * waiting on the person with what it last sent, and sends the difference, so no command can
 * forget them.
 */
import {
	type Actor,
	type Ask,
	type AskAnswerPayload,
	type AskAutoAnswerPayload,
	type AskOpenPayload,
	type AskPersonEffect,
	type AskWithdrawPayload,
	type AttentionDismissPayload,
	type AttentionItem,
	type Choice,
	CONFIRM_KINDS,
	type Command,
	type Effect,
	type EffectReportPayload,
	type EffectResult,
	type FlowEvent,
	type FlowState,
	OUTCOMES,
	type Plan,
	type Reply,
	type StepEnv,
	type StepResult,
	type Subject,
	WITHDRAW_REASONS,
} from "./types.ts";

/** How many cmdIds the state remembers for the noop rule. */
export const SEEN_LIMIT = 500;

/** How many of the host's reports on effects the state keeps (state.results). */
export const RESULTS_LIMIT = 200;

export function initialState(config: Partial<FlowState["config"]> = {}): FlowState {
	return {
		version: 1,
		config: { maxAwaiting: config.maxAwaiting ?? null },
		asks: {},
		pending: {},
		notices: {},
		attention: { rev: 0, items: [] },
		awaitingPrs: [],
		awaitingSent: 0,
		seen: [],
		plans: {},
		results: [],
	};
}

// ---- the dispatch table ------------------------------------------------------------------------

/** What a handler gives back when the command is accepted. */
interface Applied {
	state: FlowState;
	events: FlowEvent[];
	effects: Effect[];
	data?: Record<string, unknown>;
}
type Refused = { refused: string; detail?: Record<string, unknown> };
type Handler = (state: FlowState, cmd: Command, env: StepEnv) => Applied | Refused;

interface Route {
	/** Who may send it. */
	by: readonly Actor["kind"][];
	run: Handler;
}

const TABLE: Record<string, Route> = {
	"ask.open": { by: ["host"], run: askOpen },
	"ask.answer": { by: ["person"], run: askAnswer },
	"ask.autoAnswer": { by: ["host"], run: askAutoAnswer },
	"ask.withdraw": { by: ["host"], run: askWithdraw },
	"effect.report": { by: ["host"], run: effectReport },
	"attention.dismiss": { by: ["person"], run: attentionDismiss },
};

/** The command types this core knows. */
export const COMMAND_TYPES: readonly string[] = Object.keys(TABLE);

export function step(state: FlowState, cmd: Command, env: StepEnv): StepResult {
	const refuse = (code: string, detail?: Record<string, unknown>): StepResult => ({
		state,
		events: [],
		effects: [],
		reply: detail ? { ok: false, code, detail } : { ok: false, code },
	});
	const bad = envelopeProblem(cmd);
	if (bad) return refuse("bad_command", { problem: bad });
	if (!Object.hasOwn(TABLE, cmd.type)) return refuse("unknown_command", { type: cmd.type });
	if (state.seen.includes(cmd.cmdId)) return { state, events: [], effects: [], reply: { ok: true, noop: true } };
	const route = TABLE[cmd.type]!;
	if (!route.by.includes(cmd.by.kind)) return refuse("not_allowed", { by: cmd.by.kind, allowed: [...route.by] });
	if (!isObject(cmd.payload)) return refuse("bad_payload", { problem: "payload must be an object" });

	const out = route.run(state, cmd, env);
	if ("refused" in out) return refuse(out.refused, out.detail);

	const seen = [...out.state.seen, cmd.cmdId].slice(-SEEN_LIMIT);
	const derived = derive({ ...out.state, seen }, env);
	const reply: Reply = out.data ? { ok: true, data: out.data } : { ok: true };
	return { state: derived.state, events: [...out.events, ...derived.events], effects: out.effects, reply };
}

// ---- derived events ------------------------------------------------------------------------------

/** What waits on the person: PRs to verify and open asks (an unanswered ask waits; it never expires by itself). */
export function awaitingCount(state: FlowState): number {
	return state.awaitingPrs.length + Object.keys(state.asks).length;
}

/** The full attention list: open asks first (in the order they were asked), then notices. */
export function attentionItems(state: FlowState): AttentionItem[] {
	const asks = Object.values(state.asks).map(
		(a): AttentionItem => ({ key: `confirm:${a.id}`, kind: "confirm", title: a.title, ask: a.id, since: a.askedAt, ...(a.subject ? { subject: a.subject } : {}) }),
	);
	return [...asks, ...Object.values(state.notices)];
}

function derive(state: FlowState, _env: StepEnv): { state: FlowState; events: FlowEvent[] } {
	const events: FlowEvent[] = [];
	let next = state;
	const count = awaitingCount(state);
	if (count !== state.awaitingSent) {
		events.push({ type: "awaiting.changed", count, limit: state.config.maxAwaiting });
		next = { ...next, awaitingSent: count };
	}
	const items = attentionItems(state);
	if (JSON.stringify(items) !== JSON.stringify(state.attention.items)) {
		const rev = state.attention.rev + 1;
		events.push({ type: "attention", rev, items });
		next = { ...next, attention: { rev, items } };
	}
	return { state: next, events };
}

// ---- handlers --------------------------------------------------------------------------------------

function askOpen(state: FlowState, cmd: Command, env: StepEnv): Applied | Refused {
	const p = cmd.payload as AskOpenPayload;
	const problem = askOpenProblem(p);
	if (problem) return { refused: "bad_payload", detail: { problem } };
	const id = env.newId("ask");
	const effectId = env.newId("eff");
	if (Object.hasOwn(state.asks, id) || state.closedAsks?.includes(id) || Object.hasOwn(state.pending, effectId)) return { refused: "id_taken", detail: { id, effectId } };
	const choices = p.choices.map((c): Choice => ({ id: c.id, label: c.label, ...(c.risk !== undefined ? { risk: c.risk } : {}), ...(c.default ? { default: true } : {}) }));
	const subject = p.subject ? { ...p.subject } : undefined;
	const autoPolicies = p.autoPolicies?.length ? [...p.autoPolicies] : undefined;
	const ask: Ask = {
		id,
		effectId,
		kind: p.kind,
		title: p.title,
		...(p.detail !== undefined ? { detail: p.detail } : {}),
		choices,
		allowNote: p.allowNote === true,
		...(subject ? { subject } : {}),
		...(autoPolicies ? { autoPolicies } : {}),
		askedAt: env.now,
	};
	const effect: AskPersonEffect = { effectId, kind: "ask.person", askId: id, ...(p.deadlineMs !== undefined ? { deadlineMs: p.deadlineMs } : {}) };
	return {
		state: { ...state, asks: { ...state.asks, [id]: ask }, pending: { ...state.pending, [effectId]: effect } },
		events: [{ type: "confirm.asked", id, effectId, kind: ask.kind, title: ask.title, ...(ask.detail !== undefined ? { detail: ask.detail } : {}), choices, allowNote: ask.allowNote, ...(subject ? { subject } : {}), ...(autoPolicies ? { autoPolicies } : {}) }],
		effects: [effect],
		data: { id, effectId },
	};
}

function askAnswer(state: FlowState, cmd: Command, _env: StepEnv): Applied | Refused {
	const p = cmd.payload as AskAnswerPayload;
	if (typeof p.id !== "string" || !Object.hasOwn(state.asks, p.id)) return { refused: "unknown_ask", detail: { id: p.id } };
	const ask = state.asks[p.id]!;
	if (p.note !== undefined && typeof p.note !== "string") return { refused: "bad_payload", detail: { problem: "note must be a string" } };
	let choice: string | null;
	if (ask.kind === "free_text") {
		if (p.choice !== undefined) return { refused: "bad_payload", detail: { problem: "a free_text ask takes a note, not a choice" } };
		if (!p.note?.trim()) return { refused: "note_required" };
		choice = null;
	} else {
		if (typeof p.choice !== "string" || !ask.choices.some((c) => c.id === p.choice)) {
			return { refused: "unknown_choice", detail: { choice: p.choice ?? null, choices: ask.choices.map((c) => c.id) } };
		}
		if (p.note !== undefined && !ask.allowNote) return { refused: "note_not_allowed" };
		choice = p.choice;
	}
	const { [ask.id]: _answered, ...asks } = state.asks;
	const { [ask.effectId]: _done, ...pending } = state.pending;
	return {
		state: { ...state, asks, pending, closedAsks: [...(state.closedAsks ?? []), ask.id] },
		events: [{ type: "confirm.answered", id: ask.id, choice, by: cmd.by, ...(p.note !== undefined ? { note: p.note } : {}) }],
		effects: [],
		data: { id: ask.id, choice },
	};
}

/**
 * The host answers an ask itself, under a policy the ask declared when it was opened (atrium's
 * auto-approval of a single-project plan with a gate). Never in the person's name: the event says
 * the host did it, and under which policy. An ask that declared no policies waits for the person.
 */
function askAutoAnswer(state: FlowState, cmd: Command, _env: StepEnv): Applied | Refused {
	const p = cmd.payload as AskAutoAnswerPayload;
	if (typeof p.id !== "string" || !Object.hasOwn(state.asks, p.id)) return { refused: "unknown_ask", detail: { id: p.id } };
	const ask = state.asks[p.id]!;
	if (!isText(p.policy)) return { refused: "bad_payload", detail: { problem: "policy" } };
	if (!ask.autoPolicies?.includes(p.policy)) return { refused: "policy_not_allowed", detail: { policy: p.policy, allowed: ask.autoPolicies ?? [] } };
	if (ask.kind === "free_text") return { refused: "person_only", detail: { kind: ask.kind } };
	if (typeof p.choice !== "string" || !ask.choices.some((c) => c.id === p.choice)) {
		return { refused: "unknown_choice", detail: { choice: p.choice ?? null, choices: ask.choices.map((c) => c.id) } };
	}
	const { [ask.id]: _answered, ...asks } = state.asks;
	const { [ask.effectId]: _done, ...pending } = state.pending;
	return {
		state: { ...state, asks, pending, closedAsks: [...(state.closedAsks ?? []), ask.id] },
		events: [{ type: "confirm.answered", id: ask.id, choice: p.choice, by: cmd.by, policy: p.policy }],
		effects: [],
		data: { id: ask.id, choice: p.choice, policy: p.policy },
	};
}

function askWithdraw(state: FlowState, cmd: Command, _env: StepEnv): Applied | Refused {
	const p = cmd.payload as AskWithdrawPayload;
	if (!(WITHDRAW_REASONS as readonly unknown[]).includes(p.reason)) return { refused: "bad_reason", detail: { reason: p.reason ?? null, reasons: [...WITHDRAW_REASONS] } };
	if (typeof p.id !== "string" || !Object.hasOwn(state.asks, p.id)) return { refused: "unknown_ask", detail: { id: p.id } };
	const ask = state.asks[p.id]!;
	const { [ask.id]: _withdrawn, ...asks } = state.asks;
	const { [ask.effectId]: _done, ...pending } = state.pending;
	return { state: { ...state, asks, pending, closedAsks: [...(state.closedAsks ?? []), ask.id] }, events: [{ type: "confirm.withdrawn", id: ask.id, reason: p.reason }], effects: [] };
}

function effectReport(state: FlowState, cmd: Command, env: StepEnv): Applied | Refused {
	const p = cmd.payload as EffectReportPayload;
	if (!(OUTCOMES as readonly unknown[]).includes(p.outcome)) return { refused: "bad_outcome", detail: { outcome: p.outcome ?? null, outcomes: [...OUTCOMES] } };
	if (typeof p.effectId !== "string" || !Object.hasOwn(state.pending, p.effectId)) return { refused: "unknown_effect", detail: { effectId: p.effectId } };
	if (p.reason !== undefined && typeof p.reason !== "string") return { refused: "bad_payload", detail: { problem: "reason must be a string" } };
	if (p.data !== undefined && !isObject(p.data)) return { refused: "bad_payload", detail: { problem: "data must be an object" } };
	const effect = state.pending[p.effectId]!;
	// An ask closes when the person answers or the host withdraws it, never by a report.
	if (effect.kind === "ask.person") return { refused: "ask_effect", detail: { askId: effect.askId } };
	const { [effect.effectId]: _done, ...pending } = state.pending;
	const data = { effectId: effect.effectId, outcome: p.outcome };
	const subject = "subject" in effect ? (effect.subject as Subject) : undefined;
	const plan = "plan" in effect ? effect.plan : undefined;
	// What the host said is kept as it was said (a copy: the state shares nothing with the command).
	const result: EffectResult = {
		effectId: effect.effectId,
		kind: effect.kind,
		outcome: p.outcome,
		at: env.now,
		by: cmd.by,
		...(p.data !== undefined ? { data: JSON.parse(JSON.stringify(p.data)) as Record<string, unknown> } : {}),
		...(p.reason !== undefined ? { reason: p.reason } : {}),
		...(plan !== undefined ? { plan } : {}),
		...(subject ? { subject } : {}),
	};
	const landing = effect.kind === "git.land" && plan !== undefined && Object.hasOwn(state.plans, plan) ? landed(state.plans[plan]!, result) : undefined;
	const next: FlowState = {
		...state,
		pending,
		results: [...state.results, result].slice(-RESULTS_LIMIT),
		...(landing && plan !== undefined ? { plans: { ...state.plans, [plan]: landing.plan } } : {}),
	};
	const landedEvents: FlowEvent[] = landing?.event ? [landing.event] : [];
	switch (p.outcome) {
		case "guard_denied": {
			// Refused by the host's guard: the person decides what happens next. No retry.
			const key = `guard:${effect.effectId}`;
			const notice: AttentionItem = {
				key,
				kind: "guard_denied",
				title: effect.kind,
				effectId: effect.effectId,
				effect: effect.kind,
				reason: p.reason ?? "",
				since: env.now,
				...(subject ? { subject } : {}),
			};
			return { state: { ...next, notices: { ...state.notices, [key]: notice } }, events: [], effects: [], data };
		}
		case "failed":
			return {
				state: next,
				events: [{ type: "finding", severity: "error", what: "effect_failed", effectId: effect.effectId, ...(subject ? { subject } : {}), ...(p.reason ? { note: p.reason } : {}) }],
				effects: [],
				data,
			};
		default:
			// ok, cancelled: what follows belongs to the part of the core that asked for the effect.
			return { state: next, events: landedEvents, effects: [], data };
	}
}

/**
 * A report on a land of `plan`: kept as its last land; when it went in (ok), the plan is landed.
 * Landing is a field, never a status: the plan stays done whether the land went in or was refused.
 */
function landed(plan: Plan, result: EffectResult): { plan: Plan; event?: FlowEvent } {
	if (result.outcome !== "ok") return { plan: { ...plan, lastLand: result } };
	const raw = result.data?.commits;
	const commits: Record<string, string> = {};
	if (isObject(raw)) for (const [repo, sha] of Object.entries(raw)) if (typeof sha === "string") commits[repo] = sha;
	return {
		plan: { ...plan, lastLand: result, landed: { at: result.at, by: result.by, effectId: result.effectId, commits } },
		event: { type: "plan.landed", plan: plan.id, effectId: result.effectId },
	};
}

function attentionDismiss(state: FlowState, cmd: Command, _env: StepEnv): Applied | Refused {
	const p = cmd.payload as AttentionDismissPayload;
	if (typeof p.key !== "string" || !Object.hasOwn(state.notices, p.key)) {
		const isAsk = typeof p.key === "string" && p.key.startsWith("confirm:") && Object.hasOwn(state.asks, p.key.slice(8));
		return { refused: isAsk ? "answer_the_ask" : "unknown_attention", detail: { key: p.key } };
	}
	const { [p.key]: _dismissed, ...notices } = state.notices;
	return { state: { ...state, notices }, events: [], effects: [] };
}

// ---- validation ------------------------------------------------------------------------------------

const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;

function isObject(v: unknown): v is Record<string, unknown> {
	return typeof v === "object" && v !== null && !Array.isArray(v);
}
const isText = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;

function envelopeProblem(cmd: unknown): string | undefined {
	if (!isObject(cmd)) return "a command is an object";
	if (!isText(cmd.type)) return "type";
	if (!isText(cmd.cmdId) || cmd.cmdId.length > 200) return "cmdId";
	if (typeof cmd.at !== "string" || !ISO_RE.test(cmd.at) || Number.isNaN(Date.parse(cmd.at))) return "at";
	const by = cmd.by;
	if (!isObject(by)) return "by";
	if (by.kind === "person") return by.name === undefined || typeof by.name === "string" ? undefined : "by.name";
	if (by.kind === "host") return isText(by.name) ? undefined : "by.name";
	if (by.kind === "agent") {
		if (!isText(by.role) || !isText(by.name)) return "by.role / by.name";
		return by.office === undefined || isText(by.office) ? undefined : "by.office";
	}
	return "by.kind";
}

function askOpenProblem(p: AskOpenPayload): string | undefined {
	if (!(CONFIRM_KINDS as readonly unknown[]).includes(p.kind)) return "kind";
	if (!isText(p.title)) return "title";
	if (p.detail !== undefined && typeof p.detail !== "string") return "detail";
	if (p.allowNote !== undefined && typeof p.allowNote !== "boolean") return "allowNote";
	if (p.deadlineMs !== undefined && !(Number.isInteger(p.deadlineMs) && p.deadlineMs > 0)) return "deadlineMs";
	if (p.autoPolicies !== undefined) {
		if (!Array.isArray(p.autoPolicies) || !p.autoPolicies.every(isText)) return "autoPolicies";
		if (new Set(p.autoPolicies).size !== p.autoPolicies.length) return "autoPolicies: each once";
		if (p.kind === "free_text" && p.autoPolicies.length) return "a free_text ask is the person's only";
	}
	if (p.subject !== undefined && !(isObject(p.subject) && Object.values(p.subject).every((v) => typeof v === "string"))) return "subject";
	if (!Array.isArray(p.choices)) return "choices";
	if (p.kind === "free_text") return p.choices.length === 0 ? undefined : "a free_text ask has no choices";
	if (p.choices.length === 0) return "choices: at least one";
	const ids = new Set<string>();
	for (const c of p.choices as unknown[]) {
		if (!isObject(c) || !isText(c.id) || !isText(c.label)) return "choices: each has an id and a label";
		if (c.risk !== undefined && typeof c.risk !== "string") return "choices: risk";
		if (c.default !== undefined && typeof c.default !== "boolean") return "choices: default";
		if (ids.has(c.id)) return `choices: ${c.id} twice`;
		ids.add(c.id);
	}
	if (p.choices.filter((c) => c.default).length > 1) return "choices: at most one default";
	return undefined;
}

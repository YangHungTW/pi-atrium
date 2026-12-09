/**
 * confirmVia: a yes/no confirmation that goes through provenflow's ask, shown with pi's ctx.ui.confirm.
 *
 * 1. ask.open (by the host, pi-atrium) is committed to the flow store: the ask is now in the core's
 *    state, in its events and in the waiting count.
 * 2. ctx.ui.confirm shows it.
 * 3. The person's answer is committed as ask.answer by the person. The core does not check who is who
 *    (packages/provenflow/README.md, 安全): the host may write `person` only because the answer came
 *    from the confirm dialog in the person's own pi session, never from an agent's tool call.
 *
 * Without a UI nothing is shown and nothing is decided: the ask stays open with no deadline (the
 * person's choice) and counts as waiting; pendingAsks lists it, so a later session can show it again.
 *
 * A policy (lib/confirm-policy.ts) answers in the person's place only through the core: the ask declares
 * the policies it may be answered under (autoPolicies), and when the caller says one holds (auto), the
 * host answers approve under it with ask.autoAnswer, recorded as the host's, with the policy's name.
 * Nothing is shown then. A policy passes only once that answer is committed: when the ask or the answer
 * cannot be recorded, or the core refuses it (e.g. policy_not_allowed), the person is asked as usual.
 *
 * The flow store is a record, not a gate: when it cannot be read or written, the confirm is shown all
 * the same, decides the same, and the failure goes to the ledger (type "flow-ask-error").
 */
import { randomUUID } from "node:crypto";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { initialState, step } from "../../packages/provenflow/src/step.ts";
import type { FlowStore } from "../../packages/provenflow/src/store.ts";
import type { Actor, Ask, Command, ConfirmKind, FlowState, Subject } from "../../packages/provenflow/src/types.ts";
import { appendLedger, clock } from "./common.ts";
import { config } from "./config.ts";
import { FileStore } from "./flow-store.ts";

/** The two choices of a confirm: its answer is one of them. */
export const APPROVE = "approve";
export const DENY = "deny";

const HOST: Actor = { kind: "host", name: "pi-atrium" };
/** Only after ctx.ui.confirm returned: see the top of this file. */
const PERSON: Actor = { kind: "person" };
/** Commits that lose to another process's commit are tried again on the new state, this many times. */
const TRIES = 5;

export interface ConfirmViaOptions {
	/** What is being confirmed, in the core's words (default "choice"). */
	kind?: ConfirmKind;
	/** The project, requirement... it is about. */
	subject?: Subject;
	/** Passed on to ctx.ui.confirm as they are, e.g. { blockedKind: "permission" }. */
	dialog?: Parameters<ExtensionContext["ui"]["confirm"]>[2];
	/** The policies the host may answer this ask under (ask.open autoPolicies); absent: the person only. */
	autoPolicies?: readonly string[];
	/** A policy whose condition holds now: answered under it instead of showing the dialog (see the top). */
	auto?: string;
	/** Default: the file store under the data directory (flow-store.ts). */
	store?: FlowStore;
}

/**
 * shown: false when there is no UI; the ask then stays open. askId: the ask in the flow store,
 * undefined when it could not be recorded.
 */
export interface ConfirmViaResult {
	ok: boolean;
	shown: boolean;
	askId?: string;
	/** The policy it was answered under (ask.autoAnswer committed); absent: the person answered, or no one yet. */
	policy?: string;
}

type ConfirmCtx = { hasUI: boolean; ui: Pick<ExtensionContext["ui"], "confirm"> };

/** For a caller with no pi ctx at all: like a session without a UI, the ask is recorded and waits. */
export const NO_UI: ConfirmCtx = { hasUI: false, ui: { confirm: async () => false } };

/** A new FileStore each time: it reads where the data directory is now (the constructor touches no file). */
const storeOf = (o?: { store?: FlowStore }) => o?.store ?? new FileStore();

export async function confirmVia(ctx: ConfirmCtx, title: string, detail: string, opts: ConfirmViaOptions = {}): Promise<ConfirmViaResult> {
	const store = storeOf(opts);
	const opened = await record(store, "ask.open", HOST, {
		kind: opts.kind ?? "choice",
		title,
		detail,
		choices: [
			{ id: APPROVE, label: "同意" },
			{ id: DENY, label: "拒絕" },
		],
		...(opts.subject ? { subject: opts.subject } : {}),
		...(opts.autoPolicies?.length ? { autoPolicies: [...opts.autoPolicies] } : {}),
	});
	const askId = typeof opened?.id === "string" ? opened.id : undefined;
	if (opts.auto && askId) {
		const auto = await record(store, "ask.autoAnswer", HOST, { id: askId, choice: APPROVE, policy: opts.auto });
		if (auto?.policy === opts.auto) return { ok: true, shown: false, askId, policy: opts.auto };
	}
	if (!ctx.hasUI) return { ok: false, shown: false, ...(askId ? { askId } : {}) };

	const ok = await ctx.ui.confirm(title, detail, opts.dialog);
	if (askId) await record(store, "ask.answer", PERSON, { id: askId, choice: ok ? APPROVE : DENY });
	return { ok, shown: true, ...(askId ? { askId } : {}) };
}

/** The asks still open (unanswered, not withdrawn), oldest first: what a new session shows again. */
export async function pendingAsks(opts: { store?: FlowStore } = {}): Promise<Ask[]> {
	const { state } = await storeOf(opts).load();
	return Object.values(state?.asks ?? {}).sort((a, b) => a.askedAt.localeCompare(b.askedAt));
}

/** One command through step() and into the store; the reply's data, or undefined after a ledger entry. */
async function record(store: FlowStore, type: string, by: Actor, payload: Record<string, unknown>): Promise<Record<string, unknown> | undefined> {
	try {
		for (let i = 0; i < TRIES; i++) {
			const { state, rev } = await store.load();
			const now = clock().toISOString();
			const cmd: Command = { type, at: now, by, cmdId: randomUUID(), payload } as Command;
			const out = step(state ?? startState(), cmd, { now, newId: (prefix) => `${prefix}-${randomUUID().slice(0, 8)}` });
			if (!out.reply.ok) {
				appendLedger({ type: "flow-ask-error", command: type, code: out.reply.code });
				return undefined;
			}
			const done = await store.commit({ state: out.state, events: out.events, at: now, expectRev: rev });
			if (done.ok) return out.reply.data ?? {};
		}
		appendLedger({ type: "flow-ask-error", command: type, code: "conflict" });
	} catch (e) {
		appendLedger({ type: "flow-ask-error", command: type, error: (e as Error).message });
	}
	return undefined;
}

function startState(): FlowState {
	return initialState({ maxAwaiting: config().backpressure.maxAwaiting });
}

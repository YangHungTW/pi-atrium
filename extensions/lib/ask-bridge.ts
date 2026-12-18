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
 * Nothing is ever read back from the store as an answer: only this session's dialog decides. Every agent runs
 * as the person and can write the flow store, so an answer found there could not be told from one an agent
 * wrote itself. An answer from this session's dialog leaves its source in the ledger (ASK_DIALOG, lib/ask-view.ts).
 *
 * The same ask is not opened twice: an open one with the same kind, subject, title and detail is waited on
 * again; one that differs in its detail only is withdrawn (superseded) and a new one opened. Each process
 * that waits on an ask (opts.owned) leaves <STATE>/ask-owners/<askId>.<pid>; at start, withdrawOrphanAsks withdraws
 * (cancelled) the open asks whose every owner process is gone: nobody will ever take their answer.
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
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { initialState, step } from "../../packages/provenflow/src/step.ts";
import type { FlowStore } from "../../packages/provenflow/src/store.ts";
import type { Actor, Ask, Command, ConfirmKind, FlowState, Subject } from "../../packages/provenflow/src/types.ts";
import { ASK_DIALOG, alive, askOwnersDir, sourcesSinceFile } from "./ask-view.ts";
import { appendLedger, clock, getRole, STATE_DIR } from "./common.ts";
import { awayNow, deferAsk } from "./away.ts";
import { config } from "./config.ts";
import { FileStore } from "./flow-store.ts";

/** The two choices of a confirm: its answer is one of them. */
export const APPROVE = "approve";
export const DENY = "deny";

/** The choices of every confirm. Part of askDigest: the front end's --expect digests depend on these labels. */
export const CONFIRM_CHOICES = [
	{ id: APPROVE, label: "同意" },
	{ id: DENY, label: "拒絕" },
];

export const HOST: Actor = { kind: "host", name: "pi-atrium" };
/** Only after ctx.ui.confirm returned: see the top of this file. */
const PERSON: Actor = { kind: "person" };
/** Commits that lose to another process's commit are tried again on the new state, this many times. */
export const TRIES = 5;
/** step()'s newId: a short random id with the core's prefix. */
export const newFlowId = (prefix: string): string => `${prefix}-${randomUUID().slice(0, 8)}`;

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
	/** The ask's title and detail in the store, when they say more than the dialog does (lib/permission-ask.ts). */
	stored?: { title: string; detail: string };
	/** This process is the ask's owner while its dialog is shown (withdrawOrphanAsks). */
	owned?: boolean;
}

export { ASK_DIALOG, askOwnersDir } from "./ask-view.ts";

/**
 * shown: false when there is no UI, or the person is away (lib/away.ts); the ask then stays open. askId: the ask in the flow store,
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

/** This session's display name (agent-names.ts setSelfLabel; read here directly, as lib/outbox.ts does). */
const selfLabel = (): string | undefined => {
	const name = (globalThis as { [k: symbol]: unknown })[Symbol.for("pi-atrium.selfLabel")];
	return typeof name === "string" && name ? name : undefined;
};

/** A new FileStore each time: it reads where the data directory is now (the constructor touches no file). */
const storeOf = (o?: { store?: FlowStore }) => o?.store ?? new FileStore();

export async function confirmVia(ctx: ConfirmCtx, title: string, detail: string, opts: ConfirmViaOptions = {}): Promise<ConfirmViaResult> {
	const store = storeOf(opts);
	const kind = opts.kind ?? "choice";
	const askId = await openOnce(store, {
		kind,
		title: opts.stored?.title ?? title,
		detail: opts.stored?.detail ?? detail,
		choices: CONFIRM_CHOICES,
		...(opts.subject ? { subject: opts.subject } : {}),
		...(opts.autoPolicies?.length ? { autoPolicies: [...opts.autoPolicies] } : {}),
	});
	if (opts.auto && askId) {
		const auto = await record(store, "ask.autoAnswer", HOST, { id: askId, choice: APPROVE, policy: opts.auto });
		if (auto?.policy === opts.auto) return { ok: true, shown: false, askId, policy: opts.auto };
	}
	if (!ctx.hasUI) return { ok: false, shown: false, ...(askId ? { askId } : {}) };
	// away mode (lib/away.ts): as with no UI, nothing is shown and the ask stays open for the person's return
	if (awayNow()) {
		deferAsk({ who: selfLabel() ?? getRole(), ...(process.env.HC_TERMINAL_ID ? { terminal: process.env.HC_TERMINAL_ID } : {}), kind, ...(opts.subject?.project ? { project: opts.subject.project } : {}), ...(opts.subject?.req ? { req: opts.subject.req } : {}), title: opts.stored?.title ?? title, detail: opts.stored?.detail ?? detail });
		return { ok: false, shown: false, ...(askId ? { askId } : {}) };
	}

	if (askId && opts.owned) own(askId);
	let ok: boolean;
	try {
		ok = await ctx.ui.confirm(title, detail, opts.dialog);
	} finally {
		if (askId && opts.owned) disown(askId);
	}
	if (askId) await answerFromDialog(store, askId, ok);
	return { ok, shown: true, ...(askId ? { askId } : {}) };
}

/**
 * The person answered in this session's dialog: its source goes to the ledger (ASK_DIALOG) before the
 * answer goes to the store, so that a reader never sees the answer without it (lib/ask-view.ts).
 */
async function answerFromDialog(store: FlowStore, askId: string, ok: boolean) {
	const choice = ok ? APPROVE : DENY;
	appendLedger({ type: ASK_DIALOG, askId, choice });
	await record(store, "ask.answer", PERSON, { id: askId, choice });
}

const sameSubject = (a?: Subject, b?: Subject) => JSON.stringify(Object.entries(a ?? {}).sort()) === JSON.stringify(Object.entries(b ?? {}).sort());

/**
 * ask.open, once: an open ask with the same kind, subject, title and detail is used again; one that differs
 * in its detail only is withdrawn (superseded) first. The ask's id, or undefined when it could not be recorded.
 */
async function openOnce(store: FlowStore, payload: { kind: ConfirmKind; title: string; detail: string; subject?: Subject } & Record<string, unknown>): Promise<string | undefined> {
	let open: Ask[] = [];
	try {
		open = Object.values((await store.load()).state?.asks ?? {}).filter((a) => a.kind === payload.kind && a.title === payload.title && sameSubject(a.subject, payload.subject));
	} catch {
		// the store cannot be read: ask.open below records the failure
	}
	const same = open.find((a) => (a.detail ?? "") === payload.detail);
	if (same) return same.id;
	for (const old of open) await record(store, "ask.withdraw", HOST, { id: old.id, reason: "superseded" });
	const opened = await record(store, "ask.open", HOST, payload);
	return typeof opened?.id === "string" ? opened.id : undefined;
}

/** This process waits on the ask (<askId>.<pid>), or no longer does. */
function own(askId: string) {
	try {
		mkdirSync(askOwnersDir(), { recursive: true });
		writeFileSync(join(askOwnersDir(), `${askId}.${process.pid}`), `${clock().toISOString()}\n`);
	} catch (e) {
		appendLedger({ type: "flow-ask-error", command: "own", error: (e as Error).message });
	}
}
function disown(askId: string) {
	rmSync(join(askOwnersDir(), `${askId}.${process.pid}`), { force: true });
}

/**
 * At start: withdraw (cancelled) the open asks that processes waited on and that no live process waits on
 * any more: they were left by a pi that ended (or was killed) while it waited. An ask with no owner file
 * (opened before this) is left as it is. Returns the ids withdrawn.
 */
export async function withdrawOrphanAsks(opts: { store?: FlowStore } = {}): Promise<string[]> {
	const store = storeOf(opts);
	const dir = askOwnersDir();
	if (!existsSync(dir)) return [];
	const owners = new Map<string, number[]>();
	for (const f of readdirSync(dir)) {
		const m = /^(.+)\.(\d+)$/.exec(f);
		if (m) owners.set(m[1]!, [...(owners.get(m[1]!) ?? []), Number(m[2])]);
	}
	let open: Record<string, Ask> = {};
	try {
		open = (await store.load()).state?.asks ?? {};
	} catch {
		return [];
	}
	const done: string[] = [];
	for (const [askId, pids] of owners) {
		if (pids.some(alive)) continue;
		if (Object.hasOwn(open, askId) && (await record(store, "ask.withdraw", HOST, { id: askId, reason: "cancelled" }))) done.push(askId);
		for (const pid of pids) rmSync(join(dir, `${askId}.${pid}`), { force: true });
	}
	if (done.length) appendLedger({ type: "orphan-asks", withdrawn: done });
	return done;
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
			const out = step(state ?? startState(), cmd, { now, newId: newFlowId });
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

/**
 * At start: when no answer has a recorded source yet (sourcesSinceFile absent), say from when on they do.
 * Answers from before are not checked for one (lib/ask-view.ts); later ones are.
 */
export function markSourcesSince() {
	try {
		if (existsSync(sourcesSinceFile())) return;
		mkdirSync(STATE_DIR, { recursive: true });
		writeFileSync(sourcesSinceFile(), `${clock().toISOString()}\n`, { flag: "wx" });
	} catch (e) {
		if ((e as NodeJS.ErrnoException).code !== "EEXIST") appendLedger({ type: "flow-ask-error", command: "sources-since", error: (e as Error).message });
	}
}

/** The state of a flow store nothing has written yet. */
export function startState(): FlowState {
	return initialState({ maxAwaiting: config().backpressure.maxAwaiting });
}

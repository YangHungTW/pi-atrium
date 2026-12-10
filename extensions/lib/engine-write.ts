/**
 * The write subcommands of the engine interface (docs/engine-protocol.md, answer and decide): the front end
 * (atrium) answers, for the person, an ask that is open in the flow store. bin/pi-atrium checks its token
 * first (lib/engine-auth.ts); here, what is answered and how.
 *
 * - Only an open ask, and only the one the person saw: --expect is the ask's digest (provenflow askDigest).
 *   An ask answered or withdrawn since, a digest that differs: conflict, with the reason (and who answered).
 * - Only ask.answer, by the person. Nothing here answers for the host under a policy: that is only inside pi.
 * - The source first: a line in <DATA>/engine-decisions (askId, choice, the token's fingerprint;
 *   lib/engine-decisions.ts) is written, and read back, before the answer is committed; then an
 *   `engine-decision` ledger record, a record only. A pi tool waiting on the ask (lib/ask-bridge.ts) takes a
 *   person's answer only with such a source; so an answer in the flow store never passes without one. When
 *   the commit then fails, the source stays with nothing answered (and `engine-decision-failed` after it).
 * - What the answer does is done by the pi tool that waits on the ask (the same board and ledger as its
 *   dialog's yes). The one exception: a kill ask the front end opened itself (decide kill with no --expect)
 *   has no tool waiting; its yes kills the requirement here, through lib/kill.ts, as req_kill would.
 *
 * No pi imports: bin/pi-atrium runs it with plain node.
 */
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { askDigest } from "../../packages/provenflow/src/digest.ts";
import { initialState, step } from "../../packages/provenflow/src/step.ts";
import type { FlowStore } from "../../packages/provenflow/src/store.ts";
import type { Actor, Ask, Command, ConfirmKind, FlowState } from "../../packages/provenflow/src/types.ts";
import { APPROVE, awaitingChangedEvent, DENY } from "./ask-bridge.ts";
import { ENGINE_DECISION, hasSource, waitedOn } from "./ask-view.ts";
import { DecisionError, recordDecision } from "./engine-decisions.ts";
import { isOpen, readReq } from "./board-store.ts";
import { appendLedger, clock, getRole, LEDGER_DIR } from "./common.ts";
import { config, engineMode } from "./config.ts";
import { FileStore } from "./flow-store.ts";
import { hcSendWith } from "./herdr.ts";
import { applyKill, killConfirm, recordKillDecision } from "./kill.ts";

/** Why an answer did not go in (docs/engine.schema.json, error.reason of kind conflict). */
export type ConflictReason = "answered" | "withdrawn" | "no_open_ask" | "digest_mismatch";

export class WriteError extends Error {
	readonly kind: "usage" | "not_found" | "conflict" | "refused" | "io";
	/** Added to the error object: askId, reason, and answeredBy, choice, at for an ask answered already. */
	readonly detail: Record<string, unknown>;
	constructor(kind: WriteError["kind"], message: string, detail: Record<string, unknown> = {}) {
		super(message);
		this.kind = kind;
		this.detail = detail;
	}
}

/** What decide decides: the kind of the ask it answers. */
export const DECISIONS: Record<string, ConfirmKind> = { verify: "verify_env", approve: "approve_stage", kill: "kill", accept: "accept" };
/** The ledger record of a kill ask the front end opened (decide kill without --expect): its reason. */
export const ENGINE_OPEN = "engine-open";

const PERSON: Actor = { kind: "person" };
const HOST: Actor = { kind: "host", name: "pi-atrium" };
/** Commits that lose to another process's commit are tried again on the new state, this many times. */
const TRIES = 5;

export interface Answered {
	answered: true;
	askId: string;
	choice: string | null;
	note?: string;
	/** True when the answer was carried out here (a kill ask the front end opened); else by the pi tool waiting on it. */
	applied: boolean;
}

/** `answer <askId> --choice <id> [--note …] --expect <sha256>`, for the person; `fingerprint`: the token's. */
export async function answer(askId: string, p: { choice?: string; note?: string; expect: string }, fingerprint: string, store: FlowStore = new FileStore()): Promise<Answered> {
	const waiter = waitedOn(askId); // before the answer: the waiter leaves once it has it
	let sourced = false;
	for (let i = 0; i < TRIES; i++) {
		const { state, rev } = await load(store);
		const ask = state?.asks[askId];
		if (!ask) throw await notOpen(store, askId);
		if (askDigest(ask) !== p.expect) throw new WriteError("conflict", `確認 ${askId} 的內容跟 --expect 不同：使用者看到的不是現在這一筆`, { askId, reason: "digest_mismatch" });
		const now = clock().toISOString();
		const payload = { id: askId, ...(p.choice !== undefined ? { choice: p.choice } : {}), ...(p.note !== undefined ? { note: p.note } : {}) };
		const cmd = { type: "ask.answer", at: now, by: PERSON, cmdId: randomUUID(), payload } as Command;
		const out = step(state!, cmd, { now, newId: (prefix) => `${prefix}-${randomUUID().slice(0, 8)}` });
		if (!out.reply.ok) throw new WriteError("refused", `核心不接受這個回答：${out.reply.code}`, { askId, reason: out.reply.code });
		const choice = p.choice ?? null;
		if (!sourced) {
			const note = p.note !== undefined ? { note: p.note } : {};
			try {
				recordDecision({ askId, choice, fingerprint, ...note });
			} catch (e) {
				appendLedger({ type: "engine-decision-failed", askId, choice, error: (e as Error).message });
				throw new WriteError("io", e instanceof DecisionError ? e.message : `engine-decisions 寫不進去：${(e as Error).message}`);
			}
			if (!hasSource(askId, choice)) throw new WriteError("io", "engine-decisions 讀不回剛寫的來源，沒有回答");
			appendLedger({ type: ENGINE_DECISION, source: "atrium", fingerprint, askId, choice, ...note });
			sourced = true;
		}
		let done: Awaited<ReturnType<FlowStore["commit"]>>;
		try {
			done = await store.commit({ state: out.state, events: out.events, at: now, expectRev: rev });
		} catch (e) {
			appendLedger({ type: "engine-decision-failed", askId, choice, error: (e as Error).message });
			throw new WriteError("io", `flow store 寫不進去：${(e as Error).message}`);
		}
		if (!done.ok) continue;
		if (engineMode()) awaitingChangedEvent(Object.keys(out.state.asks).length);
		const applied = !waiter && ask.kind === "kill" ? killOpenedHere(ask, choice) : false;
		return { answered: true, askId, choice, ...(p.note !== undefined ? { note: p.note } : {}), applied };
	}
	appendLedger({ type: "engine-decision-failed", askId, choice: p.choice ?? null, error: "conflict" });
	throw new WriteError("io", "flow store 一直被其他行程搶先寫入，沒有回答");
}

/**
 * `decide verify|approve|kill|accept <project>/<id> --expect <sha256>`: answer yes to the requirement's open ask
 * of that kind. kill with no open kill ask and no --expect opens one (and answers nothing): { opened, askId, digest }.
 */
export async function decide(
	decision: string,
	project: string,
	id: string,
	p: { expect?: string; reason?: string },
	fingerprint: string,
	store: FlowStore = new FileStore(),
): Promise<Answered & { decided: string; project: string; id: string } | { opened: true; askId: string; digest: string }> {
	const kind = DECISIONS[decision];
	if (!kind) throw new WriteError("usage", `decide 只接受 ${Object.keys(DECISIONS).join("、")}：${decision}`);
	const r = readReq(project, id);
	if (!r) throw new WriteError("not_found", `找不到需求 ${project}/${id}`);
	const { state } = await load(store);
	const open = Object.values(state?.asks ?? {})
		.filter((a) => a.kind === kind && a.subject?.project === project && a.subject?.req === id)
		.sort((a, b) => a.askedAt.localeCompare(b.askedAt));
	if (!open.length) {
		if (decision === "kill" && p.expect === undefined) return openKill(r, p.reason, fingerprint, store);
		throw new WriteError("conflict", `${project}/${id} 沒有開著的 ${kind} 確認`, { reason: "no_open_ask" });
	}
	if (p.expect === undefined) throw new WriteError("usage", `${project}/${id} 有開著的確認 ${open[0]!.id}，要帶 --expect <它的雜湊>`);
	if (p.reason !== undefined) throw new WriteError("usage", "--reason 只在開 kill 確認時用（沒有 --expect）");
	const ask = open.find((a) => askDigest(a) === p.expect) ?? open[0]!;
	return { ...(await answer(ask.id, { choice: APPROVE, expect: p.expect }, fingerprint, store)), decided: decision, project, id };
}

/** decide kill without --expect: a kill ask for the person to answer (through the front end), as req_kill opens it. */
async function openKill(r: NonNullable<ReturnType<typeof readReq>>, reason: string | undefined, fingerprint: string, store: FlowStore) {
	if (!reason?.trim()) throw new WriteError("usage", "開 kill 確認要帶 --reason <理由>");
	if (!isOpen(r)) throw new WriteError("conflict", `${r.project}/${r.id} 已經結束，不能再殺掉`, { reason: "no_open_ask" });
	const { title, detail } = killConfirm(r, reason);
	const payload = {
		kind: "kill",
		title,
		detail,
		choices: [
			{ id: APPROVE, label: "同意" },
			{ id: DENY, label: "拒絕" },
		],
		subject: { project: r.project, req: r.id },
	};
	for (let i = 0; i < TRIES; i++) {
		const { state, rev } = await load(store);
		const now = clock().toISOString();
		const cmd = { type: "ask.open", at: now, by: HOST, cmdId: randomUUID(), payload } as Command;
		const out = step(state ?? initialState({ maxAwaiting: config().backpressure.maxAwaiting }), cmd, { now, newId: (prefix) => `${prefix}-${randomUUID().slice(0, 8)}` });
		if (!out.reply.ok) throw new WriteError("refused", `核心不接受這個確認：${out.reply.code}`, { reason: out.reply.code });
		let done: Awaited<ReturnType<FlowStore["commit"]>>;
		try {
			done = await store.commit({ state: out.state, events: out.events, at: now, expectRev: rev });
		} catch (e) {
			throw new WriteError("io", `flow store 寫不進去：${(e as Error).message}`);
		}
		if (!done.ok) continue;
		const askId = String(out.reply.data?.id);
		appendLedger({ type: ENGINE_OPEN, source: "atrium", fingerprint, askId, kind: "kill", project: r.project, id: r.id, reason });
		if (engineMode()) awaitingChangedEvent(Object.keys(out.state.asks).length);
		return { opened: true as const, askId, digest: askDigest(out.state.asks[askId]!) };
	}
	throw new WriteError("io", "flow store 一直被其他行程搶先寫入，沒有開確認");
}

/**
 * A kill ask the front end opened (ENGINE_OPEN), answered with no tool waiting: carried out here as req_kill
 * would (lib/kill.ts). Any other ask: its waiting tool carries it out. Whether it was carried out here.
 */
function killOpenedHere(ask: Ask, choice: string | null): boolean {
	const opened = ledgerRecords(ENGINE_OPEN).find((x) => x.askId === ask.id);
	if (!opened || typeof opened.reason !== "string") return false;
	const r = readReq(String(opened.project), String(opened.id));
	if (!r || !isOpen(r)) return false;
	recordKillDecision(r, opened.reason, choice === APPROVE);
	if (choice !== APPROVE) return true;
	applyKill(r, opened.reason, getRole(), (to, text) => hcSendWith(run, to, text));
	return true;
}

/** hc, from a plain node process (lib/herdr.ts hcSendWith). */
const run = (cmd: string, args: string[], opts: { timeout: number }) =>
	new Promise<{ code: number }>((done) => execFile(cmd, args, { timeout: opts.timeout }, (e) => done({ code: e ? (typeof e.code === "number" ? e.code : 1) : 0 })));

async function load(store: FlowStore): Promise<{ state: FlowState | undefined; rev: number }> {
	try {
		return await store.load();
	} catch (e) {
		throw new WriteError("io", `flow store 讀不到：${(e as Error).message}`);
	}
}

/** The conflict (or not_found) for an ask that is not open: answered (by whom, what, when), withdrawn, or none. */
async function notOpen(store: FlowStore, askId: string): Promise<WriteError> {
	let events: Awaited<ReturnType<FlowStore["readEvents"]>> = [];
	try {
		events = await store.readEvents(0);
	} catch (e) {
		return new WriteError("io", `flow store 讀不到：${(e as Error).message}`);
	}
	const answered = events.find((e) => e.type === "confirm.answered" && e.id === askId) as { by: Actor; choice: string | null; ts: string } | undefined;
	if (answered) {
		return new WriteError("conflict", `確認 ${askId} 已經回答過了`, { askId, reason: "answered", answeredBy: answered.by.kind, choice: answered.choice, at: answered.ts });
	}
	if (events.some((e) => e.type === "confirm.withdrawn" && e.id === askId)) return new WriteError("conflict", `確認 ${askId} 已經撤回了`, { askId, reason: "withdrawn" });
	return new WriteError("not_found", `沒有確認 ${askId}`);
}

function ledgerRecords(type: string): Record<string, unknown>[] {
	if (!existsSync(LEDGER_DIR)) return [];
	return readdirSync(LEDGER_DIR)
		.filter((f) => f.endsWith(".jsonl"))
		.flatMap((f) => readFileSync(join(LEDGER_DIR, f), "utf8").split("\n"))
		.filter((l) => l.includes(type))
		.flatMap((l) => {
			try {
				const r = JSON.parse(l) as Record<string, unknown>;
				return r.type === type ? [r] : [];
			} catch {
				return [];
			}
		});
}

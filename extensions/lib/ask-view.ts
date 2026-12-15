/**
 * The asks in the flow store as the engine interface shows them (docs/engine-protocol.md, status): the
 * open ones as awaiting items of kind "question", and the person's answers that have no source. Also the
 * permission gate's asks among them (confirmKind "permission"), as text for the dispatcher and the board.
 *
 * Read-only and synchronous, like the rest of engine status: it reads <flow>/state.json and the committed
 * part of <flow>/events.jsonl (flow-store.ts), and the ledger. No pi imports: bin/pi-atrium runs it.
 *
 * A source for an answer by the person: the same askId and choice either in the ledger, written by the
 * confirm dialog of a pi session (ASK_DIALOG), or in <DATA>/engine-decisions, written by a token-checked
 * command of the engine interface (lib/engine-decisions.ts). The core does not check who answers, so an
 * answer with neither was written by something else, and is shown as blocked. An `engine-decision` record in
 * the ledger is a record only, never a source: the ledger can be written in the sandbox, engine-decisions not.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Ask, Choice, ConfirmKind, Subject } from "../../packages/provenflow/src/types.ts";
import { LEDGER_DIR, STATE_DIR } from "./common.ts";
import { sourceKey, sources as engineSources } from "./engine-decisions.ts";
import { flowDir } from "./flow-store.ts";

/** The ledger record a pi session's confirm dialog writes when the person answers in it. */
export const ASK_DIALOG = "ask-dialog";
/** The ledger record a token-checked engine command writes when it answers an ask (S4b b6): a record, not a source. */
export const ENGINE_DECISION = "engine-decision";
/**
 * When pi-atrium started to record a source for every answer (written once, at a session start): answers
 * from before it were given without one and are not checked. Absent: every answer is checked.
 */
export const sourcesSinceFile = () => join(STATE_DIR, "ask-sources-since");

/** The project and requirement a question is shown under: its requirement, else its project, else the engine. */
export const PROJECT_ONLY = "_project";
export const ENGINE_ONLY = "_engine";
// as docs/engine.schema.json's project and id: a subject the protocol cannot show is the engine's
const PROJECT_RE = /^(_tasks|[a-z0-9][a-z0-9-]{0,47})$/;
const ID_RE = /^[a-z0-9][a-z0-9-]{2,63}$/;

export interface QuestionItem {
	project: string;
	id: string;
	kind: "question";
	title: string;
	askId: string;
	choices: Choice[];
	confirmKind: ConfirmKind;
	question: { title: string; detail?: string };
	allowNote: boolean;
	askedAt: string;
}

/** project/id for a subject: see PROJECT_ONLY. */
export function placeOf(subject?: Subject): { project: string; id: string } {
	const project = subject?.project;
	if (!project || !PROJECT_RE.test(project)) return { project: ENGINE_ONLY, id: ENGINE_ONLY };
	return { project, id: subject.req && ID_RE.test(subject.req) ? subject.req : PROJECT_ONLY };
}

/** The open asks (unanswered, not withdrawn), oldest first; none when the store has nothing yet. */
export function openAsks(dir = flowDir()): Ask[] {
	const file = join(dir, "state.json");
	if (!existsSync(file)) return [];
	const asks = (JSON.parse(readFileSync(file, "utf8")) as { state?: { asks?: Record<string, Ask> } }).state?.asks ?? {};
	return Object.values(asks).sort((a, b) => a.askedAt.localeCompare(b.askedAt) || a.id.localeCompare(b.id));
}

export function questionItem(a: Ask): QuestionItem {
	return {
		...placeOf(a.subject),
		kind: "question",
		title: a.title,
		askId: a.id,
		choices: a.choices.map((c) => ({ id: c.id, label: c.label, ...(c.risk !== undefined ? { risk: c.risk } : {}), ...(c.default !== undefined ? { default: c.default } : {}) })),
		confirmKind: a.kind,
		question: { title: a.title, ...(a.detail !== undefined ? { detail: a.detail } : {}) },
		allowNote: a.allowNote,
		askedAt: a.askedAt,
	};
}

/** The kind of the permission gate's asks (lib/permission-ask.ts): the dialog is in the asking agent's own terminal. */
export const PERMISSION = "permission";
/** A permission ask's detail is shown whole up to this many characters; past it, cut with how many are left. */
export const PERMISSION_SHOWN = 4000;

/** A permission ask as text: requirement, title (rule label, agent, terminal), then who, rule, folder and the command. */
export function permissionText(a: { project: string; id: string; title: string; detail?: string }): string {
	const where = a.project === ENGINE_ONLY ? "" : `[${a.project}]${a.id === PROJECT_ONLY ? "" : ` ${a.id}`}　`;
	const d = a.detail ?? "";
	const shown = d.length > PERMISSION_SHOWN ? `${d.slice(0, PERMISSION_SHOWN)}…（還有 ${d.length - PERMISSION_SHOWN} 個字元）` : d;
	return [`${where}${a.title}`, ...shown.split("\n").map((l) => `      ${l}`)].join("\n");
}

/**
 * The dispatcher's message about the open permission asks it has not been told of ("" when none): once per
 * ask (`told`), never one already answered or withdrawn (it is no longer open), nor this process's own (its
 * dialog is in this pane). A store that cannot be read: no message.
 */
export function permissionNotice(told: Set<string>, dir = flowDir()): string {
	let asks: Ask[] = [];
	try {
		asks = openAsks(dir).filter((a) => a.kind === PERMISSION && !told.has(a.id) && !existsSync(join(askOwnersDir(), `${a.id}.${process.pid}`)));
	} catch {
		return "";
	}
	if (!asks.length) return "";
	for (const a of asks) told.add(a.id);
	return [
		`<atrium-permission count="${asks.length}">`,
		"這些 agent 正在等使用者核准權限，確認視窗在它自己的終端。現在就告訴使用者：哪個需求、哪個 agent、哪個終端、要做什麼（指令照抄），請他在你這個視窗輸入 /asks 回答，或到那個終端按同意或拒絕。/asks 只有使用者自己輸入、自己在視窗裡選才算：你不能代為核准，也沒有任何工具能替他執行或回答；轉告前可以用 board（view=attention）確認它還在等。",
		...asks.map((a) => `- ${permissionText({ ...placeOf(a.subject), title: a.title, ...(a.detail !== undefined ? { detail: a.detail } : {}) })}`),
		"</atrium-permission>",
	].join("\n");
}

export interface UnsourcedAnswer {
	askId: string;
	choice: string | null;
	at: string;
	title: string;
	subject?: Subject;
}

/** Every answer by the person in the flow store with no source (see the top), oldest first. */
export function unsourcedAnswers(dir = flowDir()): UnsourcedAnswer[] {
	const answers = personAnswers(dir);
	if (!answers.length) return [];
	const since = sourcesSince();
	const sources = answerSources();
	return answers.filter((a) => (since === undefined || a.at >= since) && !sources.has(sourceKey(a.askId, a.choice)));
}


/** The answers by the person, with the title and subject of their ask, from the committed events. */
function personAnswers(dir: string): UnsourcedAnswer[] {
	const stateFile = join(dir, "state.json");
	const eventsFile = join(dir, "events.jsonl");
	if (!existsSync(stateFile) || !existsSync(eventsFile)) return [];
	const { bytes } = JSON.parse(readFileSync(stateFile, "utf8")) as { bytes: number };
	const asked = new Map<string, { title: string; subject?: Subject }>();
	const out: UnsourcedAnswer[] = [];
	for (const line of readFileSync(eventsFile).subarray(0, bytes).toString("utf8").split("\n")) {
		if (!line.includes('"confirm.asked"') && !line.includes('"confirm.answered"')) continue;
		const e = JSON.parse(line) as { type: string; ts: string; id: string; title?: string; subject?: Subject; choice?: string | null; by?: { kind: string } };
		if (e.type === "confirm.asked") asked.set(e.id, { title: e.title ?? "", ...(e.subject ? { subject: e.subject } : {}) });
		else if (e.type === "confirm.answered" && e.by?.kind === "person") out.push({ askId: e.id, choice: e.choice ?? null, at: e.ts, title: "", ...asked.get(e.id) });
	}
	return out;
}

/** askId and choice of every source: the dialogs' in the ledger, the engine interface's in engine-decisions. */
function answerSources(): Set<string> {
	const out = engineSources();
	if (!existsSync(LEDGER_DIR)) return out;
	for (const f of readdirSync(LEDGER_DIR).filter((f) => f.endsWith(".jsonl"))) {
		for (const line of readFileSync(join(LEDGER_DIR, f), "utf8").split("\n")) {
			if (!line.includes(ASK_DIALOG)) continue;
			try {
				const r = JSON.parse(line) as { type?: string; askId?: string; choice?: string | null };
				if (r.type === ASK_DIALOG) out.add(sourceKey(r.askId, r.choice));
			} catch {
				// a line cut off by a crash: not a source
			}
		}
	}
	return out;
}

/** Whether the engine interface gave this answer: a source in engine-decisions (the ledger does not count). */
export function hasSource(askId: string, choice: string | null): boolean {
	return engineSources().has(sourceKey(askId, choice));
}

/** Where each process that waits on an ask says so: <askId>.<pid> (lib/ask-bridge.ts). */
export const askOwnersDir = () => join(STATE_DIR, "ask-owners");

/** Whether a process is still there (signal 0 checks without sending anything; EPERM: it is, not ours). */
export function alive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (e) {
		return (e as NodeJS.ErrnoException).code === "EPERM";
	}
}

/** Whether a live process waits on the ask: it will act on the answer (a pi tool in confirmVia). */
export function waitedOn(askId: string): boolean {
	const dir = askOwnersDir();
	if (!existsSync(dir)) return false;
	return readdirSync(dir).some((f) => f.startsWith(`${askId}.`) && /^\d+$/.test(f.slice(askId.length + 1)) && alive(Number(f.slice(askId.length + 1))));
}

function sourcesSince(): string | undefined {
	const file = sourcesSinceFile();
	return existsSync(file) ? readFileSync(file, "utf8").trim() || undefined : undefined;
}

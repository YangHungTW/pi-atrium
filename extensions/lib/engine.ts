/**
 * The engine interface (docs/engine-protocol.md, protocol 1): what atrium, or any other front end,
 * reads from pi-atrium. Shared by bin/pi-atrium (JSON) and /status / board view=attention (text),
 * so the two can never disagree on what waits for the person.
 *
 * Read-only: nothing here writes the board, starts an agent or calls a PR platform.
 * No pi imports: bin/pi-atrium runs it with plain node.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
	awaitingPerson,
	awaitingPrs,
	type AwaitingPr,
	isOpen,
	overdueExperiment,
	type PrInfo,
	type Requirement,
	readReq,
	type Spec,
	STATUS_LABEL,
	type Status,
} from "./board-store.ts";
import { config } from "./config.ts";
import { lastSeq, type StoredEvent } from "./events.ts";

export const PROTOCOL = 1;
export const PROTOCOLS = [PROTOCOL] as const;
/** Subcommands this engine implements (dispatch and decide are drafts). */
export const CAPABILITIES = ["status", "board", "req", "events"] as const;

// --- output shapes (docs/engine.schema.json) --------------------------------------------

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
	stagesDone: Record<string, { at: string; by: string; note?: string }>;
	spec: Spec | null;
	prs: Record<string, PrInfo>;
	verified: Record<string, string>;
	awaiting: string[];
	evidence: { at: string; commit: string; gate: boolean; reqChecks?: { passed: number; total: number } } | null;
	killed: { at: string; reason: string } | null;
	rework: number;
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

export interface EngineStatus {
	protocol: typeof PROTOCOL;
	generatedAt: string;
	/** Follow `events --since-seq <eventsSeq>` from here on. */
	eventsSeq: number;
	awaiting: { count: number; limit: number | null; items: AwaitingPr[] };
	attention: Attention[];
	requirements: EngineRequirement[];
}

// --- queries --------------------------------------------------------------------------

export function engineInfo() {
	return { protocol: PROTOCOL, engine: "pi-atrium", version: packageVersion(), protocols: [...PROTOCOLS], capabilities: [...CAPABILITIES] };
}

/** What waits for the person (awaiting PRs, attention) and the board. `all` adds closed requirements to `requirements` only. */
/**
 * eventsSeq: the last event seq. Read it before listing the board (bin/pi-atrium does): a reader that
 * follows events from it may then see a change the status already shows, but never misses one.
 */
export function engineStatus(reqs: Requirement[], { all = false, eventsSeq = lastSeq() } = {}): EngineStatus {
	const prs = awaitingPrs(reqs);
	return {
		protocol: PROTOCOL,
		generatedAt: new Date().toISOString(),
		eventsSeq,
		awaiting: { count: prs.length, limit: config().backpressure.maxAwaiting, items: prs },
		attention: attention(reqs),
		requirements: (all ? reqs : reqs.filter(isOpen)).map(toEngineRequirement),
	};
}

export function engineBoard(reqs: Requirement[], { all = false } = {}) {
	return { protocol: PROTOCOL, generatedAt: new Date().toISOString(), requirements: (all ? reqs : reqs.filter(isOpen)).map(toEngineRequirement) };
}

/** undefined when there is no such requirement. */
export function engineReq(project: string, id: string) {
	const r = readReq(project, id);
	if (!r) return undefined;
	return { protocol: PROTOCOL, requirement: toEngineRequirement(r), history: r.history.map((h) => ({ ts: h.ts, status: h.status, note: h.note, by: h.by })) };
}

/** What waits for the person, most urgent first: verification is the bottleneck. Only kinds with items. */
export function attention(reqs: Requirement[]): Attention[] {
	const open = reqs.filter(isOpen);
	const item = (r: Requirement, detail: string): AttentionItem => ({ project: r.project, id: r.id, title: r.title, detail });
	const all: Attention[] = [
		{
			kind: "verify",
			items: open.filter((r) => awaitingPerson(r).length).map((r) => item(r, awaitingPerson(r).map((e) => `${e} ${r.prs[e]!.url}`).join("、"))),
		},
		{
			kind: "overdue_experiment",
			items: open.filter((r) => overdueExperiment(r) !== undefined).map((r) => item(r, `過期 ${overdueExperiment(r)} 天，指標：${r.spec!.metric}`)),
		},
		{ kind: "accept", items: open.filter((r) => r.status === "delivered").map((r) => item(r, `${r.worktree}/RESULT.md`)) },
		{ kind: "approve", items: open.filter((r) => r.stage?.type === "approve").map((r) => item(r, r.stage!.name)) },
		{
			kind: "plan_review",
			items: open.filter((r) => r.status === "plan_review" && r.stage?.type !== "approve").map((r) => item(r, r.spec?.goal ?? "")),
		},
		{ kind: "blocked", items: open.filter((r) => r.status === "blocked").map((r) => item(r, r.history.at(-1)?.note ?? "")) },
	];
	return all.filter((a) => a.items.length);
}

// --- text for /status and board view=attention ------------------------------------------

const ATTENTION_LABEL: Record<AttentionKind, string> = {
	verify: "等你驗證的 PR",
	overdue_experiment: "已過殺掉日期的實驗",
	accept: "等你確認收下的任務",
	approve: "等你核准的關卡",
	plan_review: "計畫待你確認",
	blocked: "卡住，需要你決定",
};

/** The first line is always the number of PRs waiting for verification, 0 included. */
export function renderAttention(s: Pick<EngineStatus, "awaiting" | "attention">): string {
	const lines = s.attention.map(({ kind, items }) => {
		// tasks waiting for acceptance have no project worth showing
		const line = (i: AttentionItem) => `${kind === "accept" ? "" : `[${i.project}] `}${i.id}　${i.title}${i.detail ? `：${i.detail}` : ""}`;
		return `■ ${ATTENTION_LABEL[kind]}（${items.length}）\n${items.map((i) => `  • ${line(i)}`).join("\n")}`;
	});
	return `等你驗證：${s.awaiting.count}\n${lines.length ? lines.join("\n") : "目前沒有在等你的事。"}`;
}

// --- events ---------------------------------------------------------------------------

export interface EngineEvent {
	protocol: typeof PROTOCOL;
	seq: number;
	ts: string;
	type: string;
	project?: string;
	id?: string;
	[field: string]: unknown;
}

/** An events.jsonl line as the protocol shows it. */
export function toEngineEvent(e: StoredEvent): EngineEvent {
	return { protocol: PROTOCOL, ...e };
}

// --- normalizing ----------------------------------------------------------------------

/** The board file as the protocol shows it: every field present, internal ones left out. */
export function toEngineRequirement(r: Requirement): EngineRequirement {
	return {
		project: r.project,
		id: r.id,
		kind: r.type === "task" ? "task" : "requirement",
		title: r.title,
		status: r.status,
		statusLabel: STATUS_LABEL[r.status],
		open: isOpen(r),
		branch: r.branch,
		worktree: r.worktree ?? null,
		projectPath: r.projectPath,
		owner: r.owner ?? null,
		created: r.created,
		updated: r.updated,
		stage: r.stage ? { id: r.stage.id, name: r.stage.name, type: r.stage.type, who: r.stage.who } : null,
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
	};
}

function packageVersion(): string {
	try {
		const pkg = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "package.json");
		return String((JSON.parse(readFileSync(pkg, "utf8")) as { version?: unknown }).version ?? "unknown");
	} catch {
		return "unknown";
	}
}

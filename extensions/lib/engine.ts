/**
 * The engine interface (docs/engine-protocol.md, protocol 1): what atrium, or any other front end,
 * reads from pi-atrium. Shared by bin/pi-atrium (JSON) and /status / board view=attention (text),
 * so the two can never disagree on what waits for the person.
 *
 * Read-only: nothing here writes the board, starts an agent or calls a PR platform.
 * No pi imports: bin/pi-atrium runs it with plain node.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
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
import { clock } from "./common.ts";
import { config } from "./config.ts";
import { lastSeq, type StoredEvent } from "./events.ts";
import { STAGE_TYPES, stageName } from "./flow.ts";
import { projectFlowSync } from "./project.ts";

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
}

export interface EngineStage {
	id: string;
	/** The stage type: one of engine info's stageKinds. */
	kind: string;
	name: string;
	index: number;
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
	return {
		protocol: PROTOCOL,
		engine: "pi-atrium",
		version: packageVersion(),
		commit: commit(),
		protocols: [...PROTOCOLS],
		capabilities: [...CAPABILITIES],
		stageKinds: [...STAGE_TYPES],
		pi: { version: piVersion() },
	};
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
		generatedAt: clock().toISOString(),
		eventsSeq,
		awaiting: { count: prs.length, limit: config().backpressure.maxAwaiting, items: prs },
		attention: attention(reqs),
		requirements: (all ? reqs : reqs.filter(isOpen)).map(toEngineRequirement),
	};
}

export function engineBoard(reqs: Requirement[], { all = false } = {}) {
	return { protocol: PROTOCOL, generatedAt: clock().toISOString(), requirements: (all ? reqs : reqs.filter(isOpen)).map(toEngineRequirement) };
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

/** The requirement's flow: its own snapshot, else the project's settings (older requirements); none for tasks. */
function flowOf(r: Requirement): EngineStage[] {
	if (r.type === "task") return [];
	const flow = r.flow ?? projectFlowSync(r.projectPath)?.map((s) => ({ id: s.id, kind: s.type, name: stageName(s) })) ?? [];
	return flow.map((s, index) => ({ id: s.id, kind: s.kind, name: s.name, index }));
}

/**
 * Where the requirement is in its flow. null in two cases: there is no flow (tasks), or its current
 * stage is not in the flow (an older requirement without a snapshot, whose project's flow changed since).
 */
function stageIndex(r: Requirement, stages: EngineStage[]): number | null {
	if (!stages.length) return null;
	if (r.stage) {
		const i = stages.findIndex((s) => s.id === r.stage!.id);
		return i < 0 ? null : i;
	}
	// not pointed yet, or finished: the first stage not done
	const i = stages.findIndex((s) => !r.stages?.[s.id]);
	return i < 0 ? stages.length : i;
}

/** The board file as the protocol shows it: every field present, internal ones left out. */
export function toEngineRequirement(r: Requirement): EngineRequirement {
	const stages = flowOf(r);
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
	};
}

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** The pi-atrium commit: COMMIT (written by install.sh), else git in a checkout, else null. */
function commit(): string | null {
	try {
		const c = readFileSync(join(ROOT, "COMMIT"), "utf8").trim();
		if (/^[0-9a-f]{7,64}$/.test(c)) return c;
	} catch {
		// not installed by install.sh
	}
	if (!existsSync(join(ROOT, ".git"))) return null; // never a repository around the install folder
	try {
		const c = execFileSync("git", ["-C", ROOT, "rev-parse", "HEAD"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 5000 }).trim();
		return /^[0-9a-f]{7,64}$/.test(c) ? c : null;
	} catch {
		return null;
	}
}

/**
 * The version of pi the launchers run (PI_ATRIUM_PI_BIN, else pi on PATH): from its package.json
 * when it is the pi package, else what `<pi> --version` prints; null when neither works.
 */
function piVersion(): string | null {
	const bin = process.env.PI_ATRIUM_PI_BIN || "pi";
	const found = bin.includes("/") ? bin : (process.env.PATH ?? "").split(delimiter).map((d) => join(d, bin)).find((p) => existsSync(p));
	if (!found) return null;
	try {
		let dir = dirname(realpathSync(found));
		for (let i = 0; i < 6; i++, dir = dirname(dir)) {
			const pkg = join(dir, "package.json");
			if (!existsSync(pkg)) continue;
			const p = JSON.parse(readFileSync(pkg, "utf8")) as { name?: unknown; version?: unknown };
			if (typeof p.name === "string" && p.name.endsWith("/pi-coding-agent") && typeof p.version === "string") return p.version;
			break; // another package: ask the binary
		}
	} catch {
		// unreadable: ask the binary
	}
	try {
		const out = execFileSync(found, ["--version"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 5000 });
		return /\d+\.\d+\.\d+[\w.+-]*/.exec(out)?.[0] ?? null;
	} catch {
		return null;
	}
}

function packageVersion(): string {
	try {
		const pkg = join(ROOT, "package.json");
		return String((JSON.parse(readFileSync(pkg, "utf8")) as { version?: unknown }).version ?? "unknown");
	} catch {
		return "unknown";
	}
}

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
	type Attention,
	type AttentionItem,
	type AttentionKind,
	attention as attentionAt,
	type EngineRequirement,
	type OnHoldItem,
	onHold as onHoldAt,
	toEngineRequirement as toEngineRequirementWith,
} from "../../packages/provenflow/src/flow/view.ts";
import { openAsks, PERMISSION, permissionText, placeOf, type QuestionItem, questionItem, unsourcedAnswers } from "./ask-view.ts";
import { awaitingPrs, type AwaitingPr, daysUntil, isOpen, type Requirement, readReq } from "./board-store.ts";
import { clock, QUICK_CMD_MS } from "./common.ts";
import { config, managerEnabled } from "./config.ts";
import { lastSeq, type StoredEvent } from "./events.ts";
import { paired, storedFingerprint } from "./engine-auth.ts";
import { STAGE_TYPES, stageName } from "./flow.ts";
import { say } from "./flow-text.ts";
import { projectFlowSync } from "./project.ts";

export const PROTOCOL = 1;
export const PROTOCOLS = [PROTOCOL] as const;
/** Subcommands this engine implements and anyone may run (report is not implemented: unsupported). */
export const CAPABILITIES = ["status", "board", "req", "events"] as const;
/** The write subcommands (lib/engine-write.ts): listed only once the office is paired (engine pair). */
export const WRITE_CAPABILITIES = ["answer", "decide", "dispatch"] as const;

// --- output shapes (docs/engine.schema.json) --------------------------------------------
// A requirement as the protocol shows it, and what waits for the person, come from the shared core
// (packages/provenflow/src/flow/view.ts); the host adds the board, the project settings, the clock and the words.

export type { AttentionItem, EngineRequirement, EngineStage } from "../../packages/provenflow/src/flow/view.ts";
export type { QuestionItem } from "./ask-view.ts";

/** The core's kinds, and question: an ask in the flow store waiting for the person's answer. */
export type EngineAttentionKind = AttentionKind | "question";
export interface EngineAttention {
	kind: EngineAttentionKind;
	items: AttentionItem[];
}

export interface EngineStatus {
	protocol: typeof PROTOCOL;
	generatedAt: string;
	/** Follow `events --since-seq <eventsSeq>` from here on. */
	eventsSeq: number;
	/** count: items.length, the PRs and the questions; limit: the backpressure limit, which counts the PRs only. */
	awaiting: { count: number; limit: number | null; items: (AwaitingPr | QuestionItem)[] };
	attention: EngineAttention[];
	/** Blocked only because they wait for another requirement: nothing for the person to do (not in attention). Absent when there are none. */
	onHold?: OnHoldItem[];
	requirements: EngineRequirement[];
}

// --- queries --------------------------------------------------------------------------

export function engineInfo() {
	const stored = storedFingerprint();
	return {
		protocol: PROTOCOL,
		engine: "pi-atrium",
		version: packageVersion(),
		commit: commit(),
		protocols: [...PROTOCOLS],
		capabilities: [...CAPABILITIES, ...(paired() ? WRITE_CAPABILITIES : [])],
		/** Whether atrium's token is paired (engine pair). */
		paired: paired(),
		/** The hash file's first 8 hex (= sha256(token)'s): atrium compares it with its own token's. null: none to give. */
		fingerprint: stored.fingerprint,
		/** Why there is no fingerprint although there is a hash file (symlink, nlink, mode, owner...); null otherwise. */
		fingerprintProblem: stored.problem,
		stageKinds: [...STAGE_TYPES],
		pi: { version: piVersion() },
	};
}

/**
 * What waits for the person (awaiting PRs, attention) and the board. `all` adds closed requirements to `requirements` only.
 * eventsSeq: the last event seq. Read it before listing the board (bin/pi-atrium does): a reader that
 * follows events from it may then see a change the status already shows, but never misses one.
 */
export function engineStatus(reqs: Requirement[], { all = false, eventsSeq = lastSeq() } = {}): EngineStatus {
	const items = [...awaitingPrs(reqs), ...asksNow().map(questionItem)];
	const held = onHoldAt(reqs, say);
	return {
		protocol: PROTOCOL,
		generatedAt: clock().toISOString(),
		eventsSeq,
		awaiting: { count: items.length, limit: config().backpressure.maxAwaiting, items },
		attention: attention(reqs),
		...(held.length ? { onHold: held } : {}),
		requirements: (all ? reqs : reqs.filter(isOpen)).map(toEngineRequirement),
	};
}

/** engineStatus's awaiting and attention alone, without each requirement's stages: for a view refreshed often (role-views.ts). */
export function engineWaiting(reqs: Requirement[]): Pick<EngineStatus, "awaiting" | "attention"> {
	const items = [...awaitingPrs(reqs), ...asksNow().map(questionItem)];
	return { awaiting: { count: items.length, limit: config().backpressure.maxAwaiting, items }, attention: attention(reqs) };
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

/**
 * What waits for the person, most urgent first: verification is the bottleneck, then the questions (open
 * asks). Only kinds with items. blocked lists what needs the person (a decision, a permission, an unknown reason,
 * a dependency that will never come), not what only waits for another requirement (status.onHold); it also
 * lists the answers by the person with no source (ask-view.ts).
 */
export function attention(reqs: Requirement[]): EngineAttention[] {
	const now = clock();
	const out: EngineAttention[] = attentionAt(reqs, (date) => daysUntil(date, now), say);
	const questions = asksNow().map((a): AttentionItem => ({ ...placeOf(a.subject), title: a.title, detail: (a.detail ?? "").split("\n")[0]! }));
	if (questions.length) out.splice(out[0]?.kind === "verify" ? 1 : 0, 0, { kind: "question", items: questions });
	const unsourced = unsourcedNow().map(
		(a): AttentionItem => ({ ...placeOf(a.subject), title: a.title, detail: `來源不明的回答：${a.choice ?? "（沒有選項）"}（${a.askId}，${a.at}）` }),
	);
	if (unsourced.length) {
		const blocked = out.find((x) => x.kind === "blocked");
		if (blocked) blocked.items.push(...unsourced);
		else out.push({ kind: "blocked", items: unsourced });
	}
	return out;
}

/** The flow store cannot be read: no asks (it is a record, not a gate; ask-bridge.ts logs its failures). */
function asksNow() {
	try {
		return openAsks();
	} catch {
		return [];
	}
}
function unsourcedNow() {
	try {
		return unsourcedAnswers();
	} catch {
		return [];
	}
}

// --- text for /status and board view=attention ------------------------------------------

export const ATTENTION_LABEL: Record<EngineAttentionKind, string> = {
	verify: "等你驗證的 PR",
	question: "等你回答的確認",
	overdue_experiment: "已過殺掉日期的實驗",
	accept: "等你確認收下的任務",
	approve: "等你核准的關卡",
	plan_review: "計畫待你確認",
	blocked: "卡住，需要你決定",
};

const ON_HOLD_LABEL = "在等其他需求，不需要你處理";

/**
 * The first line is always the number of PRs waiting for verification, 0 included (the questions are listed below it).
 * The open permission asks come right after it, before everything else, each with its whole detail (agent,
 * terminal, rule, command): an agent stands still until the person answers in that terminal. They are left
 * out of the questions below.
 * After what waits for the person, its own group: requirements that only wait for another one (onHold).
 */
export function renderAttention(s: Pick<EngineStatus, "awaiting" | "attention" | "onHold">): string {
	const perms = s.awaiting.items.filter((i): i is QuestionItem => i.kind === "question" && i.confirmKind === PERMISSION);
	const isPerm = (i: AttentionItem) => perms.some((p) => p.project === i.project && p.id === i.id && p.title === i.title);
	const groups = s.attention.map((g) => (g.kind === "question" ? { ...g, items: g.items.filter((i) => !isPerm(i)) } : g)).filter((g) => g.items.length);
	const lines = groups.map(({ kind, items }) => {
		// tasks waiting for acceptance have no project worth showing
		const line = (i: AttentionItem) => `${kind === "accept" ? "" : `[${i.project}] `}${i.id}　${i.title}${i.detail ? `：${i.detail}` : ""}`;
		return `■ ${ATTENTION_LABEL[kind]}（${items.length}）\n${items.map((i) => `  • ${line(i)}`).join("\n")}`;
	});
	if (perms.length) {
		const each = perms.map((p) => `  • ${permissionText({ ...p, ...(p.question.detail !== undefined ? { detail: p.question.detail } : {}) })}`);
		// /asks is the dispatcher's, with the manager on (extensions/asks.ts): named only where it can be typed
		lines.unshift(`■ 等你核准的權限，請${managerEnabled() ? "在總管輸入 /asks 回答，或" : ""}到該終端按同意或拒絕（${perms.length}）\n${each.join("\n")}`);
	}
	const held = s.onHold?.length
		? `\n■ ${ON_HOLD_LABEL}（${s.onHold.length}）\n${s.onHold.map((i) => `  • [${i.project}] ${i.id}　${i.title}：${i.detail}`).join("\n")}`
		: "";
	return `等你驗證：${s.awaiting.items.filter((i) => i.kind === "verify").length}\n${lines.length ? lines.join("\n") : "目前沒有在等你的事。"}${held}`;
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

/**
 * The board file as the protocol shows it: every field present, internal ones left out. Older
 * requirements without a flow snapshot get the flow of the project's settings.
 */
export function toEngineRequirement(r: Requirement): EngineRequirement {
	return toEngineRequirementWith(
		r,
		() => projectFlowSync(r.projectPath)?.map((s) => ({ id: s.id, kind: s.type, name: stageName(s) })),
		say,
		(id) => readReq(r.project, id),
	);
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
		const c = execFileSync("git", ["-C", ROOT, "rev-parse", "HEAD"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: QUICK_CMD_MS }).trim();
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
		const out = execFileSync(found, ["--version"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: QUICK_CMD_MS });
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

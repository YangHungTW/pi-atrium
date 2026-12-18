/**
 * Requirement board storage: ~/.pi/board/<project>/<requirement id>.json
 * Shared by board.ts (tools), gate.ts (evidence) and metrics.ts.
 * A blocked requirement keeps why (`blocked`: reason, terminal or waitsOn; lib/blocked.ts) until it moves on.
 *
 * Every write also records what changed (status, stage, PRs, the waiting count) as events in
 * <STATE>/events.jsonl (lib/events.ts), which `pi-atrium events` streams (docs/engine-protocol.md).
 */
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	awaitingChanged,
	awaitingPrs,
	overdueExperiment as overdueExperimentAt,
	reqEvents as reqEventsWith,
} from "../../packages/provenflow/src/flow/board.ts";
import { type BlockedOn, blockedOn, type Requirement as CoreRequirement, isOpen, type Status } from "../../packages/provenflow/src/flow/requirement.ts";
import { appendLedger, BOARD_DIR, clock, getRole, type Role } from "./common.ts";
import { openAsks } from "./ask-view.ts";
import { config } from "./config.ts";
import type { PlanApproval, PlanReview } from "./confirm-policy.ts";
import type { Acceptance } from "./acceptance.ts";
import type { WorkerTier } from "./worker-tier.ts";
import { appendEvents, type NewEvent } from "./events.ts";
import { STATUS_LABEL, say } from "./flow-text.ts";

// The requirement and what a write means live in the shared core (packages/provenflow/src/flow/);
// the host keeps the files, the clock and its time zone, the backpressure setting and the words.
export {
	BLOCK_REASONS,
	type Blocked,
	CLOSED,
	type Evidence,
	ID_RE,
	isOpen,
	type PrInfo,
	type Spec,
	STATUSES,
	type Status,
} from "../../packages/provenflow/src/flow/requirement.ts";
export { type AwaitingPr, awaitingPerson, awaitingPrs } from "../../packages/provenflow/src/flow/board.ts";
export { STATUS_LABEL } from "./flow-text.ts";

/** A requirement on pi-atrium's board: the core's, with pi-atrium's roles in its history. */
export interface Requirement extends CoreRequirement {
	history: { ts: string; status: Status; note: string; by: Role }[];
	/** Set when the person approved the plan and a confirm setting uses it (lib/confirm-policy.ts). */
	plan?: PlanApproval;
	/** The gate and check commands listed in the last plan report (confirm.gateCmdsWithPlan). */
	planReview?: PlanReview;
	/** The check before the first worker started (lib/gate-core.ts runPreflight): passed, failed, or waived on the person's word. */
	preflight?: { at: string; commit: string; pass: boolean; failed: string[]; waived?: string };
	/** The last acceptance report (verify_report, lib/acceptance.ts). */
	acceptance?: Acceptance;
	/** Failed acceptance rounds in a row (0 after a pass). */
	acceptanceFails?: number;
	/** When verifier_start last started or messaged the verifier (for the watch). */
	verifyStarted?: string;
	/** The model tier worker_start last started the worker on (lib/worker-tier.ts). */
	workerTier?: WorkerTier;
	/**
	 * How many times this file was written (writeReq). readReq always sets it (files from before it: 0), and
	 * writeReq checks it: a write over a newer copy than the one read is refused (BoardConflict), not lost. An
	 * object that was never read (no rev at all: a new requirement, or one put together whole) is written as is.
	 */
	rev?: number;
}

/**
 * writeReq refused: the file changed since `r` was read (another pi process, or another tool call of this one,
 * wrote it in between). Nothing was written; read the requirement again and redo the change.
 */
export class BoardConflict extends Error {
	readonly project: string;
	readonly id: string;
	readonly read: number;
	readonly now: number;
	constructor(project: string, id: string, read: number, now: number) {
		super(`看板上的 ${project}/${id} 在你讀取之後被改過了（讀到第 ${read} 版，現在是第 ${now} 版），這次沒有寫入。請重新讀取需求，再做一次這個動作。`);
		this.name = "BoardConflict";
		this.project = project;
		this.id = id;
		this.read = read;
		this.now = now;
	}
}

function reqFile(project: string, id: string): string {
	return join(BOARD_DIR, project, `${id}.json`);
}

export function readReq(project: string, id: string): Requirement | undefined {
	try {
		const r = JSON.parse(readFileSync(reqFile(project, id), "utf8")) as Requirement;
		r.rev ??= 0; // read from the file: writeReq checks against it
		r.prs ??= {};
		r.verified ??= {};
		r.history ??= [];
		return r;
	} catch {
		return undefined;
	}
}

/**
 * The project owner working on `r` is its owner now (it took over from one that ended): its herdr terminal
 * becomes r.owner, so what is meant for the owner (verify_report) reaches this one. Only for the owner role in
 * herdr and an open project requirement: without HC_TERMINAL_ID nothing changes. Call it once the tool's checks
 * passed. True when it changed; saved then unless `save` is false (the caller writes `r` right after).
 */
export function claimOwner(r: Requirement, save = true): boolean {
	const me = process.env.HC_TERMINAL_ID;
	if (getRole() !== "owner" || !me || r.type === "task" || !isOpen(r) || r.owner === me) return false;
	appendLedger({ type: "owner-handover", project: r.project, id: r.id, from: r.owner ?? null, to: me });
	r.owner = me;
	if (save) writeReq(r);
	return true;
}

/**
 * Writes `r` over its file, under `<file>.lock`, as a whole (a temporary file renamed into place, so a reader
 * never sees half of it). Refused with BoardConflict when the file is newer than the copy `r` was read from
 * (its `rev`): several pi processes (the owner, the dispatcher, the watchers) write the same requirement, and
 * a write from a stale copy used to drop what the other one wrote. An object with no rev was never read: it is
 * written as is, over whatever is there. On success r.rev is the new revision, so the same object can be
 * written again.
 */
export function writeReq(r: Requirement): void {
	const file = reqFile(r.project, r.id);
	mkdirSync(join(BOARD_DIR, r.project), { recursive: true, mode: 0o700 });
	withFileLock(file, () => {
		const before = readReq(r.project, r.id);
		const now = before?.rev ?? 0;
		if (before && r.rev !== undefined && now !== r.rev) throw new BoardConflict(r.project, r.id, r.rev, now);
		// the reason belongs to the blocked status: whatever moves the requirement on clears it
		if (r.status !== "blocked") delete r.blocked;
		const next = { ...r, rev: now + 1 };
		const tmp = `${file}.tmp-${process.pid}`;
		writeFileSync(tmp, JSON.stringify(next, null, 2), { mode: 0o600 });
		renameSync(tmp, file);
		r.rev = next.rev;
		appendEvents(reqEvents(before, r, awaitingChanged(before, r) ? awaitingNow().count : undefined));
	});
}

/**
 * Runs `fn` holding `<file>.lock` (made with O_EXCL; one left over 10 s ago by a process that died is taken
 * over). fn is synchronous, so the lock is never held across an await. Throws when it cannot be had in ~2 s.
 */
function withFileLock<T>(file: string, fn: () => T): T {
	const lock = `${file}.lock`;
	for (let i = 0; i < 100; i++) {
		try {
			closeSync(openSync(lock, "wx", 0o600));
		} catch (e) {
			if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
			try {
				if (clockFree() - statSync(lock).mtimeMs > 10_000) unlinkSync(lock);
			} catch {}
			Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
			continue;
		}
		try {
			return fn();
		} finally {
			try {
				unlinkSync(lock);
			} catch {}
		}
	}
	throw new Error(`拿不到看板檔案的鎖（${lock}），這次沒有寫入。稍後再試。`);
}

/** The real time, for a lock's age (clock() can be set by tests to a fixed day). */
const clockFree = (): number => Date.now();

/**
 * What awaiting.changed and status.awaiting count: the PRs waiting for verification and the open asks
 * (lib/ask-view.ts). The limit (backpressure) is about the PRs only: see awaitingReminder.
 */
export function awaitingNow(openAskCount = openAskCountNow()): { count: number; limit: number | null } {
	return { count: awaitingPrs(listReqs()).length + openAskCount, limit: config().backpressure.maxAwaiting };
}

/** The flow store cannot be read: no asks counted (it is a record, not a gate; ask-bridge.ts logs its failures). */
function openAskCountNow(): number {
	try {
		return openAsks().length;
	} catch {
		return 0;
	}
}

/**
 * The events one write makes, in this order: req.created, req.status, req.stage, pr.opened (each),
 * pr.verified (each), awaiting.changed (when `awaiting`, the new board-wide count, is given: awaitingNow).
 */
export function reqEvents(before: Requirement | undefined, after: Requirement, awaiting?: number): NewEvent[] {
	return reqEventsWith(before, after, awaiting === undefined ? undefined : { count: awaiting, limit: config().backpressure.maxAwaiting });
}

export function listReqs(project?: string): Requirement[] {
	if (!existsSync(BOARD_DIR)) return [];
	const projects = project ? [project] : readdirSync(BOARD_DIR).filter((p) => statSync(join(BOARD_DIR, p)).isDirectory());
	const out: Requirement[] = [];
	for (const p of projects) {
		const dir = join(BOARD_DIR, p);
		if (!existsSync(dir)) continue;
		for (const f of readdirSync(dir).filter((f) => f.endsWith(".json"))) {
			const r = readReq(p, f.slice(0, -5));
			if (r) out.push(r);
		}
	}
	return out.sort((a, b) => b.updated.localeCompare(a.updated));
}

/** "目前有 N 個 PR 等你驗證：…" once N reaches remindAt; "" below it. */
export function awaitingReminder(reqs: Requirement[], remindAt: number): string {
	const prs = awaitingPrs(reqs);
	if (prs.length < remindAt) return "";
	return `目前有 ${prs.length} 個 PR 等你驗證：${prs.map((p) => `[${p.project}] ${p.id} ${p.env}`).join("、")}`;
}

/**
 * Whole days from `now` to the end of `date` (YYYY-MM-DD), negative once it has passed.
 * The end of the day is in the local time zone, as pi-atrium has always counted it: the host's
 * calendar, so it stays here and the core gets the count (overdueExperiment, engine attention).
 */
export function daysUntil(date: string, now = clock()): number {
	const end = Date.parse(`${date}T23:59:59`);
	return Math.ceil((end - now.getTime()) / 86_400_000);
}

export function overdueExperiment(r: Requirement, now = clock()): number | undefined {
	return overdueExperimentAt(r, (date) => daysUntil(date, now));
}

/** What a blocked requirement waits on (the one it depends on is read from the board); undefined when not blocked. */
export function blockedNow(r: Requirement): BlockedOn | undefined {
	return blockedOn(r, (id) => readReq(r.project, id));
}

/** The status as people read it: its label, and for a blocked requirement with a reason, whom it waits on. */
export function statusText(r: Requirement): string {
	const b = r.blocked ? blockedNow(r) : undefined;
	return b ? say({ code: "status.blocked", ...b }) : STATUS_LABEL[r.status];
}

export function stageText(r: Requirement): string {
	let t = statusText(r);
	if (r.status === "in_pr") {
		const parts: string[] = [];
		for (const env of Object.keys(r.prs)) parts.push(r.verified[env] ? `${env} 已驗證` : `${env} PR 已開，等你驗證`);
		t = parts.join("，") || t;
	}
	if (r.spec?.kind === "experiment" && r.spec.killBy && isOpen(r)) {
		const d = daysUntil(r.spec.killBy);
		t += d < 0 ? `　⚠ 已過殺掉日期 ${-d} 天（${r.spec.killBy}）` : `　實驗，${r.spec.killBy} 前決定留或殺`;
	}
	if (r.stage && isOpen(r) && r.type !== "task") t += `　關卡：${r.stage.name}${r.stage.who === "person" ? "（等你）" : ""}`;
	if (r.status === "killed" && r.killed) t += `：${r.killed.reason}`;
	return t;
}

/** Where a requirement's work is, for the person: its worktree and branch, or the branch until it has one. */
export function whereText(r: Requirement): string {
	if (r.type === "task") return "";
	if (r.worktree) return `worktree：${r.worktree}（${r.branch}）`;
	return r.branch ? `分支：${r.branch}` : "";
}

/** The worktree line for a report to the dispatcher: only once the requirement has one. */
export function worktreeNote(r: Requirement): string {
	return r.type !== "task" && r.worktree ? `\n${whereText(r)}` : "";
}

export function renderBoard(reqs: Requirement[]): string {
	if (!reqs.length) return "看板上沒有需求。";
	return reqs
		.map((r) => {
			const prs =
				r.type === "task"
					? `資料夾：${r.worktree ?? r.projectPath}`
					: Object.entries(r.prs)
							.map(([env, p]) => `${env}: ${p.url}`)
							.join("　");
			const ev = r.evidence
				? `\n  證據：${r.evidence.gate ? "閘門過" : "閘門沒過"}${
						r.evidence.reqChecks ? `，需求檢查 ${r.evidence.reqChecks.passed}/${r.evidence.reqChecks.total}` : ""
					} @ ${r.evidence.commit.slice(0, 8)}`
				: "";
			const where = whereText(r);
			return `• [${r.type === "task" ? "任務" : r.project}] ${r.id}　${r.title}\n  ${stageText(r)}　（${r.updated.slice(0, 16).replace("T", " ")}）${where ? `\n  ${where}` : ""}${prs ? `\n  ${prs}` : ""}${ev}`;
		})
		.join("\n");
}

/**
 * What the last check run proved, kept on the requirement (and shown in PRs and on the board): the commit, and
 * which gate and check commands ran there (their hashes), on a clean tree or not. Only a run writes it: a
 * result used again (gate.reused, lib/gate-core.ts) leaves the evidence of the run it came from as it is.
 */
export function recordEvidence(
	r: Requirement,
	dir: string,
	gate: { gatePass: boolean; commit: string; reqChecks?: { passed: number; total: number }; gateHash?: string; checksHash?: string; clean?: boolean; reused?: { at: string } },
): void {
	if (!gate.commit || gate.reused) return;
	r.evidence = {
		at: clock().toISOString(),
		commit: gate.commit,
		dir,
		gate: gate.gatePass,
		...(gate.reqChecks ? { reqChecks: gate.reqChecks } : {}),
		...(gate.gateHash ? { gateHash: gate.gateHash } : {}),
		...(gate.checksHash ? { checksHash: gate.checksHash } : {}),
		clean: gate.clean === true,
	};
	writeReq(r);
}

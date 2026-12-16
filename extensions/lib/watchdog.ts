/**
 * The dispatcher's watch on requirements being worked on (board.ts runs it once a minute).
 *
 * An owner reports with req_update, a worker with `hc send`; neither happens when its pi ends, its
 * terminal is closed or it simply stops. Then nothing reaches the person's window. The watch reports,
 * once each, to the dispatcher's own session:
 *   owner-gone   the requirement is being worked on (planning, implementing, verifying) and the
 *                project owner's herdr terminal is gone
 *   worker-gone  it is implementing, the owner runs, the worker's terminal is gone and the worker left
 *                no .pi-task/SUMMARY.md since the last board change
 *   verifier-gone  it is verifying, the owner runs, verifier_start gave the verifier the requirement at least
 *                watchdog.goneMinutes ago, its terminal (v-<id>) is gone and no acceptance came after that
 *   stalled      it is being worked on and its board has not changed for watchdog.stallMinutes; or it is
 *                blocked only because it waits for another requirement (blocked.reason dependency), that one
 *                is closed, and nothing moved for watchdog.stallMinutes since. While that one is open the
 *                wait is expected and nothing is reported; blocked for a decision or a permission never is
 *                (it waits on the person)
 * A gone terminal counts only watchdog.goneMinutes after the last board change, so a worker that is
 * just being started is not reported. Nothing on the board changes: the dispatcher tells the person
 * and suggests the next step (owner_dispatch, or asking the owner to run worker_start again).
 *
 * What was reported is kept in <STATE>/watchdog.json (key: kind and requirement, value: the board's
 * `updated` then), so a finding is reported again only after the board changed or the problem went
 * away and came back.
 */
import { readFileSync, statSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { agentName, appendLedger, clock, ownerOf, STATE_DIR, TASK_DIR } from "./common.ts";
import { isOpen, type Requirement, STATUS_LABEL } from "./board-store.ts";
import { displayName } from "./agent-names.ts";

export const WATCHDOG_FILE = process.env.PI_ATRIUM_WATCHDOG ?? join(STATE_DIR, "watchdog.json");

/** Statuses in which someone of the office is expected to be working (not the person, not a queue). */
export const WORKING = ["planning", "implementing", "verifying"] as const;

export type FindingKind = "owner-gone" | "worker-gone" | "verifier-gone" | "stalled";

export interface Finding {
	key: string;
	kind: FindingKind;
	project: string;
	id: string;
	/** The board's `updated` when it was found. */
	updated: string;
	text: string;
}

/** A terminal as `hc ls` lists it. */
export interface Terminal {
	name?: string;
	address?: string;
}

export interface WatchOptions {
	stallMinutes: number | null;
	goneMinutes: number;
}

/** kind:project/id → the board's `updated` when it was reported. */
export type WatchState = Record<string, string>;

const keyOf = (kind: FindingKind, r: Requirement) => `${kind}:${r.project}/${r.id}`;

/** "45 分鐘", "2 小時", "3 小時 10 分鐘" */
export function duration(minutes: number): string {
	const m = Math.max(0, Math.floor(minutes));
	if (m < 60) return `${m} 分鐘`;
	const h = Math.floor(m / 60);
	const rest = m % 60;
	return rest ? `${h} 小時 ${rest} 分鐘` : `${h} 小時`;
}

/** Whether the worker wrote .pi-task/SUMMARY.md in the worktree after the board's last change. */
export function workerFinished(r: Requirement): boolean {
	if (!r.worktree) return false;
	try {
		return statSync(join(r.worktree, TASK_DIR, "SUMMARY.md")).mtimeMs >= Date.parse(r.updated);
	} catch {
		return false;
	}
}

/**
 * A requirement blocked on another one (same project) that is closed, with nothing moved since for
 * stallMinutes: its owner was told (lib/blocked.ts) and did not take it up, or never got the message.
 */
function dependencyStall(r: Requirement, reqs: Requirement[], now: Date, opts: WatchOptions): Finding | undefined {
	if (r.type === "task" || r.status !== "blocked" || r.blocked?.reason !== "dependency" || opts.stallMinutes === null) return undefined;
	const dep = reqs.find((x) => x.project === r.project && x.id === r.blocked!.waitsOn);
	if (!dep || isOpen(dep)) return undefined;
	const since = (now.getTime() - Math.max(Date.parse(r.updated), Date.parse(dep.updated))) / 60_000;
	if (!Number.isFinite(since) || since < opts.stallMinutes) return undefined;
	const next = dep.status === "done" ? "可以問問負責人要不要繼續" : "要請使用者決定怎麼處理";
	const text = `[${r.project}] ${r.id}「${r.title}」：在等的 ${dep.id} ${STATUS_LABEL[dep.status]}已經 ${duration(since)}，但它還停在「卡住」沒有動。${next}。`;
	return { key: keyOf("stalled", r), kind: "stalled", project: r.project, id: r.id, updated: r.updated, text };
}

/**
 * What is wrong now, for every open requirement. `terminals`: undefined when `hc ls` could not tell
 * (not in herdr): then only stalls are looked for.
 */
export function findProblems(
	reqs: Requirement[],
	terminals: Terminal[] | undefined,
	now: Date,
	opts: WatchOptions,
	finished: (r: Requirement) => boolean = workerFinished,
): Finding[] {
	const names = new Set((terminals ?? []).map((t) => t.name).filter(Boolean));
	const addresses = new Set((terminals ?? []).map((t) => t.address).filter(Boolean));
	const out: Finding[] = [];
	/** "worker - Mina · add-login（w-add-login）": its display name, then the herdr name to send to. */
	const who = (base: string) => `${displayName(base, reqs)}（${agentName(base)}）`;
	for (const r of reqs) {
		const held = dependencyStall(r, reqs, now, opts);
		if (held) out.push(held);
		if (r.type === "task" || !(WORKING as readonly string[]).includes(r.status)) continue;
		const since = (now.getTime() - Date.parse(r.updated)) / 60_000;
		if (!Number.isFinite(since)) continue;
		const head = `[${r.project}] ${r.id}「${r.title}」`;
		const where = `狀態：${STATUS_LABEL[r.status]}，看板 ${duration(since)}沒有更新`;
		const add = (kind: FindingKind, text: string) => out.push({ key: keyOf(kind, r), kind, project: r.project, id: r.id, updated: r.updated, text });

		let gone = false;
		if (terminals && since >= opts.goneMinutes) {
			const owner = ownerOf(r.project);
			const ownerAlive = names.has(owner) || (!!r.owner && addresses.has(r.owner));
			if (!ownerAlive) {
				gone = true;
				add("owner-gone", `${head}：負責人 ${who(`owner-${r.project}`)}的終端已經不在了（${where}）。沒有人在做，也不會有回報。可以用 owner_dispatch 重新交給負責人接手。`);
			} else if (r.status === "implementing" && r.worktree && !names.has(agentName(`w-${r.id}`)) && !finished(r)) {
				gone = true;
				add(
					"worker-gone",
					`${head}：實作中，但 worker ${who(`w-${r.id}`)}的終端已經不在了，也沒有交出 SUMMARY.md（${where}）。可以請負責人用 worker_start 重新開 worker。`,
				);
			}
		}
		// the verifier: timed from verifier_start (the board's `updated` need not change when it starts)
		if (terminals && !gone && r.status === "verifying" && r.verifyStarted && r.worktree) {
			const vSince = (now.getTime() - Date.parse(r.verifyStarted)) / 60_000;
			const reported = !!r.acceptance && Date.parse(r.acceptance.at) >= Date.parse(r.verifyStarted);
			const name = agentName(`v-${r.id}`);
			if (Number.isFinite(vSince) && vSince >= opts.goneMinutes && !reported && !names.has(name)) {
				gone = true;
				out.push({
					key: keyOf("verifier-gone", r),
					kind: "verifier-gone",
					project: r.project,
					id: r.id,
					updated: r.verifyStarted,
					text: `${head}：驗收中，但驗收員 ${who(`v-${r.id}`)}的終端已經不在了，也沒有回報驗收結果（${duration(vSince)}前派出）。可以請負責人用 verifier_start 重新開驗收員。`,
				});
			}
		}
		if (!gone && opts.stallMinutes !== null && since >= opts.stallMinutes) {
			add("stalled", `${head}：已經 ${duration(since)}沒有進度（狀態：${STATUS_LABEL[r.status]}），負責人沒有回報。可能卡住了，可以問問負責人。`);
		}
	}
	return out;
}

/**
 * The findings to report now and the state to keep. A finding is new when its key was not reported
 * for this board `updated`. Keys of problems that went away are dropped (a gone-terminal key only when
 * the terminals were known: an `hc ls` that failed proves nothing).
 */
export function newFindings(found: Finding[], state: WatchState, terminalsKnown: boolean): { report: Finding[]; state: WatchState } {
	const next: WatchState = {};
	const report: Finding[] = [];
	for (const f of found) {
		if (state[f.key] !== f.updated) report.push(f);
		next[f.key] = f.updated;
	}
	if (!terminalsKnown) {
		for (const [k, v] of Object.entries(state)) if (!(k in next) && !k.startsWith("stalled:")) next[k] = v;
	}
	return { report, state: next };
}

/** The findings as one message for the dispatcher's own session; "" when there are none. */
export function watchdogMessage(report: Finding[]): string {
	if (!report.length) return "";
	return [
		`<atrium-watchdog count="${report.length}">`,
		"看門狗發現這些需求可能停住了，負責人沒有回報。請轉告使用者，並說可以怎麼處理：",
		...report.map((f) => `- ${f.text}`),
		"</atrium-watchdog>",
	].join("\n");
}

/** The terminals in herdr; undefined when `hc ls` fails or says nothing readable. */
export async function listTerminals(exec: (cmd: string, args: string[], opts: { timeout: number }) => Promise<{ code: number; stdout: string }>): Promise<Terminal[] | undefined> {
	try {
		const r = await exec("hc", ["ls"], { timeout: 30_000 });
		if (r.code !== 0) return undefined;
		const list = (JSON.parse(r.stdout) as { terminals?: Terminal[] }).terminals;
		return Array.isArray(list) ? list : undefined;
	} catch {
		return undefined;
	}
}

export function readWatchState(file = WATCHDOG_FILE): WatchState {
	try {
		const s = JSON.parse(readFileSync(file, "utf8")) as unknown;
		return s && typeof s === "object" && !Array.isArray(s) ? (s as WatchState) : {};
	} catch {
		return {};
	}
}

export function writeWatchState(state: WatchState, file = WATCHDOG_FILE): void {
	try {
		mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
		writeFileSync(file, JSON.stringify(state, null, 2), { mode: 0o600 });
	} catch (e) {
		appendLedger({ type: "watchdog-error", error: (e as Error).message });
	}
}

/**
 * One round: look, keep the state, log each new finding. Returns the message for the dispatcher ("" when
 * nothing is new).
 */
export async function watchOnce(
	reqs: Requirement[],
	exec: Parameters<typeof listTerminals>[0],
	opts: WatchOptions,
	now = clock(),
	file = WATCHDOG_FILE,
): Promise<string> {
	const terminals = await listTerminals(exec);
	const found = findProblems(reqs, terminals, now, opts);
	const { report, state } = newFindings(found, readWatchState(file), terminals !== undefined);
	writeWatchState(state, file);
	for (const f of report) appendLedger({ type: "watchdog", kind: f.kind, project: f.project, id: f.id, updated: f.updated });
	return watchdogMessage(report);
}

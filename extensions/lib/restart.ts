/**
 * sendOrStart: the one way every place that starts an agent reaches it in herdr (owner_dispatch, task_start for
 * assistants and the admin, worker_start, reviewer_start, verifier_start, and the engine's dispatch). Each keeps
 * the order of hc calls it always had (`first`): hc get first, hc send first, or hc run only.
 *
 * A terminal herdr reports finished (`hc get`: `"state": "finished"`, with `reason`, `exit_code`, `signal`; checked
 * read-only on 2026-12-07) is removed (`hc rm <name>`) and started again, its message opening with a handoff. Not one
 * with reason spawn_pending (it may still be starting), one in another folder (name_conflict), or a new task's.
 * `status` "done" is a live agent waiting for input, not an ended one. Every restart is written to the ledger.
 * No pi imports: bin/pi-atrium runs it with plain node.
 */
import { type Requirement, isOpen, listReqs, STATUS_LABEL } from "./board-store.ts";
import { agentName, appendLedger, getRole, ownerOf, realPath, TASK_DIR } from "./common.ts";

/** One hc command as pi.exec reports it; error: what running it said when it failed (execFile's message), when known. */
export type HcResult = { code: number; stdout: string; stderr: string; killed?: boolean; error?: string };
export type HcExec = (args: string[], timeout?: number) => Promise<HcResult>;
/** Why an agent could not be reached (extensions/dispatch.ts DispatchFailure). */
export type StartFailure = "not_in_herdr" | "name_conflict" | "start_failed";

export class StartError extends Error {
	readonly kind: StartFailure;
	/** The hc call that failed, when one did. */
	readonly result?: HcResult;
	constructor(kind: StartFailure, message: string, result?: HcResult) {
		super(message);
		this.kind = kind;
		this.result = result;
	}
}

/** hc's own error ({"error":{"kind","message"}} on stderr), or what it printed. */
export function hcError(r: { stdout: string; stderr: string }): { kind?: string; message: string } {
	const out = r.stderr.trim() || r.stdout.trim();
	try {
		const e = (JSON.parse(out.split("\n").at(-1) ?? "") as { error?: { kind?: string; message?: string } }).error;
		if (e) return { kind: e.kind, message: e.message ?? out };
	} catch {}
	return { message: out };
}

/** hc missing or its server not answering: herdr is not running here. */
export const unreachable = (r: { code: number; stderr: string; killed?: boolean }) => !!r.killed || /ENOENT/.test(r.stderr) || r.code === 127;
const down = (r: HcResult) => new StartError("not_in_herdr", hcError(r).message, r);

/** One terminal as `hc get` shows it (only what is used here). */
export interface Terminal {
	cwd?: string;
	state?: string;
	reason?: string | null;
	exit_code?: number | null;
	signal?: string | null;
}

/** Ended for sure: herdr says finished, and not spawn_pending (its first start timed out: it may still be starting). */
export const finished = (t: Terminal | undefined) => t?.state === "finished" && t.reason !== "spawn_pending";
const pending = (a: Agent, t: Terminal | undefined) =>
	t?.state === "finished" && t.reason === "spawn_pending" ? new StartError("start_failed", `${a.name} 還在啟動，狀態不明（spawn_pending）：沒有送出、也沒有重開。請使用者看一下 herdr 裡的它。`) : undefined;
/** How a finished terminal ended, for the person, the handoff and the ledger. */
export const endedText = (t: Terminal) => [t.reason ?? "finished", t.exit_code != null ? `exit ${t.exit_code}` : "", t.signal ? `signal ${t.signal}` : ""].filter(Boolean).join("，");

/** The terminal with this name ({} when hc get says nothing readable); undefined when herdr has none. Throws not_in_herdr when herdr cannot say. */
export async function look(hc: HcExec, name: string): Promise<Terminal | undefined> {
	const got = await hc(["get", name], 30_000);
	if (got.code === 0) {
		try {
			const t: unknown = JSON.parse(got.stdout);
			return t && typeof t === "object" ? (t as Terminal) : {};
		} catch {
			return {};
		}
	}
	if (unreachable(got) || hcError(got).kind !== "not_found") throw down(got);
	return undefined;
}

export interface Agent {
	name: string;
	/** Where it works: a terminal of this name elsewhere is name_conflict. */
	cwd: string;
	/** What a new agent is started with. */
	message: string;
	/** What a running one is sent (send first: message when unset); look first and unset: a running one is left alone. */
	send?: string;
	/** hc run's arguments for this message. */
	run: (message: string) => string[];
	/** What a restarted agent reads first (before message), given the finished terminal. */
	handoff: (prev: Terminal) => string | Promise<string>;
	/**
	 * look (default): hc get, then send, run or restart. send (the engine): hc send, and when that fails for any
	 * reason hc run; when the run fails too, a finished one is restarted. run (a new task): hc run only, never restarted.
	 */
	first?: "look" | "send" | "run";
	/** A run hc refuses as conflict / exists / taken / duplicate is name_conflict (else start_failed). */
	taken?: boolean;
	/** Added to the name_conflict when a terminal of the name is in another folder. */
	elsewhere?: string;
}

export type Reached = { action: "sent" | "started" | "restarted" | "left"; prev?: Terminal };

/** Send to the agent when it runs, start it when herdr has none, restart it when herdr says it finished. */
export async function sendOrStart(hc: HcExec, a: Agent): Promise<Reached> {
	if (a.first === "send") {
		const sent = await hc(["send", a.name, a.send ?? a.message]);
		if (sent.code === 0) return { action: "sent" };
	}
	if (a.first === "send" || a.first === "run") {
		try {
			return await start(hc, a);
		} catch (e) {
			// a new task is not restarted, and nothing is when hc did not answer the run (it may have started it)
			if (a.first === "run" || !(e instanceof StartError) || !e.result || unreachable(e.result)) throw e;
			const t = await look(hc, a.name).catch(() => undefined);
			if (!finished(t)) throw pending(a, t) ?? e;
			return restart(hc, a, t!);
		}
	}
	const t = await look(hc, a.name);
	if (!t) return start(hc, a);
	if (finished(t)) return restart(hc, a, t);
	if (a.send === undefined) return { action: "left", prev: t };
	sameFolder(a, t);
	const unsure = pending(a, t);
	if (unsure) throw unsure;
	const sent = await hc(["send", a.name, a.send]);
	if (sent.code !== 0) throw unreachable(sent) ? down(sent) : new StartError("start_failed", `送不到 ${a.name}：${hcError(sent).message}`, sent);
	return { action: "sent" };
}

/** A terminal of the name in another folder is someone else's: name_conflict, never sent to or removed. */
function sameFolder(a: Agent, t: Terminal) {
	if (!t.cwd || realPath(t.cwd) !== realPath(a.cwd)) {
		throw new StartError("name_conflict", `herdr 裡已經有 ${a.name}，但它在 ${t.cwd ?? "（不明）"}，不是 ${a.cwd}。${a.elsewhere ?? ""}`);
	}
}

async function start(hc: HcExec, a: Agent): Promise<Reached> {
	const run = await hc(a.run(a.message));
	if (run.code === 0) return { action: "started" };
	const e = hcError(run);
	if (unreachable(run)) throw down(run);
	if (a.taken && /conflict|exists|taken|duplicate/i.test(`${e.kind ?? ""} ${e.message}`)) throw new StartError("name_conflict", `${a.name} 這個名稱已經被用了：${e.message}`, run);
	throw new StartError("start_failed", `啟動 ${a.name} 失敗：${e.message}`, run);
}

/** The finished terminal removed, a new one started with the handoff; once, no retry. Its errors carry no result: the message says the step. */
async function restart(hc: HcExec, a: Agent, t: Terminal): Promise<Reached> {
	sameFolder(a, t);
	const prev = { state: t.state, reason: t.reason ?? null, exit_code: t.exit_code ?? null, signal: t.signal ?? null };
	const record = (ok: boolean, step?: string, error?: string) =>
		appendLedger({ type: "agent-restart", by: getRole(), name: a.name, cwd: a.cwd, why: "finished", prev, ok, ...(step ? { step, error } : {}) });
	const fail = (step: "rm" | "run", r: HcResult, what: string) => {
		const e = hcError(r);
		record(false, step, e.message);
		return new StartError("start_failed", `${a.name} 已經結束（${endedText(t)}），${what}：${e.message}`);
	};
	const rm = await hc(["rm", a.name]);
	if (rm.code !== 0) throw fail("rm", rm, "但清不掉舊的 terminal（hc rm）");
	const run = await hc(a.run(`${await a.handoff(t)}\n\n${a.message}`));
	if (run.code !== 0) throw fail("run", run, "舊的已清掉，但新的開不起來（hc run）");
	record(true);
	return { action: "restarted", prev: t };
}

const opening = (name: string, prev: Terminal, who: string) => `【交接】之前的 ${name} 已經結束（${endedText(prev)}），你是重新開的${who}。`;

/** A restarted owner: read the board and the files, then a summary of the project's open requirements and running agents. */
export async function ownerHandoff(hc: HcExec, project: string, path: string, prev: Terminal): Promise<string> {
	const reqs = listReqs(project);
	const open = reqs.filter(isOpen);
	const line = (r: Requirement) => `- ${r.id}（${STATUS_LABEL[r.status] ?? r.status}）最後 note：${r.history.at(-1)?.note || "（沒有）"}；worktree：${r.worktree ?? "（還沒有）"}`;
	const ours = new Set(reqs.flatMap((r) => ["w", "r", "v"].map((k) => agentName(`${k}-${r.id}`))));
	let running: string;
	const ls = await hc(["ls"], 30_000);
	try {
		if (ls.code !== 0) throw new Error();
		type T = { name?: string; address?: string; state?: string; status?: string | { state?: string }; cwd?: string };
		const list = ((JSON.parse(ls.stdout) as { terminals?: T[] }).terminals ?? []).filter((t) => t.name && ours.has(t.name) && t.state !== "finished");
		const status = (t: T) => (typeof t.status === "string" ? t.status : (t.status?.state ?? ""));
		running = list.length ? list.map((t) => `- ${t.name}（${t.address ?? "?"}，${status(t)}）${t.cwd ?? ""}`).join("\n") : "沒有";
	} catch {
		running = `（看不到：hc ls 失敗，${hcError(ls).message}）`;
	}
	return [
		`${opening(ownerOf(project), prev, "負責人")}先用 board 看 ${project} 還沒完成的需求，讀各自的 REQ.md（${path}/${TASK_DIR}/req/<id>/REQ.md）和 worktree 裡的 ${TASK_DIR}/SUMMARY.md、REVIEW.md，接上進度，再處理下面的訊息。`,
		"",
		"交接摘要",
		"未完成的需求：",
		open.length ? open.map(line).join("\n") : "沒有",
		"還在跑的 worker / reviewer / 驗收員：",
		running,
		...(running.startsWith("- ") ? ["它們的回報會送到舊負責人的終端；要它們回報給你，就用 worker_start / reviewer_start / verifier_start 帶 brief 重新派一次。"] : []),
		"",
		"---",
	].join("\n");
}

/** A restarted assistant or admin: the task folder first. */
export const taskHandoff = (name: string, dir: string, admin: boolean) => (prev: Terminal) =>
	`${opening(name, prev, admin ? "管理員" : "助理")}先讀任務資料夾 ${dir} 的 TASK.md 和已有的成果（RESULT.md 和其他已經產出的檔案），接上進度再繼續。\n\n---`;

/** A restarted researcher: the notes it left. */
export const researchHandoff = (name: string, dir: string) => (prev: Terminal) =>
	`${opening(name, prev, "研究員")}先看 ${dir}/ 裡已有的 ANSWER.md、筆記和腳本，接上進度再繼續。\n\n---`;

/** A restarted worker, reviewer or verifier: the contract and what the worktree already has. */
export const worktreeHandoff = (name: string, who: string, reqMd: string, wt: string) => (prev: Terminal) =>
	`${opening(name, prev, who)}先讀合約 ${reqMd}，和 worktree 裡已有的 ${wt}/${TASK_DIR}/SUMMARY.md、REVIEW.md、VERIFY.md（有的話），接上進度再繼續。\n\n---`;

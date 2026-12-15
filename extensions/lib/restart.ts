/**
 * sendOrStart: the one way every place that starts an agent reaches it in herdr (owner_dispatch, task_start for
 * assistants and the admin, worker_start, reviewer_start, verifier_start, and the engine's dispatch). Each keeps
 * the order of hc calls it always had (`first`): hc get first, hc send first, or hc run only.
 * No pi imports: bin/pi-atrium runs it with plain node.
 */
import { realPath } from "./common.ts";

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

/** The terminal with this name ({} when hc get says nothing readable); undefined when herdr has none. Throws not_in_herdr when herdr cannot say. */
export async function look(hc: HcExec, name: string): Promise<{ cwd?: string } | undefined> {
	const got = await hc(["get", name], 30_000);
	if (got.code === 0) {
		try {
			const t: unknown = JSON.parse(got.stdout);
			return t && typeof t === "object" ? (t as { cwd?: string }) : {};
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
	/**
	 * look (default): hc get, then send or run. send (the engine): hc send, and when that fails for any reason hc run.
	 * run (a new task): hc run only.
	 */
	first?: "look" | "send" | "run";
	/** A run hc refuses as conflict / exists / taken / duplicate is name_conflict (else start_failed). */
	taken?: boolean;
	/** Added to the name_conflict when a terminal of the name is in another folder. */
	elsewhere?: string;
}

export type Reached = { action: "sent" | "started" | "left" };

/** Send to the agent when it runs, start it when herdr has none. */
export async function sendOrStart(hc: HcExec, a: Agent): Promise<Reached> {
	if (a.first === "send") {
		const sent = await hc(["send", a.name, a.send ?? a.message]);
		if (sent.code === 0) return { action: "sent" };
	}
	if (a.first === "send" || a.first === "run") return start(hc, a);
	const t = await look(hc, a.name);
	if (!t) return start(hc, a);
	if (a.send === undefined) return { action: "left" };
	if (!t.cwd || realPath(t.cwd) !== realPath(a.cwd)) {
		throw new StartError("name_conflict", `herdr 裡已經有 ${a.name}，但它在 ${t.cwd ?? "（不明）"}，不是 ${a.cwd}。${a.elsewhere ?? ""}`);
	}
	const sent = await hc(["send", a.name, a.send]);
	if (sent.code !== 0) throw unreachable(sent) ? down(sent) : new StartError("start_failed", `送不到 ${a.name}：${hcError(sent).message}`, sent);
	return { action: "sent" };
}

async function start(hc: HcExec, a: Agent): Promise<Reached> {
	const run = await hc(a.run(a.message));
	if (run.code === 0) return { action: "started" };
	const e = hcError(run);
	if (unreachable(run)) throw down(run);
	if (a.taken && /conflict|exists|taken|duplicate/i.test(`${e.kind ?? ""} ${e.message}`)) throw new StartError("name_conflict", `${a.name} 這個名稱已經被用了：${e.message}`, run);
	throw new StartError("start_failed", `啟動 ${a.name} 失敗：${e.message}`, run);
}

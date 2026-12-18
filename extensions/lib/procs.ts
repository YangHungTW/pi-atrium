/**
 * What an agent's commands leave running (a dev server, a watcher started with & or nohup) ends with the agent.
 *
 * pi ends a command's processes only when the command is aborted or times out: one put in the background
 * outlives the command, and the agent. A worker ended by the kit (hc kill), or one that quit or crashed, left
 * them holding a port and CPU for good.
 *
 * - The tag: every command of the bash tool of a worker, reviewer, verifier, researcher or assistant runs with
 *   PI_ATRIUM_PROC_TAG=<this pi's tag> in its environment (extensions/shell-env.ts), which its children
 *   inherit. The pi is on file under that tag (<state>/procs/<tag>.json: its pid and when it started).
 * - The agent quits: its tagged processes get SIGTERM (reapOwn).
 * - A pi on file that is no longer running (ended by hc kill, crashed, or quit): reapDead, in the dispatcher's
 *   round and when any agent starts, sends SIGTERM, and SIGKILL to what is still there KILL_AFTER_MS later.
 *   The entry goes when nothing tagged is left.
 * The dispatcher, an owner, the admin and a solo pi are not tagged: what the person or an owner starts stays.
 * PI_ATRIUM_REAP=0 turns it off.
 *
 * Finding them: Linux reads /proc/<pid>/environ. macOS asks `ps -E`, which does not show the environment of
 * the system's own programs (/bin/sh, /usr/bin/python3, sleep): one of those left running is not found. What
 * is usually left (node, a python or ruby the person installed) is.
 * A pid is only signalled when a fresh look still finds the tag on it, so a pid given to another program in
 * the meantime is left alone.
 *
 * No pi imports: plain node.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { appendLedger, clock, getRole, STATE_DIR } from "./common.ts";

export const PROC_TAG_ENV = "PI_ATRIUM_PROC_TAG";
export const PROCS_DIR = join(STATE_DIR, "procs");
/** SIGKILL for what is still running this long after its SIGTERM. */
export const KILL_AFTER_MS = 10_000;
/** The roles whose commands are tagged: the ones the kit starts for one piece of work and ends. */
export const REAP_ROLES: ReadonlySet<string> = new Set(["worker", "reviewer", "verifier", "researcher", "assistant"]);

export function reapEnabled(role: string = getRole()): boolean {
	return REAP_ROLES.has(role) && process.env.PI_ATRIUM_REAP !== "0";
}

const TAG = /^[a-z0-9]+-[a-z0-9]+$/;
const SELF = Symbol.for("pi-atrium.procTag");

/** This pi's tag: the same for the whole process (a /reload keeps it). */
export function ownTag(): string {
	const g = globalThis as { [SELF]?: string };
	g[SELF] ??= `${process.pid.toString(36)}-${Date.now().toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`;
	return g[SELF];
}

/** One running process: when it started (as the system says it; only compared) and its environment as text. */
export interface Proc {
	started: string;
	env: string;
}
export type Look = () => Map<number, Proc>;
export type Signal = (pid: number, signal: "SIGTERM" | "SIGKILL") => void;

function lookLinux(): Map<number, Proc> {
	const out = new Map<number, Proc>();
	for (const name of readdirSync("/proc")) {
		if (!/^\d+$/.test(name)) continue;
		try {
			const stat = readFileSync(`/proc/${name}/stat`, "utf8");
			const started = stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19] ?? "";
			let env = "";
			try {
				env = readFileSync(`/proc/${name}/environ`, "utf8").split("\0").join("\n");
			} catch {
				// another user's, or it ended: no environment, never a match
			}
			out.set(Number(name), { started, env });
		} catch {}
	}
	return out;
}

function lookPs(): Map<number, Proc> {
	const out = new Map<number, Proc>();
	const raw = execFileSync("ps", ["-Eww", "-ax", "-o", "pid=,lstart=,command="], { encoding: "utf8", env: { PATH: process.env.PATH ?? "/bin:/usr/bin", LC_ALL: "C" }, maxBuffer: 64 * 1024 * 1024, timeout: 15_000 });
	for (const line of raw.split("\n")) {
		const m = /^\s*(\d+)\s+(\w{3}\s+\w{3}\s+\d+\s+[\d:]+\s+\d{4})\s+(.*)$/.exec(line);
		if (m) out.set(Number(m[1]), { started: m[2].replace(/\s+/g, " "), env: m[3] });
	}
	return out;
}

/** Every process this user can see. Throws when the system cannot be asked. */
export const look: Look = () => (process.platform === "linux" ? lookLinux() : lookPs());

/** The pids that carry `tag`, this process and its parent left out. */
export function tagged(tag: string, procs: Map<number, Proc>): number[] {
	if (!TAG.test(tag)) return [];
	const has = new RegExp(`(?:^|\\s)${PROC_TAG_ENV}=${tag}(?:\\s|$)`);
	return [...procs].filter(([pid, p]) => pid !== process.pid && pid !== process.ppid && has.test(p.env)).map(([pid]) => pid);
}

const kill: Signal = (pid, signal) => process.kill(pid, signal);

/** Signal what carries `tag`. Returns the pids signalled; one that ended meanwhile is skipped. */
function signalTagged(tag: string, signal: "SIGTERM" | "SIGKILL", procs: Map<number, Proc>, send: Signal): number[] {
	const done: number[] = [];
	for (const pid of tagged(tag, procs)) {
		try {
			send(pid, signal);
			done.push(pid);
		} catch {}
	}
	return done;
}

/** A pi on file: whose commands carry the tag. */
export interface ProcEntry {
	tag: string;
	pid: number;
	/** When that pi started, as `look` says it: a pid alone may be another program by now. */
	started: string;
	role: string;
	cwd: string;
	terminal?: string;
	/** When its tagged processes got SIGTERM (ISO). */
	termed?: string;
}

const fileOf = (tag: string, dir: string) => join(dir, `${tag}.json`);

function write(e: ProcEntry, dir: string): void {
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	writeFileSync(fileOf(e.tag, dir), `${JSON.stringify(e)}\n`, { mode: 0o600 });
}

export function entries(dir = PROCS_DIR): ProcEntry[] {
	let names: string[];
	try {
		names = readdirSync(dir);
	} catch {
		return [];
	}
	const out: ProcEntry[] = [];
	for (const n of names) {
		if (!n.endsWith(".json") || !TAG.test(n.slice(0, -5))) continue;
		try {
			const e = JSON.parse(readFileSync(join(dir, n), "utf8")) as ProcEntry;
			if (e.tag === n.slice(0, -5) && Number.isInteger(e.pid) && typeof e.started === "string") out.push(e);
		} catch {}
	}
	return out;
}

/** Put this pi on file under its tag. Never throws: with no entry nothing is reaped later, and the ledger says why. */
export function register(cwd: string, opts: { dir?: string; look?: Look; role?: string } = {}): ProcEntry | undefined {
	const tag = ownTag();
	try {
		const started = (opts.look ?? look)().get(process.pid)?.started;
		if (!started) throw new Error("this process is not in the process list");
		const e: ProcEntry = { tag, pid: process.pid, started, role: opts.role ?? getRole(), cwd, ...(process.env.HC_TERMINAL_ID ? { terminal: process.env.HC_TERMINAL_ID } : {}) };
		write(e, opts.dir ?? PROCS_DIR);
		return e;
	} catch (e) {
		appendLedger({ type: "proc-reap-error", step: "register", error: (e as Error).message });
		return undefined;
	}
}

/** The agent quits: SIGTERM to what its commands left running. Returns the pids. Never throws. */
export function reapOwn(opts: { dir?: string; look?: Look; signal?: Signal } = {}): number[] {
	const dir = opts.dir ?? PROCS_DIR;
	const tag = ownTag();
	try {
		const pids = signalTagged(tag, "SIGTERM", (opts.look ?? look)(), opts.signal ?? kill);
		const e = entries(dir).find((x) => x.tag === tag);
		if (!pids.length) {
			rmSync(fileOf(tag, dir), { force: true });
			return [];
		}
		if (e) write({ ...e, termed: clock().toISOString() }, dir);
		appendLedger({ type: "proc-reap", signal: "SIGTERM", why: "quit", tag, role: e?.role ?? getRole(), cwd: e?.cwd ?? null, pids });
		return pids;
	} catch (e) {
		appendLedger({ type: "proc-reap-error", step: "own", error: (e as Error).message });
		return [];
	}
}

/**
 * Every pi on file that is no longer running: SIGTERM to what it left, SIGKILL to what is still there
 * KILL_AFTER_MS after that; its entry goes when nothing is left. Returns what was signalled. Never throws.
 */
export function reapDead(opts: { dir?: string; look?: Look; signal?: Signal; now?: number } = {}): { tag: string; signal: "SIGTERM" | "SIGKILL"; pids: number[] }[] {
	const dir = opts.dir ?? PROCS_DIR;
	const out: { tag: string; signal: "SIGTERM" | "SIGKILL"; pids: number[] }[] = [];
	try {
		const all = entries(dir);
		if (!all.length) return out;
		const procs = (opts.look ?? look)();
		const now = opts.now ?? clock().getTime();
		for (const e of all) {
			if (procs.get(e.pid)?.started === e.started) continue; // still running: its own to end
			if (!tagged(e.tag, procs).length) {
				rmSync(fileOf(e.tag, dir), { force: true });
				continue;
			}
			const termed = e.termed ? Date.parse(e.termed) : Number.NaN;
			if (Number.isFinite(termed) && now - termed < KILL_AFTER_MS) continue; // given time to end
			const signal = Number.isFinite(termed) ? "SIGKILL" : "SIGTERM";
			const pids = signalTagged(e.tag, signal, procs, opts.signal ?? kill);
			if (signal === "SIGTERM") write({ ...e, termed: new Date(now).toISOString() }, dir);
			if (pids.length) {
				appendLedger({ type: "proc-reap", signal, why: "ended", tag: e.tag, role: e.role, cwd: e.cwd, terminal: e.terminal ?? null, pids });
				out.push({ tag: e.tag, signal, pids });
			}
		}
	} catch (e) {
		appendLedger({ type: "proc-reap-error", step: "dead", error: (e as Error).message });
	}
	return out;
}

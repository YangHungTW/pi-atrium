/**
 * sweep: remove the finished herdr terminals pi-atrium's agents leave behind (`hc rm`), once nothing needs them.
 *
 * herdr keeps a terminal after its program ends (`hc ls --all`: "exit 0", "signal 9") until someone removes it. Its
 * record says how it ended and keeps its last screen (`hc read`). pi-atrium reads the record in one place: starting an
 * agent again by the same name (lib/restart.ts), where a finished one is removed and its successor told how it ended.
 * What an agent did is kept elsewhere: its pi session (sessions/), its reports in .pi-task/, the ledger, its commits.
 *
 * So the dispatcher's round (board.ts watchRound) removes, among this office's finished terminals:
 * - a requirement's worker, reviewer and verifier (w-, r-, v-<id>) once the requirement is closed (merged, killed,
 *   accepted) or no longer on the board;
 * - a task's assistant or admin (a-, admin-<id>) once the task is closed or gone;
 * - a researcher (q-<id>) a day after it ended: it has no requirement, and a question asked again within a day still
 *   gets the handoff.
 * Never one still live, one whose start timed out (spawn_pending: it may still be starting), one shown in a Herdr App
 * pane (its pane is the person's to close), an owner, the dispatcher, or anything not named as pi-atrium names its agents.
 * No pi imports: plain node.
 */
import { isOpen, type Requirement } from "./board-store.ts";
import { agentName, officePrefix } from "./common.ts";

/** A researcher's finished terminal stays this long. */
export const RESEARCH_KEEP_MS = 24 * 60 * 60 * 1000;

/** A terminal as `hc ls --all --json` lists it. */
export type ListedTerminal = { address: string; name?: string | null; state?: string; reason?: string | null };
/** What `hc get` adds: when it ended, and its labels (herdr.tab: shown in a pane). */
export type TerminalDetail = { finished_ms?: number | null; labels?: Record<string, string> | null };

/** The kind of pi-atrium agent a terminal name is, in this office (prefix stripped): the part the sweep acts on. */
function kindOf(name: string, office: string): "req" | "task" | "research" | null {
	if (!name.startsWith(office)) return null;
	const base = name.slice(office.length);
	if (/^[wrv]-./.test(base)) return "req";
	if (/^(a|admin)-./.test(base)) return "task";
	if (/^q-./.test(base)) return "research";
	return null;
}

/**
 * The finished terminals to look at closer (hc get): this office's workers, reviewers and verifiers whose requirement
 * is not open, assistants and admins whose task is not open, and every researcher. Names are compared as agentName
 * makes them, so a long one cut with a hash is matched too.
 */
export function candidates(terminals: ListedTerminal[], reqs: Requirement[], office = officePrefix()): ListedTerminal[] {
	const keep = new Set<string>();
	for (const r of reqs) {
		if (!isOpen(r)) continue;
		const bases = r.type === "task" ? [`a-${r.id}`, `admin-${r.id}`] : [`w-${r.id}`, `r-${r.id}`, `v-${r.id}`];
		for (const b of bases) keep.add(agentName(b));
	}
	return terminals.filter((t) => {
		if (t.state !== "finished" || t.reason === "spawn_pending" || typeof t.name !== "string") return false;
		const kind = kindOf(t.name, office);
		if (kind === "research") return true;
		return kind !== null && !keep.has(t.name);
	});
}

/** Whether a candidate goes, from its detail: not in a pane; a researcher only a day after it ended. */
export function removable(t: ListedTerminal, d: TerminalDetail | undefined, now: number, office = officePrefix()): boolean {
	if (!d || d.labels?.["herdr.tab"]) return false;
	if (kindOf(t.name ?? "", office) !== "research") return true;
	return typeof d.finished_ms === "number" && now - d.finished_ms >= RESEARCH_KEEP_MS;
}

/** One hc command: its exit code and output (lib/restart.ts HcExec). */
export type Hc = (args: string[], timeout?: number) => Promise<{ code: number; stdout: string }>;

/**
 * One sweep: hc ls --all, hc get for each candidate, hc rm (by address: a live terminal may hold the name again) for
 * each that may go. Returns the names removed; the caller writes them to the ledger. A failing hc call skips that
 * terminal; nothing throws.
 */
export async function sweepFinished(hc: Hc, reqs: Requirement[], now: number, office = officePrefix()): Promise<string[]> {
	const ls = await hc(["ls", "--all", "--json"], 30_000).catch(() => undefined);
	if (!ls || ls.code !== 0) return [];
	let listed: ListedTerminal[];
	try {
		listed = (JSON.parse(ls.stdout) as { terminals?: ListedTerminal[] }).terminals ?? [];
	} catch {
		return [];
	}
	const removed: string[] = [];
	for (const t of candidates(listed, reqs, office)) {
		const got = await hc(["get", t.address, "--json"], 30_000).catch(() => undefined);
		if (!got || got.code !== 0) continue;
		let d: TerminalDetail & { state?: string };
		try {
			d = JSON.parse(got.stdout);
		} catch {
			continue;
		}
		if (d.state !== "finished" || !removable(t, d, now, office)) continue;
		const rm = await hc(["rm", t.address], 30_000).catch(() => undefined);
		if (rm?.code === 0) removed.push(t.name ?? t.address);
	}
	return removed;
}

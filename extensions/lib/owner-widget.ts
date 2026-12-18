/**
 * owner-widget: what the project owner sees above its input box (extensions/role-views.ts): its open requirements,
 * each with its stage and the agents working on it now (worker, reviewer, verifier) and how they are doing, then its
 * researchers. Read from the board and from herdr (`hc ls --json`); pure here, so it can be tested.
 * No pi imports: plain node.
 */
import { isOpen, type Requirement, statusText } from "./board-store.ts";
import { agentName, officePrefix } from "./common.ts";
import { agentLabel } from "../../herdr-mods/pi-atrium/names.js";

/** A live terminal as `hc ls --json` lists it. */
export type LsTerminal = { address: string; name?: string | null; state?: string; status?: string | null; cwd?: string | null };

/** At most this many requirements are listed; the rest are counted. */
export const MAX_REQS = 8;

const ROLES = ["w", "r", "v"] as const;

/** herdr's status for a running agent, as the owner reads it. */
export function statusWord(status: string | null | undefined): string {
	if (status === "working") return "工作中";
	if (status === "blocked") return "等你核准（/asks）";
	if (status === "done" || status === "idle") return "待命";
	return "執行中";
}

/** "worker - Mina 工作中": the agent's brief label (its requirement is the line above) and its status. */
function agentText(base: string, t: LsTerminal, register: Record<string, string>): string {
	return `${agentLabel(base, Object.hasOwn(register, base) ? register[base] : undefined, { brief: true })} ${statusWord(t.status)}`;
}

/**
 * The widget's lines: a heading with the count, each open requirement of `project` (newest first, as listReqs gives
 * them; tasks left out) as "● <id>　<title> · <stage>" with its running agents under it, then researchers running in
 * the project's main checkout (`main`). Nothing open and no researcher: no lines (the widget is cleared).
 * `register`: the person names (atrium-state/agent-names.json); `office`: this office's name prefix.
 */
export function ownerWidgetLines(
	project: string,
	reqs: Requirement[],
	terminals: LsTerminal[],
	register: Record<string, string> = {},
	main?: string,
	office = officePrefix(),
): string[] {
	const live = new Map(terminals.filter((t) => t.state === undefined || t.state === "live").filter((t) => t.name).map((t) => [t.name as string, t]));
	const open = reqs.filter((r) => r.project === project && r.type !== "task" && isOpen(r));
	const researchers = [...live.values()].filter((t) => main && t.cwd === main && t.name!.startsWith(`${office}q-`) && t.name!.length > `${office}q-`.length);
	if (!open.length && !researchers.length) return [];
	const lines = [`進行中的需求：${open.length} 個`];
	for (const r of open.slice(0, MAX_REQS)) {
		lines.push(`● ${r.id}　${r.title} · ${statusText(r)}`);
		const agents: string[] = [];
		for (const role of ROLES) {
			const base = `${role}-${r.id}`;
			const t = live.get(agentName(base));
			if (t) agents.push(agentText(base, t, register));
		}
		lines.push(`   ${agents.length ? agents.join("　") : "沒有 agent 在跑"}`);
	}
	if (open.length > MAX_REQS) lines.push(`…還有 ${open.length - MAX_REQS} 個（board 工具看全部）`);
	for (const t of researchers) {
		const base = t.name!.slice(office.length);
		lines.push(`研究員：${agentLabel(base, Object.hasOwn(register, base) ? register[base] : undefined)} ${statusWord(t.status)}`);
	}
	return lines;
}

/** The owner's counts for its footer and title: open requirements, and its agents waiting for a permission answer. */
export function ownerCounts(project: string, reqs: Requirement[], terminals: LsTerminal[], main?: string, office = officePrefix()): { open: number; waiting: number } {
	const open = reqs.filter((r) => r.project === project && r.type !== "task" && isOpen(r));
	const ours = new Set(open.flatMap((r) => ROLES.map((role) => agentName(`${role}-${r.id}`))));
	const waiting = terminals.filter(
		(t) => (t.state === undefined || t.state === "live") && t.status === "blocked" && typeof t.name === "string" && (ours.has(t.name) || (main && t.cwd === main && t.name.startsWith(`${office}q-`))),
	).length;
	return { open: open.length, waiting };
}

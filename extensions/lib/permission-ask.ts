/**
 * A permission-gate dialog (extensions/permission-gate.ts), also recorded as an open ask in the flow store
 * while it waits (lib/ask-bridge.ts confirmVia, kind "permission"): the dispatcher is told of it and lists it
 * (lib/ask-view.ts permissionNotice, board view=attention, /status), so the person knows from the dispatcher
 * who asks, in which terminal, under which rule, and the whole command or path.
 *
 * The store is a record, never a way to approve:
 * - Without engine mode nothing is read back from it: only this pane's dialog decides. Every agent runs as the
 *   person, with no sandbox, and can write the flow store, the ledger and <STATE>: no answer found there could
 *   be told from one the asking agent wrote itself.
 * - Engine mode: as every confirmVia, the dialog and the store at once; a store answer counts only with a
 *   source in engine-decisions (a token-checked command, which the sandbox cannot write). One without it, or
 *   the ask withdrawn by someone else, decides nothing: this pane's dialog asks, as before.
 * - The store cannot be written: the dialog is shown and decides all the same.
 * The ask is this process's while it waits (ask-owners): when the process dies, withdrawOrphanAsks withdraws it.
 * The person can also answer from the dispatcher's pane (/asks, lib/ask-relay.ts): that presses the keys in this
 * pane's dialog, which still decides alone; parsePermissionAsk reads back what askPermission stored.
 * Away mode (lib/away.ts): no dialog and no ask in the store: refused, and kept for the person's return.
 */
import { basename } from "node:path";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { Subject } from "../../packages/provenflow/src/types.ts";
import { confirmVia } from "./ask-bridge.ts";
import { PERMISSION } from "./ask-view.ts";
import { awayNow, deferAsk } from "./away.ts";
import { displayName, withTerminal } from "./agent-names.ts";
import { listReqs } from "./board-store.ts";
import { agentName, getRole, ownerOf, realPath, slug, TASKS_PROJECT } from "./common.ts";
import { checkoutOf, projectKeyOf } from "./main-checkout.ts";

/**
 * Who asks: its herdr name (as dispatch.ts names it) and that name without the office prefix (`base`, undefined when
 * not known), and the project and requirement its folder belongs to.
 */
export function asker(cwd: string, role: string = getRole()): { name: string; base?: string; subject?: Subject } {
	try {
		if (role === "dispatcher") return { name: agentName("dispatcher"), base: "dispatcher" };
		if (role === "assistant" || role === "admin") {
			const here = realPath(cwd);
			const t = listReqs(TASKS_PROJECT).find((r) => r.worktree && (here === realPath(r.worktree) || here.startsWith(`${realPath(r.worktree)}/`)));
			const base = t ? `${role === "admin" ? "admin" : "a"}-${t.id}` : undefined;
			return base ? { name: agentName(base), base } : { name: role };
		}
		const here = checkoutOf(cwd);
		const main = here?.main ? here.top : here?.mainTop;
		if (!here || !main) return { name: role };
		const project = projectKeyOf(main);
		const top = realPath(here.top);
		const req = here.main ? undefined : listReqs().find((r) => r.project === project && r.worktree && realPath(r.worktree) === top);
		const research = role === "researcher" && process.env.PI_ATRIUM_RESEARCH_ID ? slug(process.env.PI_ATRIUM_RESEARCH_ID) : "";
		if (research) return { name: agentName(`q-${research}`), base: `q-${research}`, subject: { project } };
		const base = role === "owner" ? `owner-${project}` : req && ["worker", "reviewer", "verifier"].includes(role) ? `${role[0]}-${req.id}` : undefined;
		const name = role === "owner" ? ownerOf(project) : base ? agentName(base) : role;
		return { name, ...(base ? { base } : {}), subject: { project, ...(req ? { req: req.id } : {}) } };
	} catch {
		return { name: role }; // not in git, or the board cannot be read: asked all the same
	}
}

/** How the person is told who asks: "worker - Mina · add-cart (t3p)"; the role word alone when its herdr name is not known. Always starts with the role. */
export function askerLabel(who: { base?: string }, role: string = getRole(), terminal = process.env.HC_TERMINAL_ID): string {
	const label = who.base ? displayName(who.base) : role;
	return withTerminal(label.startsWith(`${role} `) || label === role ? label : role, terminal);
}

/** The dialog as the gate always showed it (title, detail), recorded while it waits. For a session with a UI. */
export async function askPermission(ctx: ExtensionContext, title: string, detail: string, rule: string): Promise<boolean> {
	const dialog = { blockedKind: "permission" } as const;
	const who = asker(ctx.cwd);
	const label = askerLabel(who);
	// away mode (lib/away.ts): nobody to ask, so no dialog and no open ask (/asks would press keys in no dialog); kept for the person's return
	if (awayNow()) {
		deferAsk({ who: label, ...(process.env.HC_TERMINAL_ID ? { terminal: process.env.HC_TERMINAL_ID } : {}), kind: PERMISSION, rule, cwd: ctx.cwd, ...(who.subject?.project ? { project: who.subject.project } : {}), ...(who.subject?.req ? { req: who.subject.req } : {}), title, detail });
		return false;
	}
	const res = await confirmVia(ctx, title, detail, {
		kind: PERMISSION,
		...(who.subject ? { subject: who.subject } : {}),
		dialog,
		owned: true,
		stored: {
			title: `${title}（${label}）`,
			detail: `${label}　規則 ${rule}　位置 ${ctx.cwd}\n${detail}`,
		},
	});
	if (res.ended === "unverified" || res.ended === "withdrawn") return ctx.ui.confirm(title, detail, dialog);
	return res.ok;
}

/** What askPermission stored, read back: the dialog as the asking pane shows it (title, detail) and who asks. */
export interface PermissionAsk {
	who: string;
	role: string;
	/** undefined: the asker is not in herdr. */
	terminal?: string;
	rule: string;
	cwd: string;
	title: string;
	detail: string;
}

/**
 * undefined when the ask's title and detail are not as askPermission writes them: "worker - Mina · x (t3p)　規則 …" (the
 * terminal id in parentheses, none when not in herdr), or as it wrote them before display names, "w-x（worker，終端 t3p）　規則 …".
 */
export function parsePermissionAsk(a: { title: string; detail?: string }): PermissionAsk | undefined {
	const d = a.detail ?? "";
	const nl = d.indexOf("\n");
	const line = nl < 0 ? "" : d.slice(0, nl);
	const old = /^(.+?)（([a-z]+)，終端 (.+?)）　規則 (\S+)　位置 (.*)$/.exec(line);
	const m = old ? null : /^(([a-z]+)(?: - [^　]*?)?)(?: \(([A-Za-z0-9][\w:./-]*)\))?　規則 (\S+)　位置 (.*)$/.exec(line);
	if (!old && !m) return undefined;
	const [, who, role, t, rule, cwd] = (old ?? m)!;
	const terminal = !t || t === "不在 herdr 裡" ? undefined : t;
	const tail = old ? `（${who}${terminal ? ` ${terminal}` : ""}）` : `（${withTerminal(who!, terminal)}）`;
	if (!a.title.endsWith(tail)) return undefined;
	return { who: who!, role: role!, ...(terminal ? { terminal } : {}), rule: rule!, cwd: cwd!, title: a.title.slice(0, -tail.length), detail: d.slice(nl + 1) };
}

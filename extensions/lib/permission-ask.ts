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
 */
import { basename } from "node:path";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { Subject } from "../../packages/provenflow/src/types.ts";
import { confirmVia } from "./ask-bridge.ts";
import { PERMISSION } from "./ask-view.ts";
import { listReqs } from "./board-store.ts";
import { agentName, getRole, ownerOf, realPath, slug } from "./common.ts";
import { checkoutOf } from "./main-checkout.ts";

/** Who asks: its herdr name (as dispatch.ts names it), and the project and requirement its folder belongs to. */
export function asker(cwd: string, role: string = getRole()): { name: string; subject?: Subject } {
	try {
		const here = checkoutOf(cwd);
		const main = here?.main ? here.top : here?.mainTop;
		if (!here || !main) return { name: role };
		const project = slug(basename(main));
		const top = realPath(here.top);
		const req = here.main ? undefined : listReqs().find((r) => r.project === project && r.worktree && realPath(r.worktree) === top);
		const name = role === "owner" ? ownerOf(project) : req && ["worker", "reviewer", "verifier"].includes(role) ? agentName(`${role[0]}-${req.id}`) : role;
		return { name, subject: { project, ...(req ? { req: req.id } : {}) } };
	} catch {
		return { name: role }; // not in git, or the board cannot be read: asked all the same
	}
}

/** The dialog as the gate always showed it (title, detail), recorded while it waits. For a session with a UI. */
export async function askPermission(ctx: ExtensionContext, title: string, detail: string, rule: string): Promise<boolean> {
	const dialog = { blockedKind: "permission" } as const;
	const who = asker(ctx.cwd);
	const terminal = process.env.HC_TERMINAL_ID;
	const res = await confirmVia(ctx, title, detail, {
		kind: PERMISSION,
		...(who.subject ? { subject: who.subject } : {}),
		dialog,
		owned: true,
		stored: {
			title: `${title}（${who.name}${terminal ? ` ${terminal}` : ""}）`,
			detail: `${who.name}（${getRole()}，終端 ${terminal ?? "不在 herdr 裡"}）　規則 ${rule}　位置 ${ctx.cwd}\n${detail}`,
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

/** undefined when the ask's title and detail are not as askPermission writes them. */
export function parsePermissionAsk(a: { title: string; detail?: string }): PermissionAsk | undefined {
	const d = a.detail ?? "";
	const nl = d.indexOf("\n");
	const m = nl < 0 ? null : /^(.+?)（([a-z]+)，終端 (.+?)）　規則 (\S+)　位置 (.*)$/.exec(d.slice(0, nl));
	if (!m) return undefined;
	const terminal = m[3] === "不在 herdr 裡" ? undefined : m[3]!;
	const tail = `（${m[1]}${terminal ? ` ${terminal}` : ""}）`;
	if (!a.title.endsWith(tail)) return undefined;
	return { who: m[1]!, role: m[2]!, ...(terminal ? { terminal } : {}), rule: m[4]!, cwd: m[5]!, title: a.title.slice(0, -tail.length), detail: d.slice(nl + 1) };
}

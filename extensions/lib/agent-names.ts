/**
 * Agents' display names in pi-atrium's own messages ("worker - Mina · agent-names (t3p)"), the same as the atrium
 * mod shows (herdr-mods/atrium/names.js: one file for both). Only for showing: messages are still sent to the herdr
 * terminal names and addresses, and the ledger, board and outbox keep the addresses.
 */
import { agentLabel, displayNames, withTerminal } from "../../herdr-mods/atrium/names.js";
import { isOpen, listReqs, type Requirement } from "./board-store.ts";

export { withTerminal };

/**
 * "worker - Mina · agent-names" for a herdr name without the office prefix (w-<id>, owner-<project>, dispatcher…),
 * named among the agents of `reqs` (default: the board's requirements, as the mod names them from pi-atrium status).
 */
export function displayName(base: string, reqs?: Requirement[]): string {
	let all: Requirement[] = reqs ?? [];
	try {
		if (!reqs) all = listReqs();
	} catch {
		// the board cannot be read: named among itself and the dispatcher only
	}
	const rows = all.map((r) => ({ project: r.project, id: r.id, open: isOpen(r), worktree: r.worktree }));
	return displayNames(rows, [base]).get(base) ?? agentLabel(base);
}

/** On globalThis: each extension may load its own copy of this module. */
const SELF = Symbol.for("pi-atrium.selfLabel");
const g = globalThis as { [SELF]?: string };
/** This session's own label ("worker - Mina · add-cart (t3p)"), set at session start (roles.ts) for kept reports (lib/outbox.ts). */
export const setSelfLabel = (label: string) => void (g[SELF] = label);
export const selfLabel = (): string | undefined => g[SELF];

/**
 * Agents' display names in pi-atrium's own messages ("worker - Mina · agent-names (t3p)"), the same as the atrium
 * mod shows (herdr-mods/pi-atrium/names.js: one file for both). Only for showing: messages are still sent to the herdr
 * terminal names and addresses, and the ledger, board and outbox keep the addresses.
 * The names are in the register <STATE>/agent-names.json (names.js register): written here, under a lock file, read
 * by the mod. Every agent registers itself at session start (roles.ts, the status line).
 */
import { openSync, closeSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { agentLabel, agentRole, register, withTerminal } from "../../herdr-mods/pi-atrium/names.js";
import { STATE_DIR } from "./common.ts";

export { withTerminal };

export const NAMES_FILE = join(STATE_DIR, "agent-names.json");
/**
 * The register as its file has it (every entry, even one the mod would skip); {} only when there is no file yet.
 * undefined when it cannot be read (permissions…) or is not a JSON object (broken, empty): then it is never written
 * over, nor moved aside (a fresh register would give names again, some others than before), until someone fixes it.
 */
const read = (file: string): Record<string, unknown> | undefined => {
	let text: string;
	try {
		text = readFileSync(file, "utf8");
	} catch (e) {
		return (e as NodeJS.ErrnoException).code === "ENOENT" ? {} : undefined;
	}
	try {
		const r: unknown = JSON.parse(text);
		return r && typeof r === "object" && !Array.isArray(r) ? (r as Record<string, unknown>) : undefined;
	} catch {
		return undefined;
	}
};

/** Under `${file}.lock` (one taken over 10 s ago is left behind: taken over); false when it cannot be had within ~2 s. */
function locked(file: string, fn: () => void): boolean {
	const lock = `${file}.lock`;
	for (let i = 0; i < 100; i++) {
		try {
			closeSync(openSync(lock, "wx", 0o600));
		} catch {
			try {
				if (Date.now() - statSync(lock).mtimeMs > 10_000) unlinkSync(lock);
			} catch {}
			Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
			continue;
		}
		try {
			fn();
		} finally {
			unlinkSync(lock);
		}
		return true;
	}
	return false;
}

/**
 * "worker - Mina · agent-names" for a herdr name without the office prefix (w-<id>, owner-<project>, dispatcher…): its
 * name in the register, given now if it has none. The register cannot be read or written: "worker · agent-names".
 */
export function displayName(base: string, file = NAMES_FILE): string {
	const now = read(file);
	let name = typeof now?.[base] === "string" ? (now[base] as string) : undefined;
	if (!name && now && agentRole(base)) {
		try {
			mkdirSync(join(file, ".."), { recursive: true, mode: 0o700 });
			locked(file, () => {
				const before = read(file);
				if (!before) return;
				const after = register(before as Record<string, string>, base);
				if (after !== before) {
					writeFileSync(`${file}.tmp-${process.pid}`, `${JSON.stringify(after, null, 1)}\n`, { mode: 0o600 });
					renameSync(`${file}.tmp-${process.pid}`, file);
				}
				name = typeof after[base] === "string" ? after[base] : undefined;
			});
		} catch {
			// only for showing: the role and what it works on still say who it is
		}
	}
	return agentLabel(base, name);
}

/** On globalThis: each extension may load its own copy of this module. */
const SELF = Symbol.for("pi-atrium.selfLabel");
const g = globalThis as { [SELF]?: string };
/** This session's own label ("worker - Mina · add-cart (t3p)"), set at session start (roles.ts) for kept reports (lib/outbox.ts). */
export const setSelfLabel = (label: string) => void (g[SELF] = label);
export const selfLabel = (): string | undefined => g[SELF];

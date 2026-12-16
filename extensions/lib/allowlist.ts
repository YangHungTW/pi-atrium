/**
 * A project's own list of commands the permission gate does not ask about: `allowCommands` in the project
 * settings (lib/project.ts), e.g.
 *
 *   "allowCommands": ["docker compose exec db psql -U postgres -c 'TRUNCATE TABLE *'", "bin/seed-staging *"]
 *
 * - An entry matches the whole command (spaces at either end aside). `*` stands for any text without
 *   ; & | ` $( ) < > or a newline, so a pattern never covers a second command chained after it, nor # ' " \ { }:
 *   none of the entry's own text after a `*` can turn into a comment, a quoted word or a brace expansion.
 * - The list is written by someone else (a client repo's .pi/project.json, the owner's .pi-task/project.json),
 *   so it is used only after you approve that exact list once, like the gate's commands (lib/gate-core.ts).
 *   The approvals live in the state folder (allow-approvals.json), which no agent writes. Any change asks again.
 * - It never covers NEVER_ALLOWED (git push, production, sudo, protected config…), the rules that deny
 *   outright, the main checkout or the hook: those are checked before it and asked or blocked as always.
 * - A pass is written to the ledger: decision "auto-allowed", by "project-allow", with the file.
 *
 * The global list: `allowCommands` in your own atrium.json (lib/config.ts), for every project.
 * - Same matching as above. Checked before the project's list.
 * - install.sh adds DEFAULT_ALLOW_COMMANDS (default-allow-commands.json) once, when atrium.json has none, and records
 *   that exact list as approved, so the list you installed is never asked about. Yours ("allowCommands": [] too)
 *   is never changed.
 * - An agent can change atrium.json only through a dialog that names the file, not what changed (writing outside
 *   the project, or protected-config for the shell). So a list that differs from the approved one asks once,
 *   showing the whole list, like a project's. Your own edit asks once too.
 * - It never covers GLOBAL_NEVER_ALLOWED: NEVER_ALLOWED and secrets (.env, keys, credentials), nor what is
 *   checked before it (rules that deny outright, the main checkout, the hook).
 * - A pass: decision "auto-allowed", by "global-allow", with the file and the entry.
 * No pi imports: plain node.
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { STATE_DIR } from "./common.ts";

/** Rules no allowlist entry can waive: each is asked (or blocked) every time. */
export const NEVER_ALLOWED = new Set([
	"engine-write",
	"engine-auth",
	"engine-git-config",
	"git-push",
	"production",
	"sudo",
	"curl-sh",
	"hc-keys",
	"hc-force",
	"hc-server",
	"protected-config",
	"protected-data",
]);

/** What the global list (atrium.json) never covers, on top of NEVER_ALLOWED: reading or writing secrets. */
export const GLOBAL_NEVER_ALLOWED = new Set([...NEVER_ALLOWED, "secrets"]);

/** The list install.sh puts in atrium.json when it has no allowCommands; each entry with why it is safe. */
export const DEFAULT_ALLOW_COMMANDS: { command: string; why: string }[] = JSON.parse(
	readFileSync(new URL("./default-allow-commands.json", import.meta.url), "utf8"),
);

/** The key the global list's approval is kept under: the settings file's full path (install.sh writes the same). */
export function globalAllowKey(configFile: string): string {
	return resolve(configFile);
}

const APPROVALS = join(STATE_DIR, "allow-approvals.json");

/** Whether the setting is a list of non-empty strings; the error to show otherwise. */
export function checkAllowCommands(v: unknown): string | undefined {
	if (!Array.isArray(v) || !v.every((c) => typeof c === "string" && c.trim() !== "")) return "allowCommands 必須是非空字串的陣列";
	return undefined;
}

/** Whether one entry covers the whole command. */
export function allowMatches(pattern: string, command: string): boolean {
	const re = new RegExp(
		`^${pattern
			.trim()
			.split("*")
			.map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
			.join("[^;&|`$()<>\\n#'\"\\\\{}]*")}$`,
	);
	return re.test(command.trim());
}

export function allowFingerprint(commands: string[]): string {
	return createHash("sha256").update(JSON.stringify(commands)).digest("hex");
}

function load(): Record<string, string> {
	try {
		return JSON.parse(readFileSync(APPROVALS, "utf8")) as Record<string, string>;
	} catch {
		return {};
	}
}

/** Whether this exact list from this file was approved. */
export function allowApproved(file: string, commands: string[]): boolean {
	return load()[file] === allowFingerprint(commands);
}

/** Record that the person approved this exact list from this file. */
export function recordAllowApproval(file: string, commands: string[]): void {
	const all = load();
	all[file] = allowFingerprint(commands);
	mkdirSync(STATE_DIR, { recursive: true, mode: 0o700 });
	writeFileSync(APPROVALS, JSON.stringify(all, null, 2), { mode: 0o600 });
}

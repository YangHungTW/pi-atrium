/**
 * Asks of the secrets rule the person approved to stop (B5; B4, hc-remote's ssh, is in rules.ts): a line that only
 * looks whether a secret file is there. Every simple command naming a secret path is ls, stat, test -e/-f/-d or
 * [ -e … ]; every other one is echo, printf, true, false or : (or one of those checks); no redirect but to
 * /dev/null or a file descriptor; each program a bare name or in /bin, /usr/bin (rules.ts knownProgram); and the line is not hard to read (rules.ts hardToRead: unsure, $, backticks,
 * braces, globs, pipes, a program that runs text…). Any role, any folder.
 *
 * No pi imports: plain node.
 */
import { hardToRead, knownProgram, SECRET_FILES, simpleCommands } from "./rules.ts";

/** The ledger's reason (after the rule's id): secrets:exists-only. */
export const EXISTS_ONLY = "exists-only";

/** Redirects that write no file (2>/dev/null, 2>&1, >&2): taken out before reading the words. */
const NO_FILE = /(^|[\s;|&(])\d*(>>?\s*\/dev\/null|>&(\d+|-))(?=$|[\s;|&)])/g;
const EXISTS = new Set(["ls", "stat", "test", "[", "[["]);
const QUIET = new Set(["echo", "printf", "true", "false", ":"]);

/** Whether the command only asks whether secret files are there, reading none of them. */
export function existsOnly(command: string): boolean {
	if (hardToRead(command)) return false;
	let secret = false;
	for (const words of simpleCommands(command.replace(NO_FILE, "$1"))) {
		const program = knownProgram(words[0]!); // a bare name or /bin, /usr/bin: not .pi-task/tmp/ls (a copied cat)
		if (!program) return false;
		if (words.some((w) => /[<>]/.test(w))) return false;
		if (SECRET_FILES.test(words.join(" "))) {
			if (!EXISTS.has(program)) return false;
			if (program !== "ls" && program !== "stat" && !words.slice(1).every((w) => !w.startsWith("-") || /^-[efd]$/.test(w))) return false;
			secret = true;
		} else if (!EXISTS.has(program) && !QUIET.has(program)) return false;
	}
	return secret;
}

/** Why this hit of `ruleId` is not asked (EXISTS_ONLY), or undefined: ask as before. */
export function relaxReason(ruleId: string, command: string): string | undefined {
	return ruleId === "secrets" && existsOnly(command) ? EXISTS_ONLY : undefined;
}

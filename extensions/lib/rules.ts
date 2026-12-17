/**
 * The permission rules, shared by permission-gate (every role) and admin (its own stricter flow).
 */
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { isWithin } from "./common.ts";
import { dataDir, engineAuthDir, engineMode } from "./config.ts";
import { flowDir } from "./flow-store.ts";

/**
 * The flow store's directory (flow-store.ts flowDir): the asks and their answers. Agents never write it,
 * not even with your approval: an answer written there would read as yours.
 */
export function flowStoreDir(): string {
	return resolve(flowDir());
}

/**
 * What counts as a shell write for protected-config and protected-data: a write program, or a redirect. Not a
 * redirect to /dev/null or to a file descriptor (2>/dev/null, >>/dev/null, 2>&1, >&-): those write no file.
 * Anything else after > (a path, a variable, /dev/null with more after it) is a write, as before.
 */
const WRITE = String.raw`(>(?!>?\s*\/dev\/null(?=[\s;|&)\`]|$)|&(\d+|-)(?=[\s;|&)\`]|$))|\btee\b|\bmv\b|\bcp\b|\brm\b|\bln\b|\bchmod\b|\bsed\s+-i\b|\bperl\s+-[a-z]*i)`;
/** pi-atrium's, pi's and herdr's settings and data under the home folder (protected-config). */
const CONFIG_PATH = String.raw`(\.pi\/(memory|atrium|atrium-state|atrium-plugins|atrium\.env|atrium\.json|atrium-credentials\.env|kit|kit-state|kit\.env|board|agent|impossible\.json)|herdr-core\/|herdr-app\/)`;

/**
 * Shell writes into one office's data root (PI_ATRIUM_DATA) and into the flow store are asked, like
 * those into ~/.pi. The flow store needs its own entry only where neither covers it (PI_ATRIUM_FLOW
 * elsewhere): under ~/.pi it is protected-config's.
 */
function dataRules(): BashRule[] {
	const data = dataDir();
	const flow = flowStoreDir();
	const dirs = [...(data ? [data] : []), ...((data && isWithin(flow, data)) || isWithin(flow, join(homedir(), ".pi")) ? [] : [flow])];
	if (!dirs.length) return [];
	const dir = `(${dirs.map((d) => d.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`;
	return [
		{
			id: "protected-data",
			label: "用 shell 改這個 office 的 pi-atrium 資料（PI_ATRIUM_DATA）或確認紀錄（flow/）",
			pattern: new RegExp(`${dir}(\\/|\\s|$)[^|;&]*${WRITE}|${WRITE}[^|;&]*${dir}(\\/|\\s|$)`),
		},
	];
}

export interface BashRule {
	id: string;
	label: string;
	/** Whether a command hits the rule: a RegExp, or a check of its own (git-push). */
	pattern: { test(command: string): boolean };
	/** "deny": blocked outright, no dialog, not even with the person's approval. Absent: the person is asked. */
	severity?: "deny";
}

// ---- git push: split the command, then read each git invocation ------------------------------------

/** git's global options that take the next word as their value (written without "="). */
const GIT_VALUE_OPTIONS = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--super-prefix", "--config-env", "--attr-source", "--list-cmds"]);
/** git subcommands that push. */
const GIT_PUSH = new Set(["push", "send-pack", "push-to-checkout"]);
const SUBTREE_COMMANDS = new Set(["add", "merge", "split", "pull", "push"]);
/** Words that run the command after them: skipped to find the program. */
const RUNNERS = new Set(["command", "env", "exec", "nohup", "time", "!", "{", "then", "do", "else", "if", "while", "until"]);
/** env's options that take the next word as their value. */
const ENV_VALUE_OPTIONS = new Set(["-u", "--unset", "-C", "--chdir"]);
/**
 * Programs, and git subcommands, whose arguments the reading below takes as text: "git push" in them alone is
 * no push it can see (grep "git push" README.md, git commit -m "fix git push"). This only keeps the reading from
 * adding asks: whatever the old rule matches is asked anyway (isGitPush), so nothing here lets a command through.
 */
const ARGS_AS_TEXT = new Set(["echo", "printf", "grep", "egrep", "fgrep", "rg", "ag", "ack", "cat", "less", "more", "head", "tail", "man", "wc", "sort", "uniq", "cut", "tr", "ls", "diff", "file", "stat", "which", "type", "test", "[", "[[", "true", "false", ":"]);
const GIT_ARGS_AS_TEXT = new Set(["commit", "log", "grep", "show", "tag", "stash", "notes", "shortlog", "status", "diff"]);

/**
 * The simple commands in a shell command line, each as its words with the quotes taken off. It splits at
 * ; & | and newlines, and at $( ) ( ) and backticks (also inside double quotes, where the shell runs
 * them too), never inside quotes otherwise. Not a shell parser: variables, eval or a quote in the middle
 * of a word are not followed (see README, the permission gate).
 */
export function simpleCommands(line: string): string[][] {
	return scan(line).out;
}

/** The simple commands of a line that read another's output: what comes right after a | (or |&), not after ||. */
export function pipedInto(line: string): string[][] {
	return scan(line).piped;
}

/** \r, NBSP and every other blank bash does not split at (rule odd-blank): never read, blocked. */
export const ODD_BLANK = /[^\S \t\n]/;

/**
 * Whether simpleCommands may read the line otherwise than bash: a comment (# at the start of a word: a quote in
 * it would join lines bash runs), a backslash before a newline, $' $" ${ $[, a here-document (<<), <( ) >( ),
 * an extglob @( !( +( *( ?(, a history expansion (!x), an odd blank. A reading that lets a command through
 * (routine.ts, envListing, main-checkout's reads) never holds on such a line; one that adds asks reads it flat too.
 */
export function unsure(line: string): boolean {
	return ODD_BLANK.test(line) || /\bIFS\b/.test(line) || scan(line).unsure; // $IFS: words split where the text shows none
}

/** The line with $'…' decoded, quotes, backslashes and odd blanks taken off: a second way to read an unsure line. */
function flat(line: string): string {
	const esc = (e: string) =>
		/^[xuU]/.test(e) ? String.fromCodePoint(Math.min(parseInt(e.slice(1), 16) || 0, 0x10ffff)) : /^[0-7]/.test(e) ? String.fromCharCode(parseInt(e, 8)) : ({ n: "\n", t: "\t" } as Record<string, string>)[e] ?? e;
	return line
		.replace(/\$'((?:[^'\\]|\\[^])*)'/g, (_, s: string) => s.replace(/\\(x[0-9a-fA-F]{1,2}|u[0-9a-fA-F]{1,4}|U[0-9a-fA-F]{1,8}|[0-7]{1,3}|[^])/g, (_m, e: string) => esc(e)))
		.replace(/[\\'"]/g, "")
		.replace(/[^\S \t\n]/g, " ");
}

/** A reading that adds asks: on the line, and on an unsure line flat as well. */
const bothWays = (read: (line: string) => boolean) => (line: string) => read(line) || (unsure(line) && read(flat(line)));

function scan(line: string): { out: string[][]; unsure: boolean; piped: string[][] } {
	const out: string[][] = [];
	const piped: string[][] = [];
	let afterPipe = false;
	let doubt = false;
	const opened: { close: ")" | "`"; quote: '"' | null }[] = [];
	let quote: "'" | '"' | null = null;
	let words: string[] = [];
	let word = "";
	let inWord = false;
	const endWord = () => {
		if (inWord) words.push(word);
		word = "";
		inWord = false;
	};
	const endCommand = () => {
		endWord();
		if (words.length) {
			out.push(words);
			if (afterPipe) piped.push(words);
			afterPipe = false;
		}
		words = [];
	};
	for (let i = 0; i < line.length; i++) {
		const c = line[i]!;
		if (quote === "'") {
			if (c === "'") quote = null;
			else word += c;
			continue;
		}
		const next = line[i + 1] ?? "";
		if ((c === "\\" && next === "\n") || (c === "$" && next !== "" && "'\"{[".includes(next)) || (c === "!" && next !== "" && !" \t\n=\"".includes(next))) doubt = true;
		if (c === "\\") {
			word += line[i + 1] ?? "";
			inWord = true;
			i++;
			continue;
		}
		if (c === "$" && line[i + 1] === "(") {
			opened.push({ close: ")", quote });
			quote = null;
			endCommand();
			i++;
			continue;
		}
		if (c === "`") {
			if (quote === null && opened.at(-1)?.close === "`") quote = opened.pop()!.quote;
			else {
				opened.push({ close: "`", quote });
				quote = null;
			}
			endCommand();
			continue;
		}
		if (quote === '"') {
			if (c === '"') quote = null;
			else word += c;
			continue;
		}
		if ((c === "#" && !inWord) || (c === "(" && /[@!+*?<>]$/.test(word)) || (c === "<" && next === "<")) doubt = true;
		if (c === "'" || c === '"') {
			quote = c;
			inWord = true;
		} else if (c === ")" && opened.at(-1)?.close === ")") {
			quote = opened.pop()!.quote;
			endCommand();
		} else if (";&|\n()".includes(c)) {
			endCommand();
			// a | b, a |& b, a |⏎b: b reads what a writes. Not a || b.
			if (c === "|") afterPipe = next !== "|" && line[i - 1] !== "|";
			else if (!(afterPipe && (c === "\n" || (c === "&" && line[i - 1] === "|")))) afterPipe = false;
		}
		else if (c === " " || c === "\t") endWord();
		else {
			word += c;
			inWord = true;
		}
	}
	endCommand();
	return { out, unsure: doubt, piped };
}

/** Whether the git at words[at] pushes: its global options skipped, then its subcommand. */
function gitPushesAt(words: string[], at: number): boolean {
	let j = at + 1;
	while (j < words.length && words[j]!.startsWith("-")) j += GIT_VALUE_OPTIONS.has(words[j]!) ? 2 : 1;
	const sub = words[j];
	if (sub && GIT_PUSH.has(sub)) return true;
	return sub === "subtree" && words.slice(j + 1).find((w) => SUBTREE_COMMANDS.has(w)) === "push";
}

const isGit = (word: string) => word.split("/").at(-1) === "git";

/** Where the program of a simple command is: after variable assignments and RUNNERS (env's own options too). */
export function programAt(words: string[]): number {
	let i = 0;
	for (let env = false; i < words.length; i++) {
		const w = words[i]!;
		if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(w) || RUNNERS.has(w)) env = w === "env" || (env && !RUNNERS.has(w));
		else if (env && w.startsWith("-")) i += ENV_VALUE_OPTIONS.has(w) ? 1 : 0;
		else break;
	}
	return i;
}

/** Whether words[from, to) hold a git that pushes, or a command line that does (read again with isGitPush). */
function pushesAmong(words: string[], from: number, to: number): boolean {
	for (let k = from; k < to; k++) {
		const w = words[k]!;
		if ((isGit(w) && gitPushesAt(words, k)) || (/[ \t\n]/.test(w) && isGitPush(w.replace(/^[A-Za-z_][A-Za-z0-9_]*=/, "")))) return true;
	}
	return false;
}

/**
 * Whether one simple command pushes with git: git with a subcommand that pushes, or a git that pushes or a
 * command line that does among the values of variables set before it (GIT_PAGER="git push" git log), git's
 * global options (-c core.pager=…, -c alias.x='!git push') or the arguments of the program (xargs, nice,
 * bash -c, eval, ssh, git submodule foreach, git rebase -x…; not those of ARGS_AS_TEXT).
 */
function pushesWithGit(words: string[]): boolean {
	const i = programAt(words);
	if (i >= words.length) return false;
	if (pushesAmong(words, 0, i)) return true;
	const program = words[i]!;
	if (isGit(program)) {
		if (gitPushesAt(words, i)) return true;
		let j = i + 1;
		while (j < words.length && words[j]!.startsWith("-")) j += GIT_VALUE_OPTIONS.has(words[j]!) ? 2 : 1;
		if (pushesAmong(words, i + 1, Math.min(j, words.length))) return true;
		return !GIT_ARGS_AS_TEXT.has(words[j] ?? "") && pushesAmong(words, j + 1, words.length);
	}
	return !ARGS_AS_TEXT.has(program.split("/").at(-1)!) && pushesAmong(words, i + 1, words.length);
}

/** The old rule, a plain match on the words: whatever it asked is asked still. */
export const OLD_GIT_PUSH = /\bgit\s+push(\s|$)/;

/** The reading alone: any of its simple commands pushes with git, however git's options are written. */
function isGitPushParsed(line: string): boolean {
	return simpleCommands(line).some(pushesWithGit);
}

/**
 * Whether a command line pushes with git: the old rule matches, or the reading above finds a push the old rule
 * cannot see (git -C x push, xargs git push, bash -c "git push"…). Nothing the old rule matched is let through.
 */
export const isGitPush = bothWays((line) => OLD_GIT_PUSH.test(line) || isGitPushParsed(line));

// ---- what a reading that lets a command through cannot pin down (hc-remote's ssh) ---------------------------

/** Programs that run text as a command, or a command built from their input or arguments. */
const RUNS_TEXT = new Set(
	(
		"sh bash zsh dash ksh fish csh tcsh busybox eval exec source . xargs parallel find watch sudo doas su ssh nice timeout nohup script awk gawk perl python python3 ruby node deno bun php osascript make npx caffeinate env command builtin time cd pushd popd at batch crontab trap" +
		" export hash declare typeset readonly local enable alias unalias set shopt unset function let read mapfile readarray getopts select"
	).split(" "),
);

/**
 * A program's name when the word names it by name: a bare name or one in /bin, /usr/bin. Any other path
 * (.pi-task/tmp/grep, ./echo) is not known: undefined. What changes which program a bare name runs on the line makes
 * it hard to read (hardToRead).
 */
const knownProgram = (word: string): string | undefined => (/^(\/usr)?\/bin\/[^/]+$/.test(word) ? word.split("/").at(-1) : word.includes("/") ? undefined : word);
/** A redirect that writes a file (not /dev/null, not 2>&1), or a pipe: text could become a command elsewhere. */
const WRITES_OR_PIPES = /(>(?!>?\s*\/dev\/null(?=[\s;|&)]|$)|&(\d+|-)(?=[\s;|&)]|$))|(^|[^|])\|(?!\|))/;

/** Whether a $ stands outside single quotes: a variable, $'…' or $( ), whose value the text does not show. */
function hasExpansion(line: string): boolean {
	let quote: "'" | '"' | null = null;
	for (let i = 0; i < line.length; i++) {
		const c = line[i]!;
		if (quote === "'") {
			if (c === "'") quote = null;
		} else if (c === "\\") i++;
		else if (c === "$") return true;
		else if (c === '"') quote = quote ? null : '"';
		else if (c === "'" && !quote) quote = "'";
	}
	return false;
}

/**
 * Whether a reading that lets a command through must not hold on this line: unsure (a comment, \⏎, $'…', $[, <<,
 * <( ), IFS…), $( ), backticks, a variable, braces ({a,b}: bash expands them), a glob, a redirect into a file or a
 * pipe, or a simple command with anything in front of its program (assignments, env, nohup…) or a program that
 * runs text (shells, eval, xargs, find, cd, python, node, perl…). Then such readings are off: the rules ask as before.
 */
export function hardToRead(line: string): boolean {
	if (unsure(line) || /<<|`|\$\(|[<>]\(|[{}]/.test(line) || WRITES_OR_PIPES.test(line) || hasExpansion(line)) return true;
	// what changes which program a bare name runs: PATH (printf -v PATH, [[ PATH=1 -eq 1 ]], (( PATH=1 ))…), bash's
	// hash and alias tables, a function name ()
	if (/\bPATH\b|\bBASH_(CMDS|ALIASES|FUNC)|\(\s*\)/.test(line)) return true;
	return simpleCommands(line).some(
		(words) =>
			programAt(words) !== 0 ||
			RUNS_TEXT.has(words[0]!.split("/").at(-1)!) ||
			words.some((w) => (!/^(\[\[?|\]\]?)$/.test(w) && /[*?[]/.test(w)) || /^-(eq|ne|lt|le|gt|ge)$/.test(w)) || // [[ … -eq … ]] evaluates and assigns
			(words[0]!.split("/").at(-1) === "printf" && words.some((w) => /^-[^-]*v/.test(w))), // printf -v sets a variable
	);
}

// ---- hc-remote's ssh: only ssh that runs ---------------------------------------------------------------

/** The old hc-remote match on ssh: whatever it did not match is not asked as ssh now either. */
export const OLD_SSH = /\bssh\s+(?!-V\b)\S/;
/** ssh as a word, a path's last part, a value (--rsh=ssh, alias.x=!ssh, -essh): not inside a name (no-real-remote-ssh). */
const isSsh = (word: string) => /(^|[^\w-]|^-[A-Za-z])ssh$/.test(word);
/**
 * Programs whose arguments are only text for B4 (not ARGS_AS_TEXT: rg --pre, sort --compress-program, man -P, less
 * and ack run theirs), and git's subcommands likewise (not git grep -O). Programs whose arguments are file names: ssh
 * as a word among them asks (ln -s /usr/bin/ssh x). Any other program, a path to one, or git subcommand: any ssh in
 * its arguments asks (sed -i 's.^.ssh host;.' run.sh, rg --pre ssh, man -P 'ssh host').
 */
const SSH_TEXT_ONLY = new Set(["echo", "printf", "grep", "egrep", "fgrep", "cat", "head", "tail", "wc", "ls", "stat", "test", "[", "[[", "true", "false", ":"]);
const SSH_GIT_TEXT_ONLY = new Set(["commit", "log", "show", "status", "diff", "tag", "shortlog"]);
const FILE_ARGS = new Set(["chmod", "chown", "cp", "mv", "ln", "mkdir", "touch", "rm", "rmdir", "shellcheck", "file", "basename", "dirname", "realpath", "readlink", "du"]);
const SSH_GIT_FILE_ARGS = new Set(["add", "rm", "mv", "restore"]);

function sshAmong(words: string[], from: number, to: number): boolean {
	for (let k = from; k < to; k++) if (isSsh(words[k]!) || (/[ \t\n;&|()]/.test(words[k]!) && runsSsh(words[k]!))) return true;
	return false;
}

/** Whether one simple command runs ssh: as its program, in front of it, or among the arguments of a program that does not take them as text. */
function sshIn(words: string[]): boolean {
	const i = programAt(words);
	if (sshAmong(words, 0, i)) return true;
	if (i >= words.length) return false;
	const program = words[i]!;
	if (isSsh(program)) return words[i + 1] !== "-V";
	const name = knownProgram(program);
	if (name === "git") {
		let j = i + 1;
		while (j < words.length && words[j]!.startsWith("-")) j += GIT_VALUE_OPTIONS.has(words[j]!) ? 2 : 1;
		if (sshAmong(words, i + 1, Math.min(j, words.length))) return true;
		// git log / show / diff --output=<file> writes the text (--format='ssh host') into a file: not only text
		const text = SSH_GIT_TEXT_ONLY.has(words[j] ?? "") && !words.some((w) => /^(--o|-o)/.test(w));
		return readsSsh(words, j, text, SSH_GIT_FILE_ARGS.has(words[j] ?? ""));
	}
	return readsSsh(words, i, !!name && SSH_TEXT_ONLY.has(name), !!name && FILE_ARGS.has(name));
}

/** The arguments after words[at]: only text, file names (ssh as a word asks), or anything else (any ssh asks). */
function readsSsh(words: string[], at: number, text: boolean, files: boolean): boolean {
	if (text) return false;
	return files ? sshAmong(words, at + 1, words.length) : words.slice(at + 1).some((w) => w.includes("ssh"));
}

const runsSsh = (line: string): boolean => simpleCommands(line).some(sshIn);

/**
 * hc-remote's ssh: the old match, and then ssh runs (ssh host, /usr/bin/ssh, git -c core.sshCommand=ssh, rsync -e ssh),
 * or the line is hard to read (env ssh, xargs ssh, bash -c 'ssh …', ssh $H). ssh only inside a name
 * (test/no-real-remote-ssh) or as text (grep 'ssh host', git commit -m "… ssh …") is not asked.
 */
export function isRemoteSsh(line: string): boolean {
	return OLD_SSH.test(line) && (hardToRead(line) || runsSsh(line));
}

const HC_ON = /\bhc\s+(run|exec|file|put|attach)\b[^|;&]*\s--on\b|\bhc\s+machine\s+(add|login|rm)\b/;

/** The rule's pattern: test is HC_ON or isRemoteSsh, exec the old plain match (the ledger's `match`). */
class HcRemote extends RegExp {
	override test(line: string): boolean {
		return HC_ON.test(line) || isRemoteSsh(line);
	}
}

// ---- rm -r: the plain match, and the reading (quotes, backslashes, braces, options after the targets) ----------

export const RM_RE = /\brm\s+(-[a-zA-Z]*[rR][a-zA-Z]*|--recursive)\b/;
const recursive = (w: string) => /^-[a-zA-Z]*[rR][a-zA-Z]*$/.test(w) || (w.length > 2 && "--recursive".startsWith(w));

/** A word's brace expansion ({a,b}, {a..c}), as far as the rm reading needs it; undefined past 1024 words. */
function braces(w: string): string[] | undefined {
	for (let i = w.indexOf("{"); i >= 0; i = w.indexOf("{", i + 1)) {
		const cuts = [i];
		for (let j = i + 1, depth = 1; j < w.length; j++) {
			if (w[j] === "{") depth++;
			else if (w[j] === "," && depth === 1) cuts.push(j);
			else if (w[j] === "}" && --depth === 0) {
				const inner = w.slice(i + 1, j);
				const range = /^(.)\.\.(.)$/.exec(inner);
				const [a, b] = range ? [range[1]!.charCodeAt(0), range[2]!.charCodeAt(0)] : [0, 0];
				const alts = cuts.length > 1 ? [...cuts, j].slice(1).map((c, n) => w.slice(cuts[n]! + 1, c)) : range ? Array.from({ length: Math.abs(b - a) + 1 }, (_, n) => String.fromCharCode(Math.min(a, b) + n)) : undefined;
				if (!alts) break;
				const all: string[] = [];
				for (const alt of alts) {
					const more = braces(w.slice(0, i) + alt + w.slice(j + 1));
					if (!more || all.push(...more) > 1024) return undefined;
				}
				return all;
			}
		}
	}
	return [w];
}

/** Whether a simple command runs rm with a recursive option anywhere before -- (as program, or among the arguments of one that is no ARGS_AS_TEXT). */
function rmRecursiveIn(words: string[]): boolean {
	const ws: string[] = [];
	for (const w of words) {
		const e = braces(w);
		if (!e) return true;
		ws.push(...e);
	}
	const i = programAt(ws);
	const text = ARGS_AS_TEXT.has(ws[i]?.split("/").at(-1) ?? "");
	// an option from a variable, $( ) or a backtick ($Q, see isRmRecursive) may be -r: asked
	const after = (k: number) => ws.slice(k + 1, ws.indexOf("--", k) < 0 ? undefined : ws.indexOf("--", k)).some((w) => recursive(w) || w.includes("$"));
	return ws.some((w, k) => (k <= i || !text) && ((w.split("/").at(-1) === "rm" && after(k)) || /(^|\/)rm\$/.test(w) || (/[ \t\n]/.test(w) && isRmRecursive(w))));
}

/**
 * Whether a command line deletes recursively with rm: the plain match, or the reading, which also sees "rm" -rf,
 * r\m -rf, {rm,-rf,x}, rm x -rf (GNU rm), rm --rec, and on an unsure line the flat text ($'\x72m' -rf, a comment's quotes).
 */
export const isRmRecursive: (line: string) => boolean = bothWays(
	(line) => RM_RE.test(line) || simpleCommands(line).some(rmRecursiveIn) || simpleCommands(line.replace(/\$\(|`/g, "$Q")).some(rmRecursiveIn),
);

/** The rule's pattern: test is isRmRecursive, exec the plain match (the ledger's `match`). */
class RmRecursive extends RegExp {
	override test(line: string): boolean {
		return isRmRecursive(line);
	}
}

// ---- the engine's write commands and its tokens: never run by an agent --------------------------------

/** Programs of the engine interface (bin/pi-atrium, extensions/lib/engine-cli.ts), by their last path part. */
const ENGINE_PROGRAMS = new Set(["pi-atrium", "engine-cli.ts", "engine-cli.js", "engine-cli"]);
/** Its commands that write: what the person decides or answers, what atrium dispatches or reports. */
const ENGINE_WRITES = new Set(["decide", "answer", "dispatch", "report"]);
/** The plain match on the words (as OLD_GIT_PUSH is for git push): whatever it matches is denied. */
export const ENGINE_WRITE_RE = /(?:^|[\s/'"`=;&|(])(?:pi-atrium|engine-cli(?:\.[jt]s)?)['"]?(?:\s+-\S+)*\s+['"]?(?:decide|answer|dispatch|report|engine\s+pair)\b/;

/** Whether the engine program at words[at] is given a write command (its options skipped): decide…, engine pair. */
function engineWriteAt(words: string[], at: number): boolean {
	const rest = words.slice(at + 1).filter((w) => !w.startsWith("-"));
	return ENGINE_WRITES.has(rest[0] ?? "") || (rest[0] === "engine" && rest[1] === "pair");
}

/**
 * Whether a command line runs a write command of the engine interface: the plain match, or the reading
 * (simpleCommands): the engine program anywhere among the words (node engine-cli.ts decide, xargs pi-atrium
 * answer, env … pi-atrium dispatch), or a command line among them that does (bash -c "pi-atrium report").
 */
export const isEngineWrite: (line: string) => boolean = bothWays(
	(line) =>
		ENGINE_WRITE_RE.test(line) ||
		// only words simpleCommands splits again ([ \t\n]): a word with \r or NBSP alone came back whole, endlessly
		simpleCommands(line).some((words) => words.some((w, k) => (ENGINE_PROGRAMS.has(w.split("/").at(-1)!) && engineWriteAt(words, k)) || (/[ \t\n]/.test(w) && isEngineWrite(w)))),
);

/** The engine's token hashes (config.ts engineAuthDir): its path, or a path part named engine-auth. */
function engineAuthPattern(): RegExp {
	const dir = engineAuthDir().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	return new RegExp(`${dir}(\\/|\\s|$|['"])|(^|[\\s'"=:/<>])engine-auth(\\/|\\s|$|['"])`);
}

/**
 * Engine mode: git settings that undo the second layer against push (lib/engine-git.ts): a remote's own
 * pushurl, another pushInsteadOf, or GIT_CONFIG_* set by the command.
 */
const ENGINE_GIT_CONFIG = /pushurl|pushinsteadof|\bGIT_CONFIG(_[A-Z0-9_]+)?\b/i;

/** The secrets rule's two parts: files and commands that hold or show a secret, and listing the environment. */
export const SECRET_FILES =
	/(^|[\s'"=/<>])\.env(?!\.(example|sample|template|dist)\b)(\.[\w.-]+)?(\s|$|['"])|\.aws\/(credentials|config|sso)|\.ssh\/|\.netrc\b|\.docker\/config\.json|\.config\/gh\/|\.pi\/agent\/auth\.json|\.pi\/(atrium|kit|atrium-credentials)\.env|\bmaster\.key\b|config\/credentials\/[\w.-]+\.key\b|\.(pem|p12|pfx)\b|\bid_(rsa|ed25519|ecdsa)\b|\bsecurity\s+find-(generic|internet)-password\b|\bcredentials:(show|edit)\b/;
/**
 * printenv, and a bare `env` at the start of the line. Asked like the rest of the secrets rule, except where
 * the bash tool's environment is the listed one and nothing else (permission-gate.ts, routine.ts envListing).
 */
export const ENV_LISTING = /\bprintenv\b|^\s*env\s*($|\|)/;

export const BASH_RULES: BashRule[] = [
	// before engine-write: such a line used to overflow its reading (blocked, unrecorded); now blocked and recorded
	{ id: "odd-blank", label: "指令裡有 \\r、NBSP 這類 bash 不當空白的字元（規則看不準）", pattern: ODD_BLANK, severity: "deny" },
	{ id: "engine-write", label: "執行引擎介面的寫入指令（decide、answer、dispatch、report、engine pair）", pattern: { test: isEngineWrite }, severity: "deny" },
	{ id: "engine-auth", label: "讀寫引擎的 token 雜湊檔（engine-auth）", pattern: engineAuthPattern(), severity: "deny" },
	...(engineMode() ? [{ id: "engine-git-config", label: "在引擎模式改 git 的推送設定（pushurl、pushInsteadOf、GIT_CONFIG_*）", pattern: ENGINE_GIT_CONFIG, severity: "deny" as const }] : []),
	{ id: "rm-recursive", label: "遞迴刪除檔案", pattern: new RmRecursive(RM_RE.source) },
	// engine mode: atrium pushes and opens the PR; an agent's push is denied (and its git cannot push: lib/engine-git.ts)
	{ id: "git-push", label: "git push", pattern: { test: isGitPush }, ...(engineMode() ? { severity: "deny" as const } : {}) },
	{
		id: "git-destructive",
		label: "會丟掉變更的 git 指令",
		pattern: /\bgit\s+(reset\s+--hard|clean\s+-[a-zA-Z]*f[a-zA-Z]*|branch\s+-D|worktree\s+remove\s+--force|stash\s+(drop|clear))\b/,
	},
	{ id: "sudo", label: "sudo", pattern: /\bsudo\b/ },
	{ id: "curl-sh", label: "下載後直接執行", pattern: /\b(curl|wget)\b[^|;&]*\|\s*(sudo\s+)?(ba|z|da)?sh\b/ },
	{
		id: "production",
		label: "動到 production",
		pattern: /\b(RAILS_ENV|RACK_ENV|NODE_ENV|APP_ENV)=prod(uction)?\b|--env[= ]prod(uction)?\b|\bkamal\s+deploy\b|\bcap\s+production\b/,
	},
	{
		id: "db-destructive",
		label: "破壞性資料庫指令",
		pattern: /\bdb:(drop|reset|schema:load|truncate_all)\b|\bDROP\s+(TABLE|DATABASE)\b|\bTRUNCATE\s+TABLE\b/i,
	},
	{
		id: "secrets",
		label: "讀寫機密檔（.env、金鑰、雲端憑證）",
		pattern: new RegExp(`${SECRET_FILES.source}|${ENV_LISTING.source}`),
	},
	{
		id: "cloud-cli",
		label: "使用雲端 / 基礎設施 CLI（會用到你的權限）",
		pattern:
			/(^|[\s;&|(])(aws|gcloud|az)\s+(?!sts\s+get-caller-identity\b|sso\s+login\b|--version\b)\S|\bkubectl\s+(apply|delete|create|edit|exec|scale|rollout|patch|replace|drain)\b|\bterraform\s+(apply|destroy|import|state\s+rm)\b|\bpulumi\s+(up|destroy)\b/,
	},
	{
		id: "github-write",
		label: "在 GitHub、GitLab 上做寫入動作",
		pattern:
			/\bglab\s+(mr\s+(create|merge|close|approve|update|note|delete)|repo\s+(create|delete|archive|fork)|release|variable|auth\s+login|api\b.*(-X|--method)\s*(POST|PUT|PATCH|DELETE))\b|\bgh\s+(repo\s+(create|delete|edit|rename|archive|fork)|pr\s+(create|merge|close|edit|comment|review)|issue\s+(create|close|delete|edit|comment)|release|secret|variable|workflow\s+(run|enable|disable)|run\s+(rerun|cancel|delete)|gist|ssh-key|auth\s+(token|refresh)|api\b.*(-X|--method)\s*(POST|PUT|PATCH|DELETE))\b/,
	},
	{
		id: "exfiltration",
		label: "把資料傳到外部",
		pattern:
			/\bcurl\b[^|;&]*(\s(-d|--data[\w-]*|-F|--form|-T|--upload-file)(\s|=|@)|\s-X\s*(POST|PUT|PATCH))|\bwget\b[^|;&]*--post-(data|file)|\b(scp|sftp)\s|\brsync\b[^|;&]*\s[\w.-]+@?[\w.-]+:|\b(nc|ncat|netcat|socat)\s|\b(ngrok|cloudflared)\s/,
	},
	{
		id: "hc-remote",
		label: "在其他機器上執行（herdr、ssh）",
		pattern: new HcRemote(`${OLD_SSH.source}|${HC_ON.source}`),
	},
	{ id: "hc-keys", label: "對其他 agent 按鍵（可能代為核准）", pattern: /\bhc\s+keys\b/ },
	{ id: "hc-force", label: "強制送訊息給 blocked 的 agent", pattern: /\bhc\s+send\b.*\s--force\b/ },
	{ id: "hc-server", label: "停止或重啟 herdr core", pattern: /\bhc\s+server\s+(stop|restart)\b/ },
	{
		id: "protected-config",
		label: "用 shell 改 pi-atrium、pi 設定、專案記憶或 herdr 設定",
		pattern: new RegExp(String.raw`${CONFIG_PATH}[^|;&]*${WRITE}|${WRITE}[^|;&]*${CONFIG_PATH}|\bpi\s+(install|remove|uninstall|update|config)\b`),
	},
	...dataRules(),
];

/** Files whose contents must not reach the model without your approval. */
export function isSecretPath(abs: string): boolean {
	const home = homedir();
	if (/(^|\/)\.env(\.[\w.-]+)?$/.test(abs) && !/\.env\.(example|sample|template|dist)$/.test(abs)) return true;
	if (/\.(pem|p12|pfx|key)$/.test(abs) || /(^|\/)id_(rsa|ed25519|ecdsa)(\.pub)?$/.test(abs)) return true;
	if (/(^|\/)config\/master\.key$/.test(abs) || /(^|\/)config\/credentials\/[^/]+\.key$/.test(abs)) return true;
	const homeSecrets = [".aws", ".ssh", ".netrc", ".docker/config.json", ".config/gh", ".pi/agent/auth.json", ".pi/atrium.env", ".pi/kit.env", ".pi/atrium-credentials.env", ".kube", ".gnupg"];
	if (process.env.PI_ATRIUM_ENV && isWithin(abs, process.env.PI_ATRIUM_ENV)) return true; // one office's atrium.env
	if (isWithin(abs, engineAuthDir())) return true; // the engine's token hashes (denied anyway: permission-gate)
	return homeSecrets.some((p) => isWithin(abs, join(home, p)));
}


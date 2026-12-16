/**
 * The researcher (pi-researcher, q-<id>): answers the owner's question about the project in its main checkout, with no
 * requirement and no worktree, so it sees the project as it is, with its project-level skills and MCP servers.
 *
 * It may run commands (unlike the owner) but changes nothing in the checkout:
 * - write only into <main checkout>/.pi-task/research/ (notes, scripts it runs, ANSWER.md); no edit;
 * - bash: git only to read (log, diff, show, status, …), no file-writing programs or redirects into files, no package
 *   installs. Checked as text, like every bash rule here: the pre-commit hook still refuses a commit on main, and a
 *   script the researcher runs is one it wrote under .pi-task/research/, where it can be read.
 * No pi imports: plain node.
 */
import { join } from "node:path";
import { isReallyWithin, TASK_DIR } from "./common.ts";

/** Where a research's notes, scripts and answer go. */
export const researchDir = (main: string, id?: string) => join(main, TASK_DIR, "research", ...(id ? [id] : []));

/** git subcommands that only read. */
const GIT_READS = new Set([
	"log",
	"show",
	"diff",
	"status",
	"blame",
	"annotate",
	"grep",
	"ls-files",
	"ls-tree",
	"ls-remote",
	"rev-parse",
	"rev-list",
	"describe",
	"shortlog",
	"cat-file",
	"for-each-ref",
	"merge-base",
	"name-rev",
	"whatchanged",
	"show-ref",
	"count-objects",
	"check-ignore",
	"help",
	"version",
]);

/** Subcommands that read only with these arguments (none given counts as reading too). */
const GIT_READS_WITH: Record<string, RegExp> = {
	branch: /^(-a|-r|-v|-vv|--all|--remotes|--list|-l|--show-current|--contains|--no-contains|--merged|--no-merged|--points-at|--sort=\S+|--format=\S+|--column|--no-column|--color|--no-color)$/,
	tag: /^(-l|--list|-n\d*|--contains|--points-at|--merged|--no-merged|--sort=\S+|--format=\S+)$/,
	remote: /^(-v|--verbose|show|get-url|origin)$/,
	stash: /^(list|show)$/,
	worktree: /^(list|--porcelain)$/,
	reflog: /^(show)$/,
};

/** Options of git itself that take a value (git -C dir log). */
const GIT_OPT_VALUE = /^(-C|-c|--git-dir|--work-tree|--namespace|--exec-path)$/;

/** Where a program starts: the line's start, after a separator, `-c '` (sh -c '…'), $( or a wrapper (xargs, env, …). */
const AT_PROGRAM = String.raw`(?:^|[;&|\n(\x60]|\$\(|-c\s+['"]|\b(?:xargs|exec|env|command|time|nice|nohup|sudo)\s+)\s*(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)*`;
const program = (names: string) => new RegExp(`${AT_PROGRAM}(?:\\S*/)?(?:${names})(?=\\s|$|[;&|)'"\\x60])`, "g");

/** Programs that write files (tar only when it creates or extracts; sed and perl only in place). */
const FILE_WRITERS = program("tee|cp|mv|rm|rmdir|touch|mkdir|ln|install|dd|truncate|chmod|chown|chgrp|rsync|patch|unzip|gunzip|shred|mkfifo|mktemp");
const TAR_WRITES = new RegExp(`${AT_PROGRAM}(?:\\S*/)?tar\\s+(?:-?[a-zA-Z]*[cxru]|--(?:create|extract|append|update))`);
const IN_PLACE = new RegExp(`${AT_PROGRAM}(?:\\S*/)?(?:sed|perl|ruby)\\s+(?:[^;&|\\n]*\\s)?-[a-zA-Z]*i`);
/** Package managers changing what is installed. */
const INSTALLS = new RegExp(
	`${AT_PROGRAM}(?:\\S*/)?(?:(?:npm|pnpm|yarn|bun)\\s+(?:i|install|ci|add|remove|rm|uninstall|update|upgrade|up|link|unlink|publish|dedupe|prune)|(?:pip3?|pipx|uv\\s+pip)\\s+(?:install|uninstall)|uv\\s+(?:add|remove|sync)|gem\\s+(?:install|uninstall|update)|bundle\\s+(?:install|update|add|remove)|brew\\s+(?:install|uninstall|upgrade|reinstall|link)|cargo\\s+(?:install|add|remove|update)|go\\s+(?:install|get|mod\\s+tidy))(?=\\s|$|[;&|)'"\\x60])`,
);
/** A redirect into a file: not 2>/dev/null, 2>&1 or <. */
const NO_FILE_REDIRECT = /\d*>>?\s*\/dev\/(?:null|stdout|stderr)(?=[\s;|&)]|$)|\d*>&\d+|&>\s*\/dev\/null/g;
const FILE_REDIRECT = /(^|[^<0-9&])\d*>>?|&>>?/;
/** The text outside quotes: a > inside '…' or "…" (awk '$1>3', node -e "x=>x") is no redirect. */
const unquoted = (command: string) => command.replace(/'[^']*'|"(?:[^"\\]|\\.)*"/g, "''");
/** The scripts given to a shell with -c (sh -c 'echo x > f'): checked like the command itself. */
const shellScripts = (command: string) => [...command.matchAll(/-c\s+(?:'([^']*)'|"((?:[^"\\]|\\.)*)")/g)].map((m) => m[1] ?? m[2] ?? "");

/** The git invocations in a command: the words after each `git` at a program position, up to the next separator. */
function gitCalls(command: string): string[][] {
	const out: string[][] = [];
	const re = program("git");
	for (let m = re.exec(command); m; m = re.exec(command)) {
		const rest = command.slice(m.index + m[0].length);
		const end = rest.search(/[;&|\n)`]/);
		out.push((end < 0 ? rest : rest.slice(0, end)).split(/\s+/).map((w) => w.replace(/^['"]+|['"]+$/g, "")).filter(Boolean));
	}
	return out;
}

/** Why a git call changes something, or undefined when it only reads. */
function gitWrites(args: string[]): string | undefined {
	let i = 0;
	while (i < args.length && args[i]!.startsWith("-")) i += GIT_OPT_VALUE.test(args[i]!) ? 2 : 1;
	const sub = args[i];
	if (!sub) return undefined;
	if (GIT_READS.has(sub)) {
		// diff and log can write a file with --output
		return args.slice(i + 1).some((a) => a.startsWith("--output")) ? `git ${sub} --output` : undefined;
	}
	const rest = args.slice(i + 1);
	// config reads with --get / --list, whatever names follow
	if (sub === "config") return rest.some((a) => /^(--get|--get-all|--get-regexp|--list|-l)$/.test(a)) ? undefined : "git config";
	// a bare `git stash` is `git stash push`
	if (sub === "stash" && !rest.length) return "git stash";
	const ok = GIT_READS_WITH[sub];
	return ok && rest.every((a) => ok.test(a)) ? undefined : `git ${sub}`;
}

/**
 * Why the researcher may not run `command`, or undefined. Read-only research: no git that changes the repository,
 * no program or redirect that writes a file (write the file with the write tool into .pi-task/research/), no install.
 */
export function researchBashBlock(command: string): string | undefined {
	for (const args of gitCalls(command)) {
		const w = gitWrites(args);
		if (w) return `研究員只讀 git（log、diff、show、status、blame、grep…），不能執行 ${w}。`;
	}
	if (INSTALLS.test(command)) return "研究員不安裝、移除或更新套件。需要安裝才查得到的，寫進答案，交給負責人決定。";
	FILE_WRITERS.lastIndex = 0;
	const writer = FILE_WRITERS.exec(command);
	if (writer || TAR_WRITES.test(command) || IN_PLACE.test(command)) {
		return `研究員不用指令寫檔（${(writer?.[0] ?? "tar / sed -i").trim()}）。筆記和腳本用 write 寫進 ${TASK_DIR}/research/<id>/，要跑的腳本也放那裡。`;
	}
	if ([command, ...shellScripts(command)].some((c) => FILE_REDIRECT.test(unquoted(c).replace(NO_FILE_REDIRECT, "")))) {
		return `研究員不用 > 寫檔。結果直接看輸出；要留下來的用 write 寫進 ${TASK_DIR}/research/<id>/。`;
	}
	return undefined;
}

/** Whether the researcher may write `target` (an absolute path): only inside <main>/.pi-task/research/. */
export function researchMayWrite(target: string, main: string): boolean {
	return isReallyWithin(target, researchDir(main));
}

/**
 * Routine work in a requirement's worktree: which of the permission gate's asks are not asked there.
 *
 * The rules in rules.ts match the command text alone, so everyday steps of a Rails + Docker project ask
 * every time: clearing tmp/cache, resetting the test database, posting to the app on localhost, passing
 * .env to docker compose. Here, and only when the command runs in a linked git worktree (a requirement's,
 * never a main checkout), a hit of a rule is read again, with the command split into its simple
 * commands (rules.ts simpleCommands):
 *
 *   rm-recursive    "rm-in-worktree"     every rm -r is plain rm (or git rm -r), and each of its targets is a path
 *                                        that really stays inside the worktree (symlinks followed): not the
 *                                        worktree itself, not .git, not .pi-task (a folder inside .pi-task is
 *                                        scratch: fine), no .., ~, $ or a glob in its first part
 *                   "rm-in-tmp"          the same, with a target written as an absolute path that really is at
 *                                        least one level below /tmp or $TMPDIR (/tmp/x, never /tmp itself)
 *                   "rm-in-worktree"     also: the rule's words are only the text a search program looks for
 *                                        (grep 'rm -rf' uninstall.sh) or a commit message, in a line that runs
 *                                        no text as a command
 *                                        With cd or pushd in the line, only targets written as absolute paths.
 *   every rule but  "text-only"          the same reading for the other rules (grep "git push" README.md,
 *   the secrets ones                     git commit -m "Ask before ssh host"), wherever in the line: a search
 *                                        and a commit message run nothing. Not secrets: grep reads its file.
 *   db-destructive  "test-db"            every db: task runs with RAILS_ENV=test (or RACK_ENV=test), with no
 *                                        other RAILS_ENV, RACK_ENV or DATABASE_URL beside it; SQL
 *                                        (DROP TABLE, TRUNCATE TABLE) still asks
 *   exfiltration    "local-post"         every match is curl sending only to localhost, 127.x, ::1, 0.0.0.0,
 *                                        *.localhost, host.docker.internal or a service of the worktree's
 *                                        compose file; no proxy, --resolve, --connect-to, -K or -L
 *   secrets         "compose-env-file"   the only secret named is the value of docker (compose)'s --env-file,
 *                                        a .env file (compose reads .env on its own anyway)
 *
 * Each read only takes asks away from what it can show is that routine step: a command with cd / pushd in
 * it (but for the two readings above), a match it cannot pin to one simple command, or anything else it does not
 * recognise is asked as before. A real git push, sudo, production or protected-config command is never excused.
 * A here-document is never read as text (its end is not where it looks in every spelling): asked, as any unsure line.
 *
 * One reading is not about the worktree: envListing(), for `env` and `printenv` where the bash tool's
 * environment is the listed one (lib/shell-env.ts). permission-gate.ts checks that before using it.
 * No pi imports: plain node.
 */
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { isWithin, realPath } from "./common.ts";
import { checkoutOf } from "./main-checkout.ts";
import { BASH_RULES, ENV_LISTING, pipedInto, programAt, RM_RE, SECRET_FILES, simpleCommands, unsure } from "./rules.ts";

/** Why a hit was not asked: the ledger's `reason`. */
export const ROUTINE = {
	"rm-recursive": "rm-in-worktree",
	"db-destructive": "test-db",
	exfiltration: "local-post",
	secrets: "compose-env-file",
} as const;
export type RoutineRule = keyof typeof ROUTINE;
/** rm-recursive's other reason: a target is a scratch folder under /tmp or $TMPDIR. */
export const RM_IN_TMP = "rm-in-tmp";
/** Any rule but the secrets ones: its words are only what a search looks for or a commit message says (textOnly). */
export const TEXT_ONLY = "text-only";
/** secrets' other reason, outside a worktree too (envListing). */
export const ENV_LISTING_REASON = "env-listing";

export interface WorktreeContext {
	/** Where the command runs. */
	cwd: string;
	/** The linked worktree's top folder, symlinks followed. */
	top: string;
	/** Service names in the worktree's compose file (docker DNS names on its network). */
	services: Set<string>;
}

/** The context of a requirement's worktree, when `cwd` is in a linked git worktree; undefined otherwise. */
export function worktreeContext(cwd: string): WorktreeContext | undefined {
	const here = checkoutOf(cwd);
	if (!here || here.main) return undefined;
	const top = realPath(here.top);
	return { cwd, top, services: composeServices(top) };
}

const COMPOSE_FILES = ["compose.yaml", "compose.yml", "docker-compose.yml", "docker-compose.yaml"];

/** The keys right under `services:` in the first compose file there (a plain reading, no YAML parser). */
export function composeServices(dir: string): Set<string> {
	const out = new Set<string>();
	const file = COMPOSE_FILES.map((f) => join(dir, f)).find((f) => existsSync(f));
	if (!file) return out;
	let text = "";
	try {
		text = readFileSync(file, "utf8");
	} catch {
		return out;
	}
	let inServices = false;
	let indent: number | undefined;
	for (const line of text.split("\n")) {
		if (!line.trim() || line.trim().startsWith("#")) continue;
		const lead = line.length - line.trimStart().length;
		if (lead === 0) {
			inServices = /^services:\s*(#.*)?$/.test(line);
			indent = undefined;
			continue;
		}
		if (!inServices) continue;
		indent ??= lead;
		const m = lead === indent ? /^\s+([A-Za-z0-9][A-Za-z0-9._-]*):\s*(#.*)?$/.exec(line) : null;
		if (m) out.add(m[1]!);
	}
	return out;
}

const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
const CHANGES_DIR = new Set(["cd", "pushd", "popd"]);
const base = (w: string) => w.split("/").at(-1)!;

/** The rule's own pattern (BASH_RULES), so this file never drifts from what is asked. */
function rulePattern(id: string): { test(command: string): boolean } | undefined {
	return BASH_RULES.find((r) => r.id === id)?.pattern;
}

/**
 * The simple commands of a line that the rule matches on their own. undefined when the line matches but none
 * of its simple commands does (the match spans commands, or hides where the split cannot see): not routine.
 */
function matching(id: string, command: string): string[][] | undefined {
	const pattern = rulePattern(id);
	if (!pattern) return undefined;
	const hits = simpleCommands(command).filter((words) => pattern.test(words.join(" ")));
	return hits.length ? hits : undefined;
}

// ---- rm -r inside the worktree, or of a scratch folder under /tmp ----------------------------------

/** The scratch roots, symlinks followed (/tmp is /private/tmp on macOS): never one that holds the home folder or the worktree. */
function scratchRoots(ctx: WorktreeContext): string[] {
	const tmp = process.env.TMPDIR;
	return ["/tmp", ...(tmp && isAbsolute(tmp) ? [tmp] : [])]
		.map((d) => realPath(d))
		.filter((d) => d !== "/" && !isWithin(realPath(homedir()), d) && !isWithin(ctx.top, d));
}

/**
 * Where one target of rm -r is, when deleting it is routine: "worktree" (inside it, and not the worktree,
 * .git or .pi-task themselves), "tmp" (an absolute path at least one level below a scratch root); else undefined.
 */
function routineTarget(target: string, ctx: WorktreeContext): "worktree" | "tmp" | undefined {
	if (!target || /^[~-]/.test(target) || /[$`\\]/.test(target)) return undefined;
	const parts = target.split("/").filter((p) => p !== "" && p !== ".");
	if (!parts.length || parts.includes("..")) return undefined;
	if (/[*?[\]{}]/.test(parts[0]!)) return undefined; // rm -rf *, rm -rf {a,..}, /*: too wide to call routine
	// x/{..,a}/y is x/../y to bash, and .* or .? may match .. (bash 3.2): a brace anywhere, or a glob on a dot
	if (parts.some((p) => /[{}]/.test(p) || (/^[.[]/.test(p) && /[*?[\]]/.test(p)))) return undefined;
	// a glob later on: the folder before it is what must be inside
	const fixed: string[] = [];
	for (const p of parts) {
		if (/[*?[\]{}]/.test(p)) break;
		fixed.push(p);
	}
	const absolute = isAbsolute(target);
	const real = realPath(absolute ? join("/", ...fixed) : resolve(ctx.cwd, ...fixed));
	// letter case ignored (macOS): .GIT is .git, and /TMP/WT is a worktree in /tmp/wt
	const low = real.toLowerCase();
	const top = ctx.top.toLowerCase();
	if (isWithin(low, top)) {
		if (!isWithin(real, ctx.top)) return undefined; // the same only in another letter case: not pinned down
		const inside = low === top ? [] : low.slice(top.length + 1).split("/");
		// .pi-task/x is scratch (and .pi-task/tmp/*); .pi-task itself and .pi-task/* are the task's own files
		const ok = inside.length > 0 && inside[0] !== ".git" && (inside[0] !== ".pi-task" || inside.length > 1);
		return ok ? "worktree" : undefined;
	}
	if (!absolute || isWithin(top, low)) return undefined;
	return scratchRoots(ctx).some((root) => real !== root && isWithin(real, root)) ? "tmp" : undefined;
}

/** The worktree's scratch folder: what a line that changes folder may still delete below, by a relative path. */
const SCRATCH = [".pi-task", "tmp"];

/**
 * The folders a command of the line may run in, when every change of folder is a plain `cd <path>`: the start, and
 * each cd taken or not (a cd that fails leaves the folder as it was, and ( ) or a pipe only undoes one). undefined
 * when where it ends cannot be read: pushd, popd, cd - (OLDPWD comes from outside the line), cd with no path, an
 * option, ~, a variable or a glob, cd behind builtin, command or an assignment, CDPATH (cd then looks elsewhere),
 * or a function or alias that could be called cd.
 */
function foldersOf(command: string, all: string[][], ctx: WorktreeContext): string[] | undefined {
	if (process.env.CDPATH || /CDPATH|\balias\b|\bfunction\b|\(\s*\)/.test(command)) return undefined;
	let dirs = [ctx.cwd];
	for (const words of all) {
		if (!words.some((w) => CHANGES_DIR.has(base(w)))) continue;
		const to = words[1] ?? "";
		if (words[0] !== "cd" || words.length !== 2 || !to || /^[~-]/.test(to) || /[$`\\*?[\]{}'"]/.test(to)) return undefined;
		dirs = [...new Set([...dirs, ...dirs.map((d) => resolve(d, to))])];
		if (dirs.length > 32) return undefined;
	}
	return dirs;
}

/**
 * Whether a relative target of rm -r is below the worktree's scratch folder (.pi-task/tmp/, never the folder itself)
 * from every folder the line may be in: no glob, no .., symlinks followed.
 */
function scratchFromAll(target: string, dirs: string[], ctx: WorktreeContext): boolean {
	if (/[*?[\]{}]/.test(target)) return false;
	const scratch = join(ctx.top, ...SCRATCH);
	return dirs.every((cwd) => {
		if (routineTarget(target, { ...ctx, cwd }) !== "worktree") return false;
		const real = realPath(resolve(cwd, target));
		return real !== scratch && isWithin(real, scratch);
	});
}

/**
 * Whether this rm -r is routine, and where its targets are ("tmp" when any is under a scratch root).
 * `moved`: the line changes folder (cd, pushd), so a target is placed only when written as an absolute path, or when
 * it is below .pi-task/tmp/ of the worktree from every folder the line may be in (`dirs`, foldersOf).
 */
function rmRoutine(words: string[], ctx: WorktreeContext, moved = false, dirs?: string[]): "worktree" | "tmp" | undefined {
	const i = programAt(words);
	if (words.slice(0, i).some((w) => !ASSIGNMENT.test(w))) return undefined; // env -C dir rm…, xargs rm…
	const program = words[i] ?? "";
	let from: number;
	if (["rm", "/bin/rm", "/usr/bin/rm"].includes(program)) from = i + 1;
	else if (program === "git" && words[i + 1] === "rm") from = i + 2; // git rm -r: tracked files only, git has them
	else return undefined;
	const targets: string[] = [];
	let options = true;
	for (const w of words.slice(from)) {
		if (options && w === "--") options = false;
		else if (options && w.startsWith("-")) continue;
		else targets.push(w);
	}
	if (moved && targets.some((t) => !isAbsolute(t) && !(dirs && scratchFromAll(t, dirs, ctx)))) return undefined;
	const where = targets.map((t) => (moved && !isAbsolute(t) ? "worktree" : routineTarget(t, ctx)));
	if (!where.length || where.includes(undefined)) return undefined;
	return where.includes("tmp") ? "tmp" : "worktree";
}

/** Programs that look for text: the rule's words among their arguments are a pattern, not a command. */
const SEARCHES = new Set(["grep", "egrep", "fgrep", "rg", "ag", "ack"]);
/** Programs that run text as a command, or a command built from their input or arguments. */
const RUNS_TEXT = new Set([
	"sh", "bash", "zsh", "dash", "ksh", "fish", "csh", "tcsh", "busybox", "eval", "exec", "source", ".", "xargs", "parallel", "find", "watch",
	"sudo", "doas", "su", "ssh", "nice", "timeout", "nohup", "script", "awk", "perl", "python", "python3", "ruby", "node", "osascript", "make",
]);
/** A redirect that writes no file: 2>/dev/null, 2>&1. */
const NO_FILE_REDIRECT = /^\d*>(\/dev\/null|&\d+)$/;

/**
 * Whether the rule's words in this simple command are only text: what a search program looks for (grep, rg… run
 * as they are, nothing in front, with no option that runs a command: rg --pre, ack --pager), or what `git commit`
 * is given (its message; `git -c … commit` is not it). No redirect into a file either way.
 */
function searchText(words: string[]): boolean {
	if (programAt(words) !== 0 || !(SEARCHES.has(words[0]!) || (words[0] === "git" && words[1] === "commit"))) return false;
	return !words.some((w, k) => k > 0 && (/^--(pre|pager|hostname-bin)/.test(w) || (/[<>]/.test(w) && !NO_FILE_REDIRECT.test(w))));
}

/** Programs a pipe may lead into beside a search: they filter, count or page text, and run none of it. */
const FILTERS = new Set(["head", "tail", "wc", "sort", "uniq", "cut", "tr", "nl", "cat", "column", "grep", "egrep", "fgrep", "rg"]);

/**
 * Whether nothing in the line runs text as a command: no shell, eval, xargs, source…, no program from a variable, no
 * $( ), backtick or <( ), and no pipe into a program other than FILTERS (grep 'DROP TABLE' x.sql | psql and
 * | mysql, | sqlite3, | ftp run what they are sent), nor a pipe beside ( ) or { }, where what reads it is not plain.
 */
function runsNoText(command: string, all: string[][]): boolean {
	if (/[`]|\$\(|[<>]\(/.test(command)) return false;
	const piped = pipedInto(command);
	if (piped.length && /[(){}]/.test(command)) return false;
	if (piped.some((words) => programAt(words) !== 0 || !FILTERS.has(words[0]!) || words.some((w, k) => k > 0 && /^--(pre|pager|hostname-bin|compress-program)/.test(w)))) return false;
	return !all.some((words) => {
		const program = words[programAt(words)] ?? "";
		return program.includes("$") || RUNS_TEXT.has(base(program)) || words.slice(0, programAt(words)).some((w) => RUNS_TEXT.has(base(w)));
	});
}

/** Rules a search is never excused from: grep reads the file it is given, and these are about reading. */
const NOT_SEARCHABLE = new Set(["secrets", "secrets-read"]);

/**
 * Whether the rule hits this line only in text (grep "git push" README.md, grep -n sudo install.sh, git commit -m
 * "Ask before ssh host"): each simple command it matches is a plain search or a commit, nothing in the line runs
 * text as a command, and the rest of the line does not match on its own.
 */
function textOnly(ruleId: string, command: string, all: string[][]): boolean {
	const pattern = rulePattern(ruleId);
	if (!pattern || NOT_SEARCHABLE.has(ruleId)) return false;
	const hits = all.filter((words) => pattern.test(words.join(" ")));
	if (!hits.length || !hits.every(searchText) || !runsNoText(command, all)) return false;
	return !pattern.test(all.filter((words) => !hits.includes(words)).map((words) => words.join(" ")).join("\n"));
}

// ---- db: tasks against the test database ------------------------------------------------------------

const TEST_ENV = /^(?:-e|--env=)?(RAILS_ENV|RACK_ENV)=test$/;
const OTHER_DB_ENV = /(?:^|=)(RAILS_ENV|RACK_ENV|DATABASE_URL)=/;
const DB_SQL = /\bDROP\s+(TABLE|DATABASE)\b|\bTRUNCATE\s+TABLE\b/i;

/** Whether every db: task in these words runs against the test database. `inherited`: an outer command set it. */
function testScoped(words: string[], inherited: boolean): boolean {
	const pattern = rulePattern("db-destructive")!;
	if (DB_SQL.test(words.join(" "))) return false;
	const test = inherited || words.some((w) => TEST_ENV.test(w));
	if (words.some((w) => OTHER_DB_ENV.test(w) && !TEST_ENV.test(w) && !/\s/.test(w))) return false;
	const inner = words.filter((w) => /\s/.test(w) && pattern.test(w));
	if (inner.length) {
		// bash -c "RAILS_ENV=test bin/rails db:reset", docker compose run -e RAILS_ENV=test web sh -c "…"
		return inner.every((line) => {
			const cmds = simpleCommands(line).filter((ws) => pattern.test(ws.join(" ")));
			return cmds.length > 0 && cmds.every((ws) => testScoped(ws, test));
		});
	}
	return test;
}

// ---- curl to the app on this machine --------------------------------------------------------------

/** curl options that take the next word as their value. */
const CURL_VALUE = new Set([
	"-d", "--data", "--data-raw", "--data-binary", "--data-urlencode", "--data-ascii", "--json", "-F", "--form", "--form-string",
	"-H", "--header", "-X", "--request", "-o", "--output", "-u", "--user", "-b", "--cookie", "-c", "--cookie-jar", "-A",
	"--user-agent", "-e", "--referer", "-T", "--upload-file", "-w", "--write-out", "-m", "--max-time", "--connect-timeout",
	"--retry", "--retry-delay", "--retry-max-time", "-r", "--range", "-D", "--dump-header", "--cacert", "--cert", "--key", "-E",
	"--oauth2-bearer", "--unix-socket", "--abstract-unix-socket",
]);
/** curl options that can send elsewhere than the URL shows, or read more URLs: never routine. */
const CURL_REFUSED = /^(-K|--config|-x|--proxy|--preproxy|--socks\S*|--resolve|--connect-to|-L|--location|--location-trusted|--next|-:|--doh-url|--variable|--expand-\S+|--url-query)(=|$)|^-[a-zA-Z]*[KxL]/;
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1", "0.0.0.0", "host.docker.internal"]);

function localUrl(word: string, ctx: WorktreeContext): boolean {
	if (/[{}]/.test(word)) return false; // curl's URL globbing could name other hosts
	let url: URL;
	try {
		url = new URL(word.includes("://") ? word : `http://${word}`);
	} catch {
		return false;
	}
	if (url.protocol !== "http:" && url.protocol !== "https:") return false;
	if (url.username || url.password) return false;
	const host = url.hostname.toLowerCase();
	return LOCAL_HOSTS.has(host) || host.endsWith(".localhost") || /^127\.\d+\.\d+\.\d+$/.test(host) || ctx.services.has(host);
}

function curlToLocal(words: string[], ctx: WorktreeContext): boolean {
	if (programAt(words) !== 0 || base(words[0]!) !== "curl") return false; // no assignments, no runner in front
	const urls: string[] = [];
	for (let k = 1; k < words.length; k++) {
		const w = words[k]!;
		if (CURL_REFUSED.test(w)) return false;
		if (w === "--url") {
			urls.push(words[++k] ?? "");
			continue;
		}
		if (w.startsWith("--url=")) {
			urls.push(w.slice(6));
			continue;
		}
		if (CURL_VALUE.has(w)) {
			k++;
			continue;
		}
		if (w.startsWith("-")) continue; // a flag, or an option with its value attached (-XPOST, --data=…)
		urls.push(w);
	}
	return urls.length > 0 && urls.every((u) => localUrl(u, ctx));
}

// ---- docker compose --env-file .env --------------------------------------------------------------

const ENV_FILE_VALUE = /^(\.\/)?\.env(\.[\w.-]+)?$/;
const DOCKER = new Set(["docker", "docker-compose", "podman", "podman-compose"]);

function composeEnvFile(words: string[]): boolean {
	if (programAt(words) !== 0 || !DOCKER.has(base(words[0]!))) return false;
	const rest: string[] = [];
	let named = false;
	for (let k = 0; k < words.length; k++) {
		const w = words[k]!;
		if (w === "--env-file" && ENV_FILE_VALUE.test(words[k + 1] ?? "")) {
			named = true;
			k++;
		} else if (w.startsWith("--env-file=") && ENV_FILE_VALUE.test(w.slice(11))) named = true;
		else rest.push(w);
	}
	return named && !rulePattern("secrets")!.test(rest.join(" "));
}

// ---- the reading ---------------------------------------------------------------------------------

/**
 * Why this hit of `ruleId` is routine in the worktree (ROUTINE's names, RM_IN_TMP or TEXT_ONLY), or undefined:
 * ask as before. Only the four rules in ROUTINE can be routine otherwise than as a search's text.
 */
export function routineReason(ruleId: string, command: string, ctx: WorktreeContext): string | undefined {
	if (unsure(command)) return undefined; // a comment, <<, $'…'…: the split may not be bash's
	const all = simpleCommands(command);
	if (ruleId !== "rm-recursive" && textOnly(ruleId, command, all)) return TEXT_ONLY; // wherever it runs: a search writes nothing
	if (!(ruleId in ROUTINE)) return undefined;
	// the folder may not be cwd. Any word: builtin cd, command cd and time cd change it as cd does
	const moved = all.some((words) => words.some((w) => CHANGES_DIR.has(base(w))));
	if (moved && ruleId !== "rm-recursive") return undefined;
	const hits = matching(ruleId, command);
	if (!hits) return undefined;
	const rule = ruleId as RoutineRule;
	if (rule === "rm-recursive") {
		// the plain match spans commands (rm⏎-rf x) and hits none alone: asked, as before the reading (isRmRecursive)
		if (RM_RE.test(command) && !all.some((w) => RM_RE.test(w.join(" ")))) return undefined;
		const inert = runsNoText(command, all);
		const dirs = moved ? foldersOf(command, all, ctx) : undefined;
		// every cd of the line goes to the folder it is in already (cd <worktree> && …, as agents prefix their
		// commands): taken or not, each command runs there, so the line is read as one that does not move
		const here = realPath(ctx.cwd);
		const stays = !!dirs && dirs.every((d) => realPath(d) === here);
		const where = hits.map((w) => (inert && searchText(w) ? "worktree" : rmRoutine(w, ctx, moved && !stays, dirs)));
		if (where.includes(undefined)) return undefined;
		return where.includes("tmp") ? RM_IN_TMP : ROUTINE[rule];
	}
	const ok =
		rule === "db-destructive"
				? hits.every((w) => testScoped(w, false))
				: rule === "exfiltration"
					? hits.every((w) => curlToLocal(w, ctx))
					: hits.every((w) => composeEnvFile(w));
	return ok ? ROUTINE[rule] : undefined;
}

// ---- env, printenv: listing the bash tool's environment --------------------------------------------

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** The word as a label for a value (echo printenv=$?): text, no command. */
const LABEL = /^printenv=[\w$?]*$/;

/**
 * Whether the secrets rule hit this command only for listing the environment of the bash tool itself: a
 * bare `env` at the start of the line (the rule's own shape), or `printenv` run as it is with nothing but
 * variable names after it. No secret file named, no here-document (its lines go to another program), no
 * $( ) or backtick, and printenv anywhere else (docker … printenv, a variable, echo printenv | sh) is not it.
 * The caller makes sure the bash tool's environment is the listed one (lib/shell-env.ts).
 */
export function envListing(command: string): boolean {
	if (!ENV_LISTING.test(command) || SECRET_FILES.test(command) || /<<|[`]|\$\(|[<>]\(/.test(command) || unsure(command)) return false;
	return simpleCommands(command).every(
		(words) => !words.some((w) => /printenv/i.test(w) && !LABEL.test(w)) || (words[0] === "printenv" && words.slice(1).every((w) => ENV_NAME.test(w))),
	);
}

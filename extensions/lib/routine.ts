/**
 * Routine work in a requirement's worktree: which of the permission gate's asks are not asked there.
 *
 * The rules in rules.ts match the command text alone, so everyday steps of a Rails + Docker project ask
 * every time: clearing tmp/cache, resetting the test database, posting to the app on localhost, passing
 * .env to docker compose. Here, and only when the command runs in a linked git worktree (a requirement's,
 * never a main checkout), a hit of one of four rules is read again, with the command split into its simple
 * commands (rules.ts simpleCommands):
 *
 *   rm-recursive    "rm-in-worktree"     every rm -r is plain rm (or git rm -r), and each of its targets is a relative path
 *                                        that really stays inside the worktree (symlinks followed): not the
 *                                        worktree itself, not .git or .pi-task, no .., ~, $ or a glob in its
 *                                        first part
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
 * it, a match it cannot pin to one simple command, or anything else it does not recognise is asked as before.
 * Every other rule (git push, production, sudo, the engine's, protected config…) is never excused here.
 * No pi imports: plain node.
 */
import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { isWithin, realPath } from "./common.ts";
import { checkoutOf } from "./main-checkout.ts";
import { BASH_RULES, programAt, simpleCommands } from "./rules.ts";

/** Why a hit was not asked: the ledger's `reason`. */
export const ROUTINE = {
	"rm-recursive": "rm-in-worktree",
	"db-destructive": "test-db",
	exfiltration: "local-post",
	secrets: "compose-env-file",
} as const;
export type RoutineRule = keyof typeof ROUTINE;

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

// ---- rm -r inside the worktree --------------------------------------------------------------------

/** Whether one target of rm -r stays inside the worktree, and is not the worktree, .git or .pi-task. */
function insideWorktree(target: string, ctx: WorktreeContext): boolean {
	if (!target || isAbsolute(target) || /^[~-]/.test(target) || /[$`\\]/.test(target)) return false;
	const parts = target.split("/").filter((p) => p !== "" && p !== ".");
	if (!parts.length || parts.includes("..")) return false;
	if (/[*?[\]{}]/.test(parts[0]!)) return false; // rm -rf *, rm -rf {a,..}: too wide to call routine
	// a glob later on: the folder before it is what must be inside
	const fixed: string[] = [];
	for (const p of parts) {
		if (/[*?[\]{}]/.test(p)) break;
		fixed.push(p);
	}
	const real = realPath(resolve(ctx.cwd, ...fixed));
	if (real === ctx.top || !isWithin(real, ctx.top)) return false;
	const first = real.slice(ctx.top.length + 1).split("/")[0];
	return first !== ".git" && first !== ".pi-task";
}

function rmInWorktree(words: string[], ctx: WorktreeContext): boolean {
	const i = programAt(words);
	if (words.slice(0, i).some((w) => !ASSIGNMENT.test(w))) return false; // env -C dir rm…, xargs rm…
	const program = words[i] ?? "";
	let from: number;
	if (["rm", "/bin/rm", "/usr/bin/rm"].includes(program)) from = i + 1;
	else if (program === "git" && words[i + 1] === "rm") from = i + 2; // git rm -r: tracked files only, git has them
	else return false;
	const targets: string[] = [];
	let options = true;
	for (const w of words.slice(from)) {
		if (options && w === "--") options = false;
		else if (options && w.startsWith("-")) continue;
		else targets.push(w);
	}
	return targets.length > 0 && targets.every((t) => insideWorktree(t, ctx));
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
 * Why this hit of `ruleId` is routine in the worktree (ROUTINE's names), or undefined: ask as before.
 * Only the four rules in ROUTINE can be routine.
 */
export function routineReason(ruleId: string, command: string, ctx: WorktreeContext): string | undefined {
	if (!(ruleId in ROUTINE)) return undefined;
	const all = simpleCommands(command);
	if (all.some((words) => CHANGES_DIR.has(base(words[programAt(words)] ?? "")))) return undefined; // the folder may not be cwd
	const hits = matching(ruleId, command);
	if (!hits) return undefined;
	const rule = ruleId as RoutineRule;
	const ok =
		rule === "rm-recursive"
			? hits.every((w) => rmInWorktree(w, ctx))
			: rule === "db-destructive"
				? hits.every((w) => testScoped(w, false))
				: rule === "exfiltration"
					? hits.every((w) => curlToLocal(w, ctx))
					: hits.every((w) => composeEnvFile(w));
	return ok ? ROUTINE[rule] : undefined;
}

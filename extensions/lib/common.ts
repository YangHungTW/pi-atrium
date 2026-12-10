/**
 * pi-atrium shared helpers: role, paths, ledger, project key.
 * Not an extension (lives under lib/, which the package manifest does not load).
 */
import { createHash } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { config, dataPath } from "./config.ts";

export type Role = "dispatcher" | "owner" | "worker" | "reviewer" | "assistant" | "admin" | "solo";

const ROLES: readonly Role[] = ["dispatcher", "owner", "worker", "reviewer", "assistant", "admin"];

/** Role comes from the launcher (pi-dispatcher, pi-owner, pi-worker, pi-reviewer, pi-assistant, pi-admin). Plain `pi` is "solo". */
export function getRole(): Role {
	const r = process.env.PI_ATRIUM_ROLE as Role | undefined;
	return r && ROLES.includes(r) ? r : "solo";
}

/**
 * The time pi-atrium records (board, events, ledger, task ids). PI_ATRIUM_TEST_CLOCK, for tests only
 * (test/baseline.test.mjs), fixes it to one ISO time so a recorded run repeats byte for byte.
 * Unset, or not a time: the real clock.
 */
export function clock(): Date {
	const fixed = process.env.PI_ATRIUM_TEST_CLOCK;
	const t = fixed ? Date.parse(fixed) : Number.NaN;
	return Number.isNaN(t) ? new Date() : new Date(t);
}

export const ATRIUM_HOME = process.env.PI_ATRIUM_HOME ?? join(homedir(), ".pi", "atrium");
// One office's data: its own variable, else under PI_ATRIUM_DATA, else under ~/.pi (config.ts dataPath).
export const MEMORY_ROOT = dataPath(process.env.PI_ATRIUM_MEMORY, "memory", join(homedir(), ".pi", "memory"));
export const LEDGER_DIR = dataPath(process.env.PI_ATRIUM_LEDGER, "ledger", join(homedir(), ".pi", "ledger"));
export const STATE_DIR = dataPath(process.env.PI_ATRIUM_STATE, "atrium-state", join(homedir(), ".pi", "atrium-state"));
/** Your own plugins (PR providers...): <PLUGINS_DIR>/pr/<name>. Run only after you approve each file. */
export const PLUGINS_DIR = process.env.PI_ATRIUM_PLUGINS ?? join(homedir(), ".pi", "atrium-plugins");
/** Tokens for plugins (Bitbucket...). Read by the plugins themselves, never by the model. */
export const CREDENTIALS_FILE = process.env.PI_ATRIUM_CREDENTIALS ?? join(homedir(), ".pi", "atrium-credentials.env");
/** Tasks the agents could not do yet, kept outside client repos. */
export const IMPOSSIBLE_FILE = dataPath(process.env.PI_ATRIUM_IMPOSSIBLE, "impossible.json", join(homedir(), ".pi", "impossible.json"));
/** Cross-project requirement board: <BOARD_DIR>/<project>/<requirement id>.json */
export const BOARD_DIR = dataPath(process.env.PI_ATRIUM_BOARD, "board", join(homedir(), ".pi", "board"));

/** Tasks that belong to no project: one folder each, ~/pi-tasks/<id>/ (`tasksRoot` in atrium.json). */
export const TASKS_ROOT = config().tasksRoot;
/** Board key for tasks. slug() never produces a leading "_", so no project can collide with it. */
export const TASKS_PROJECT = "_tasks";

/** Folders that hold projects (each git repo directly inside is a project): `projectsRoot` in atrium.json. */
/**
 * The office this pi-atrium belongs to (PI_ATRIUM_OFFICE, set by the front end, e.g. atrium's office id): its
 * agents' herdr names start with it, so two offices on one machine never share one. Unset or not a valid
 * name: no prefix, the names as they always were (owner-<project>, a-<id>).
 */
export function officePrefix(): string {
	const o = process.env.PI_ATRIUM_OFFICE;
	return o && /^[a-z0-9][a-z0-9-]{0,15}$/.test(o) ? `${o}-` : "";
}
/**
 * An agent's herdr name in this office: owner-shop, or office-7f3a-owner-shop. herdr takes at most
 * HERDR_NAME_MAX characters: a longer name keeps its first 23 and adds 8 of its sha256, so it stays unique.
 */
export function agentName(name: string): string {
	const full = `${officePrefix()}${name}`;
	if (full.length <= HERDR_NAME_MAX) return full;
	return `${full.slice(0, HERDR_NAME_MAX - 9).replace(/-+$/, "")}-${createHash("sha256").update(full).digest("hex").slice(0, 8)}`;
}
export const HERDR_NAME_MAX = 32;
/**
 * Time a quick command (git rev-parse, git remote get-url, pi --version) gets. Not a few seconds: on a busy Mac
 * the system checks a program before it starts (syspolicyd), which alone can take 8 s or more.
 */
export const QUICK_CMD_MS = 30_000;
/** The herdr name of a project's owner. */
export const ownerOf = (project: string) => agentName(`owner-${project}`);

export function projectRoots(): string[] {
	return config().projectsRoot;
}

/**
 * Where herdr keeps worktrees, so ours show up in Herdr App next to the ones you make there:
 * `worktrees.directory` in herdr-app's settings.json, default ~/.herdr/worktrees.
 * Same lookup as herdr-app (HERDR_APP_HOME, else $XDG_CONFIG_HOME/herdr-app, else ~/.config/herdr-app).
 */
export function herdrWorktreesRoot(): string {
	const override = config().worktrees;
	if (override) return override;
	const appHome =
		process.env.HERDR_APP_HOME ?? join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "herdr-app");
	let dir = "~/.herdr/worktrees";
	try {
		const settings = JSON.parse(readFileSync(join(appHome, "settings.json"), "utf8")) as { worktrees?: { directory?: unknown } };
		const d = settings.worktrees?.directory;
		if (typeof d === "string" && d.trim() && (d.startsWith("/") || d === "~" || d.startsWith("~/"))) dir = d.trim();
	} catch {
		// no herdr-app settings: use the default
	}
	return resolve(expandHome(dir)).replace(/\/+$/, "");
}

/** herdr-app's folder name for a branch: anything but letters, marks, digits, . _ - becomes "-". */
export function herdrBranchSlug(branch: string): string {
	const name = branch
		.normalize("NFC")
		.replace(/[^\p{L}\p{M}\p{N}._-]+/gu, "-")
		.replace(/^-+|-+$/g, "");
	return name || "branch";
}

/** Safe, stable name for a project: used for herdr names (owner-<name>) and board folders. */
export function slug(text: string): string {
	return (
		text
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, "-")
			.replace(/^-+|-+$/g, "")
			.slice(0, 48) || "project"
	);
}

/** Per-task scratch folder inside a checkout or worktree. Kept out of git via .git/info/exclude. */
export const TASK_DIR = ".pi-task";

export function expandHome(p: string): string {
	return p === "~" || p.startsWith("~/") ? join(homedir(), p.slice(1)) : p;
}

export function absPath(cwd: string, p: string): string {
	const e = expandHome(p.replace(/^@/, ""));
	return isAbsolute(e) ? resolve(e) : resolve(cwd, e);
}

export function isWithin(child: string, parent: string): boolean {
	const rel = relative(parent, child);
	return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/**
 * Where a path really is: symlinks followed (realpath). A path that does not exist yet is the realpath of
 * its nearest existing parent with the rest put back, so `dd/engine-auth/new` through `ln -s <DATA> dd`
 * is <DATA>/engine-auth/new.
 */
export function realPath(p: string): string {
	const abs = resolve(p);
	const rest: string[] = [];
	for (let dir = abs; ; dir = dirname(dir)) {
		try {
			return join(realpathSync(dir), ...rest.reverse());
		} catch {
			if (dirname(dir) === dir) return abs;
			rest.push(basename(dir));
		}
	}
}

/**
 * isWithin for what agents must never touch: both paths through realPath, and letter case ignored (macOS
 * and Windows file systems ignore it, so ENGINE-AUTH is engine-auth; elsewhere this only denies more).
 */
export function isReallyWithin(child: string, parent: string): boolean {
	if (isWithin(child, parent)) return true;
	return isWithin(realPath(child).toLowerCase(), realPath(parent).toLowerCase());
}

/** True when the path is inside some `.pi-task/` folder under cwd. */
export function isTaskPath(cwd: string, p: string): boolean {
	const abs = absPath(cwd, p);
	return isWithin(abs, cwd) && abs.split(/[\\/]/).includes(TASK_DIR);
}

export interface LedgerRecord {
	type: string;
	[key: string]: unknown;
}

/** Append one JSON line to ~/.pi/ledger/YYYY-MM.jsonl. Never throws. */
export function appendLedger(record: LedgerRecord): void {
	try {
		mkdirSync(LEDGER_DIR, { recursive: true, mode: 0o700 });
		const now = clock();
		const file = join(LEDGER_DIR, `${now.toISOString().slice(0, 7)}.jsonl`);
		const line = {
			ts: now.toISOString(),
			role: getRole(),
			hc: process.env.HC_TERMINAL_ID ?? null,
			...record,
		};
		appendFileSync(file, `${JSON.stringify(line)}\n`, { mode: 0o600 });
	} catch {
		// Ledger is best effort; never break the agent over it.
	}
}

/**
 * Turn a git remote URL into a folder-safe key.
 *   git@github.com:acme/shop.git   -> github.com__acme__shop
 *   https://user@gitlab.com/a/b.git -> gitlab.com__a__b
 */
export function remoteToKey(url: string): string {
	let s = url.trim();
	s = s.replace(/^[a-z+]+:\/\//i, ""); // protocol
	s = s.replace(/^[^@/]+@/, ""); // user@
	s = s.replace(/\.git$/i, "");
	s = s.replace(/:(?!\d+\/)/, "/"); // scp-style host:path
	s = s.replace(/:\d+\//, "/"); // port
	return s
		.split("/")
		.filter(Boolean)
		.map((part) => part.replace(/[^A-Za-z0-9._-]/g, "_"))
		.join("__");
}

export function localKey(dir: string): string {
	return `local__${basename(dir).replace(/[^A-Za-z0-9._-]/g, "_")}`;
}

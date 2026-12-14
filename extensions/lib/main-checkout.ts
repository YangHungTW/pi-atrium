/**
 * Development happens in a requirement's worktree, never in a project's main checkout.
 *
 * - discoverProjects(): the git repos in the projects roots, found the same way for projects_list,
 *   projectPath (owner_dispatch) and the guard: at most MAX_SCAN_DEPTH folders down and MAX_SCAN_DIRS folders
 *   read per call; hidden folders, `*.wt`, symlinked folders (below the first level) and large folders
 *   (SKIP_DIRS) are not searched, and nothing below a repo is searched blindly. A repo directly in a root has
 *   the key slug(name), as always; a deeper one slug(its path from the root). Two repos with one key: an error
 *   naming both, never a guess.
 * - mainCheckouts(): the main checkouts the agents must not write: those repos, their submodules (.gitmodules,
 *   MAX_SUBMODULE_DEPTH levels), the one the current folder belongs to and, for a submodule, its superproject.
 *   permission-gate.ts blocks write / edit into them, and bash commands that name one and write (a path that a command only reads does not count: cat <it>/REQ.md;
 *   git status). Below a projects
 *   root, a path the scan did not reach is still looked up (checkoutOf: a main checkout there is one too).
 *   Matching a bash string cannot catch every way of writing, so:
 * - the pre-commit hook (installMainGuard, from owner_dispatch and req_worktree) refuses any commit in a main
 *   checkout, on any branch or none; PI_ATRIUM_ALLOW_MAIN_COMMIT=1 lets the person commit there on purpose;
 * - checkoutOf(): where a folder is (main checkout or a linked worktree, which branch), for worker and
 *   reviewer, which only start in their requirement's worktree (roles.ts).
 * Nothing is cached between calls: a folder made or removed since is seen at once.
 * No pi imports: plain node.
 */
import { execFileSync } from "node:child_process";
import { chmodSync, type Dirent, existsSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { isReallyWithin, isWithin, projectRoots, realPath, slug } from "./common.ts";
import { programAt, simpleCommands, unsure } from "./rules.ts";

/** The hook's marker: a pre-commit hook with it (or an older marker) is ours. */
export const HOOK_MARK = "# pi-atrium: no commits in the main checkout";
/** Markers of earlier versions of the hook: such a hook is ours too, and is replaced in place. */
export const OLD_HOOK_MARKS = ["# pi-atrium: no commits on the main checkout's default branch"];
/** The person's way past the hook, for a commit in the main checkout they mean. */
export const ALLOW_MAIN_COMMIT = "PI_ATRIUM_ALLOW_MAIN_COMMIT";
/** Where a hook that was already there goes; ours runs it after its own check. */
export const CHAINED_HOOK = "pre-commit.pi-atrium-chained";

/** What installMainGuard says when the hook is there already, as it is now. */
export const HOOK_READY = "pre-commit hook 已經裝好。";

/** How many folders down from a projects root a repo is looked for (shop is 1, client/shop 2). */
export const MAX_SCAN_DEPTH = 3;
/** How many folders one scan reads at most, over all the roots: a projects root is never searched whole. */
export const MAX_SCAN_DIRS = 500;
/** How many levels of submodules (a submodule's own .gitmodules) count as main checkouts. */
export const MAX_SUBMODULE_DEPTH = 3;
/** Folders that hold dependencies or build output, not projects: not searched. */
export const SKIP_DIRS = new Set(["node_modules", "vendor", "dist", "build", "target", "tmp", "coverage", "__pycache__", "venv", "Pods", "DerivedData", "Library"]);
/** How many path words of one bash command are looked up in git (the rest only against the scan). */
const MAX_LOOKUPS = 16;

function git(dir: string, args: string[]): string | undefined {
	try {
		return execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 10_000 }).trim();
	} catch {
		return undefined;
	}
}

export interface Checkout {
	/** The checkout's top folder. */
	top: string;
	/** True for a repo's main checkout, false for a linked worktree. */
	main: boolean;
	/** The main checkout of the repo (the common git folder's parent). */
	mainTop?: string;
	/** The current branch ("" when detached). */
	branch: string;
}

/** Where `dir` is in git; undefined outside a repo. */
export function checkoutOf(dir: string): Checkout | undefined {
	const out = git(dir, ["rev-parse", "--path-format=absolute", "--show-toplevel", "--absolute-git-dir", "--git-common-dir"]);
	if (!out) return undefined;
	const [top, gitDir, common] = out.split("\n");
	if (!top || !gitDir || !common) return undefined;
	return {
		top,
		main: realPath(gitDir) === realPath(common),
		mainTop: basename(common) === ".git" ? dirname(common) : undefined,
		branch: git(dir, ["symbolic-ref", "--short", "-q", "HEAD"]) ?? "",
	};
}

/** A git repo in a projects root. */
export interface ProjectRepo {
	/** Its project key: slug(name) directly in a root, slug(path from the root) deeper. */
	key: string;
	path: string;
	root: string;
	/** Folders down from the root (1: directly in it). */
	depth: number;
}

const hasGitDir = (dir: string): boolean => {
	try {
		return statSync(join(dir, ".git")).isDirectory();
	} catch {
		return false;
	}
};
const isDirectory = (path: string): boolean => {
	try {
		return statSync(path).isDirectory();
	} catch {
		return false;
	}
};

/** The key a repo at `rel` (its path from the root, "/" separated) gets. */
const keyOf = (rel: string): string => (rel.includes("/") ? slug(rel) : slug(basename(rel)));

/**
 * The git repos (a `.git` folder: main checkouts, not linked worktrees or submodules) in the projects roots,
 * MAX_SCAN_DEPTH folders down at most, reading MAX_SCAN_DIRS folders at most. Breadth first, names in order,
 * so the same folders give the same list. Directly in a root a symlinked folder counts, as it always did;
 * below that symlinks are not followed (no loops).
 */
export function discoverProjects(roots: string[] = projectRoots()): ProjectRepo[] {
	const out: ProjectRepo[] = [];
	let budget = MAX_SCAN_DIRS;
	for (const root of roots) {
		const queue: { dir: string; depth: number }[] = [{ dir: root, depth: 0 }];
		while (queue.length && budget > 0) {
			const { dir, depth } = queue.shift()!;
			budget--;
			let entries: Dirent[];
			try {
				entries = readdirSync(dir, { withFileTypes: true });
			} catch {
				continue;
			}
			entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
			for (const e of entries) {
				if (e.name.startsWith(".") || e.name.endsWith(".wt")) continue;
				const path = join(dir, e.name);
				const folder = e.isDirectory() || (depth === 0 && e.isSymbolicLink() && isDirectory(path));
				if (!folder) continue;
				if (hasGitDir(path)) {
					const rel = relative(root, path).split(/[\\/]/).join("/");
					out.push({ key: keyOf(rel), path, root, depth: depth + 1 });
				} else if (depth + 1 < MAX_SCAN_DEPTH && !SKIP_DIRS.has(e.name)) {
					queue.push({ dir: path, depth: depth + 1 });
				}
			}
		}
	}
	return out;
}

/** Two or more repos with one project key: asking which one is meant, never a guess. */
export class ProjectKeyConflict extends Error {
	readonly paths: string[];
	constructor(key: string, paths: string[]) {
		super(`專案名稱 ${key} 對到不只一個 repo：${paths.join("、")}。請使用者確認是哪一個（或把其中一個改名）。`);
		this.paths = paths;
	}
}

/**
 * The project's main checkout, as projects_list shows it: undefined when there is none, the path when there
 * is one, ProjectKeyConflict when the key names more than one.
 */
export function projectPath(project: string): string | undefined {
	const found = discoverProjects().filter((p) => p.key === project);
	if (found.length > 1) throw new ProjectKeyConflict(project, found.map((p) => p.path));
	return found[0]?.path;
}

/**
 * The project key of a main checkout, as discoverProjects gives it: from its place in a projects root
 * (compared through realpath, in any letter case), else from its folder name as before.
 */
export function projectKeyOf(mainTop: string): string {
	const real = realPath(mainTop);
	for (const root of projectRoots()) {
		const r = realPath(root);
		if (!isWithin(real.toLowerCase(), r.toLowerCase()) || real.length <= r.length) continue;
		const rel = real.slice(r.length).replace(/^[\\/]+/, "").split(/[\\/]/).join("/");
		if (rel && rel.split("/").length <= MAX_SCAN_DEPTH) return keyOf(rel);
	}
	return slug(basename(mainTop));
}

/** The submodules of `repo` (its .gitmodules paths that have a `.git`), and theirs, `levels` deep. */
export function submodulesOf(repo: string, levels = MAX_SUBMODULE_DEPTH): string[] {
	if (levels <= 0) return [];
	let text: string;
	try {
		text = readFileSync(join(repo, ".gitmodules"), "utf8");
	} catch {
		return [];
	}
	const out: string[] = [];
	for (const m of text.matchAll(/^\s*path\s*=\s*(.+?)\s*$/gm)) {
		const sub = resolve(repo, m[1]!);
		if (!isWithin(sub, repo) || sub === repo || !existsSync(join(sub, ".git"))) continue;
		out.push(sub, ...submodulesOf(sub, levels - 1));
	}
	return out;
}

/**
 * The main checkouts the agents must not write: the projects' repos (discoverProjects) with their submodules,
 * and the one `cwd` belongs to (its superproject too, when cwd is in a submodule).
 */
export function mainCheckouts(cwd?: string): string[] {
	const out = new Set<string>();
	for (const p of discoverProjects()) {
		out.add(p.path);
		for (const s of submodulesOf(p.path)) out.add(s);
	}
	const here = cwd ? checkoutOf(cwd) : undefined;
	if (here?.mainTop) out.add(here.mainTop);
	if (here && cwd) {
		const sup = git(cwd, ["rev-parse", "--show-superproject-working-tree"]);
		if (sup) {
			out.add(here.top);
			out.add(sup);
		}
	}
	return [...out];
}

/**
 * What one tool call checks against: the main checkouts, where cwd is, folders exempted (an assistant's own
 * task folder, which may be a repo of its own) and the git lookups made so far in this call.
 */
export interface MainScope {
	mains: string[];
	here?: Checkout;
	except: string[];
	looked: Map<string, string | undefined>;
}

export function mainScope(cwd: string, except: string[] = []): MainScope {
	return { mains: mainCheckouts(cwd), here: checkoutOf(cwd), except, looked: new Map() };
}

/** The nearest folder of `target` that exists (the path itself when it is one). */
function existingDir(target: string): string | undefined {
	for (let dir = target; ; dir = dirname(dir)) {
		if (isDirectory(dir)) return dir;
		if (dirname(dir) === dir) return undefined;
	}
}

/**
 * Below a projects root, a path the scan did not reach (deeper, past the limit, or in a skipped folder):
 * the main checkout git says it is in, if it is one inside the root. Once per folder in a scope.
 */
function lookedUpMain(target: string, scope: MainScope): string | undefined {
	if (!projectRoots().some((root) => isReallyWithin(target, root))) return undefined;
	const dir = existingDir(target);
	if (!dir) return undefined;
	if (scope.looked.has(dir)) return scope.looked.get(dir);
	let found: string | undefined;
	if (scope.looked.size < MAX_LOOKUPS) {
		const c = checkoutOf(dir);
		if (c?.main && projectRoots().some((root) => isReallyWithin(c.top, root) && !isReallyWithin(root, c.top))) found = c.top;
	}
	scope.looked.set(dir, found);
	return found;
}

/**
 * The main checkout `target` is in, if any. A linked worktree placed inside a main checkout (the worktrees
 * setting can put one there) is not the main checkout: writing in the worktree cwd is in stays allowed, and so
 * does writing in a folder of scope.except. Through symlinks and in any letter case (isReallyWithin).
 */
export function inMainCheckout(target: string, cwd: string, scope: MainScope = mainScope(cwd)): string | undefined {
	const { here } = scope;
	if (here && !here.main && isReallyWithin(target, here.top)) return undefined;
	if (scope.except.some((e) => isReallyWithin(target, e))) return undefined;
	const hit = scope.mains.find((m) => isReallyWithin(target, m)) ?? lookedUpMain(target, scope);
	return hit && !scope.except.some((e) => isReallyWithin(hit, e)) ? hit : undefined;
}

/** Commands that write, or run something that may: with a main checkout's path in it, bash is refused. */
const WRITES = /(^|[^<0-9&])>|\b(tee|cp|mv|rm|rmdir|touch|mkdir|ln|install|dd|truncate|chmod|chown|rsync|patch|unzip|tar|sed|perl|git|npm|npx|yarn|pnpm|bun|node|python3?|ruby|sh|bash|zsh|cd|pushd|env|xargs|exec|eval|make|cmake)\b/;

/** Each word of a command that could be a path (quotes taken off, `--opt=` and `-C` forms too). */
function pathWords(command: string): string[] {
	const words: string[] = [];
	for (const raw of command.split(/[\s;|&()`<>]+/)) {
		const w = raw.replace(/^['"]+|['"]+$/g, "");
		if (!w) continue;
		const eq = w.indexOf("=");
		words.push(w);
		if (eq > 0) words.push(w.slice(eq + 1));
	}
	return words.filter((w) => w.includes("/") || w === "." || w === ".." || w === "~");
}

/** Programs that only read the files they are given: no option of theirs writes a file or runs a command. */
const READERS = new Set(["cat", "head", "tail", "ls", "wc", "grep", "egrep", "fgrep", "stat", "nl", "diff", "cmp"]);
/** Redirects that write no file (2>/dev/null, 2>&1): taken out before looking for < and >. */
const NO_FILE_REDIRECT = /\d*>>?\s*\/dev\/null(?=[\s;|&]|$)|\d*>&\d+(?=[\s;|&]|$)/g;

/**
 * A command line as its pipelines (split at ; && || and newlines), each as its stages (split at |), in the
 * text as written. undefined when the line has anything this cannot split for sure: $, a backtick, a
 * backslash, ( ) { }, a here-document, a lone & or an open quote.
 */
function pipelines(line: string): string[][] | undefined {
	const out: string[][] = [];
	let stages: string[] = [];
	let stage = "";
	let quote: "'" | '"' | null = null;
	const endStage = () => {
		if (stage.trim()) stages.push(stage);
		stage = "";
	};
	const endPipeline = () => {
		endStage();
		if (stages.length) out.push(stages);
		stages = [];
	};
	for (let i = 0; i < line.length; i++) {
		const c = line[i]!;
		const next = line[i + 1];
		if (quote === "'") {
			if (c === "'") quote = null;
		} else if ("$`\\".includes(c)) return undefined;
		else if (quote === '"') {
			if (c === '"') quote = null;
		} else if (c === "'" || c === '"') quote = c;
		else if ("(){}".includes(c) || (c === "<" && next === "<")) return undefined;
		else if (c === ";" || c === "\n" || (c === "&" && next === "&") || (c === "|" && next === "|")) {
			endPipeline();
			if (c === next) i++;
			continue;
		} else if (c === "|") {
			if (next === "&") return undefined;
			endStage();
			continue;
		} else if (c === "&" && line[i - 1] !== ">" && next !== ">") return undefined;
		stage += c;
	}
	if (quote) return undefined;
	endPipeline();
	return out;
}

/** What can change which program a name runs (alias cat=…, export PATH=…, source lib.sh): a line with one is not split. */
const REDEFINES = /(^|[\s;&|])(alias|function|export|declare|typeset|hash|enable|shopt|setopt|trap|source|\.|eval|exec|builtin)(\s|$)|\bPATH=/;

/** Whether one stage only reads: a READERS program run as it is (nothing in front), with no redirect to or from a file. */
function onlyReads(stage: string): boolean {
	const commands = simpleCommands(stage.replace(NO_FILE_REDIRECT, " ")); // (simpleCommands splits at the & of 2>&1)
	const words = commands[0];
	if (commands.length !== 1 || !words || programAt(words) !== 0 || !READERS.has(words[0]!)) return false;
	return !/[<>]/.test(stage.replace(NO_FILE_REDIRECT, " "));
}

/**
 * The command without the pipelines that only read (cat <main checkout>/.pi-task/req/x/REQ.md; cat a | head):
 * a path there is read, not written, whatever the rest of the line does. A pipeline with any other program in
 * it stays whole (cat a | tee b, cat a | sh). The whole command, as before, when it cannot be split for sure,
 * the split differs from rules.ts simpleCommands, or the line may change what a program's name runs.
 */
function withoutReads(command: string): string {
	const all = REDEFINES.test(command) || unsure(command) ? undefined : pipelines(command); // unsure: cat a #'⏎echo x > <main>/f⏎#'
	if (!all || all.flat().length !== simpleCommands(command.replace(NO_FILE_REDIRECT, " ")).length) return command;
	return all.filter((stages) => !stages.every(onlyReads)).map((stages) => stages.join(" | ")).join(" ; ");
}

/**
 * The main checkout a bash command names, as far as its text shows: a word that is (or resolves to, through
 * symlinks and in any letter case) a path in a main checkout. Or the folder it runs in, when that is a main
 * checkout. Not every way: a path built at run time ($(…), variables, globs) is not seen.
 */
export function bashTouchesMain(command: string, cwd: string, scope: MainScope = mainScope(cwd)): string | undefined {
	return touchedMain(command, cwd, scope);
}

function touchedMain(text: string, cwd: string, scope: MainScope): string | undefined {
	const home = process.env.HOME ?? "";
	for (const w of pathWords(text)) {
		const abs = w === "~" || w.startsWith("~/") ? join(home, w.slice(1)) : isAbsolute(w) ? w : resolve(cwd, w);
		const hit = inMainCheckout(abs, cwd, scope);
		if (hit) return hit;
	}
	return inMainCheckout(cwd, cwd, scope);
}

/**
 * The main checkout a bash command writes into, as far as its text shows: bashTouchesMain, in a simple command
 * that writes, cds or runs something (reading a file there is not a write: withoutReads), or a redirect's target.
 * That is why the pre-commit hook is there as well.
 */
export function bashWritesMain(command: string, cwd: string, scope: MainScope | string[] = mainScope(cwd)): string | undefined {
	if (!WRITES.test(command)) return undefined;
	// a plain list of main checkouts, as callers gave it before there was a scope
	const sc = Array.isArray(scope) ? { mains: scope, here: checkoutOf(cwd), except: [], looked: new Map<string, string | undefined>() } : scope;
	return touchedMain(withoutReads(command), cwd, sc);
}

/** Ways past the pre-commit hook an agent must not use: --no-verify / -n, another hooks folder, the person's switch. */
export const HOOK_BYPASS = new RegExp(`${ALLOW_MAIN_COMMIT}|core\\.hookspath|\\bgit\\b[^|;&\\n]*\\bcommit\\b[^|;&\\n]*(--no-verify|\\s-[a-zA-Z]*n\\b)`, "i");

function hookScript(): string {
	return `#!/bin/sh
${HOOK_MARK}
# Installed by pi-atrium (owner_dispatch, req_worktree). Development happens in a requirement's worktree
# (its own branch): no commit in the main checkout, on any branch or none. Linked worktrees commit as usual.
# To commit in the main checkout on purpose: ${ALLOW_MAIN_COMMIT}=1 git commit ...
if [ "\${${ALLOW_MAIN_COMMIT}:-}" != "1" ]; then
  git_dir="$(git rev-parse --absolute-git-dir)"
  common="$(cd "$(git rev-parse --git-common-dir)" && pwd -P)"
  if [ "$(cd "$git_dir" && pwd -P)" = "$common" ]; then
    branch="$(git symbolic-ref --short -q HEAD || echo 'detached HEAD')"
    echo "pi-atrium: 不在專案的主 checkout commit（目前在 \${branch}）。開發請在需求的 worktree 做。" >&2
    echo "  真的要在這裡 commit：${ALLOW_MAIN_COMMIT}=1 git commit ..." >&2
    exit 1
  fi
fi
chained="$(dirname "$0")/${CHAINED_HOOK}"
if [ -x "$chained" ]; then exec "$chained" "$@"; fi
exit 0
`;
}

/** A pre-commit hook pi-atrium wrote, this version or an earlier one. */
const isOurs = (hook: string) => hook.includes(HOOK_MARK) || OLD_HOOK_MARKS.some((m) => hook.includes(m));

/**
 * Install the pre-commit hook in the repo of `mainTop`. A hook of ours (any version) is replaced in place; a
 * hook of the person's is kept: moved to pre-commit.pi-atrium-chained and run by ours after its check. With
 * core.hooksPath set (husky and the like: a folder of the person's, maybe shared by several repos) nothing is
 * installed, and the message says why. Returns what happened, for the owner to pass on. `_branches` is no longer
 * used (every branch is refused); it stays so that callers need not change.
 */
export function installMainGuard(mainTop: string, _branches: string[] = []): { ok: boolean; message: string } {
	if (git(mainTop, ["config", "--get", "core.hooksPath"])) {
		return { ok: false, message: "沒有裝 pi-atrium 的 pre-commit hook：這個 repo 設了 core.hooksPath（自己的 hook 資料夾），pi-atrium 不改它。主 checkout 只靠 permission-gate 保護。" };
	}
	const common = git(mainTop, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
	if (!common) return { ok: false, message: "沒有裝 pre-commit hook：找不到 git 資料夾。" };
	const hooks = join(common, "hooks");
	const hook = join(hooks, "pre-commit");
	const want = hookScript();
	try {
		if (existsSync(hook)) {
			const now = readFileSync(hook, "utf8");
			if (now === want) return { ok: true, message: HOOK_READY };
			if (!isOurs(now)) {
				if (existsSync(join(hooks, CHAINED_HOOK))) {
					return { ok: false, message: `沒有裝 pre-commit hook：${hooks} 裡已經有 pre-commit 和 ${CHAINED_HOOK}，請使用者確認。` };
				}
				renameSync(hook, join(hooks, CHAINED_HOOK));
			}
		}
		writeFileSync(hook, want);
		chmodSync(hook, 0o755);
	} catch (e) {
		return { ok: false, message: `沒有裝 pre-commit hook：${(e as Error).message}` };
	}
	return {
		ok: true,
		message: existsSync(join(hooks, CHAINED_HOOK))
			? `已裝 pre-commit hook（主 checkout 上不能 commit，任何分支都一樣），原本的 hook 改名為 ${CHAINED_HOOK}，照樣會執行。`
			: "已裝 pre-commit hook（主 checkout 上不能 commit，任何分支都一樣）。",
	};
}

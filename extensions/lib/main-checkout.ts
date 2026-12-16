/**
 * Development happens in a requirement's worktree, never in a project's main checkout.
 *
 * - mainCheckouts(): the main checkouts the agents must not write (each project in the projects roots, and
 *   the one the current folder belongs to). permission-gate.ts blocks write / edit into them, and bash
 *   commands that name one and write (a path that a command only reads does not count: cat <it>/REQ.md;
 *   git status). Matching a bash string cannot catch every way of writing, so:
 * - the pre-commit hook (installMainGuard, from req_worktree) refuses a commit on the main checkout's
 *   default branch; PI_ATRIUM_ALLOW_MAIN_COMMIT=1 lets the person commit there on purpose;
 * - checkoutOf(): where a folder is (main checkout or a linked worktree, which branch), for worker and
 *   reviewer, which only start in their requirement's worktree (roles.ts).
 * No pi imports: plain node.
 */
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { isReallyWithin, projectRoots, realPath } from "./common.ts";
import { programAt, simpleCommands, unsure } from "./rules.ts";

/** The hook's marker: a pre-commit hook with it is ours. */
export const HOOK_MARK = "# pi-atrium: no commits on the main checkout's default branch";
/** The person's way past the hook, for a commit on main they mean. */
export const ALLOW_MAIN_COMMIT = "PI_ATRIUM_ALLOW_MAIN_COMMIT";
/** Where a hook that was already there goes; ours runs it after its own check. */
export const CHAINED_HOOK = "pre-commit.pi-atrium-chained";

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

/** The projects' main checkouts (git repos directly in the projects roots), and the one `cwd` belongs to. */
export function mainCheckouts(cwd?: string): string[] {
	const out = new Set<string>();
	for (const root of projectRoots()) {
		let names: string[] = [];
		try {
			names = readdirSync(root);
		} catch {
			continue;
		}
		for (const name of names) {
			if (name.startsWith(".")) continue;
			const path = join(root, name);
			try {
				if (statSync(join(path, ".git")).isDirectory()) out.add(path);
			} catch {}
		}
	}
	const here = cwd ? checkoutOf(cwd) : undefined;
	if (here?.mainTop) out.add(here.mainTop);
	return [...out];
}

/**
 * The main checkout `target` is in, if any. A linked worktree placed inside a main checkout (the worktrees
 * setting can put one there) is not the main checkout: writing in the worktree cwd is in stays allowed.
 * Through symlinks and in any letter case (isReallyWithin).
 */
export function inMainCheckout(target: string, cwd: string, mains = mainCheckouts(cwd), here = checkoutOf(cwd)): string | undefined {
	if (here && !here.main && isReallyWithin(target, here.top)) return undefined;
	return mains.find((m) => isReallyWithin(target, m));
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
 * The main checkout a bash command writes into, as far as its text shows: a word that is (or resolves to,
 * through symlinks and in any letter case) a path in a main checkout, in a simple command that writes or
 * runs something (reading a file there is not a write: withoutReads), or a redirect's target. Or the
 * folder it runs in, when that is a main checkout and the command writes. Not every way: a path built at
 * run time ($(…), variables, globs) is not seen. That is why the pre-commit hook is there as well.
 */
export function bashWritesMain(command: string, cwd: string, mains = mainCheckouts(cwd)): string | undefined {
	if (!WRITES.test(command)) return undefined;
	const home = process.env.HOME ?? "";
	const here = checkoutOf(cwd);
	for (const w of pathWords(withoutReads(command))) {
		const abs = w === "~" || w.startsWith("~/") ? join(home, w.slice(1)) : isAbsolute(w) ? w : resolve(cwd, w);
		const hit = inMainCheckout(abs, cwd, mains, here);
		if (hit) return hit;
	}
	return inMainCheckout(cwd, cwd, mains, here);
}

/** Ways past the pre-commit hook an agent must not use: --no-verify / -n, another hooks folder, the person's switch. */
export const HOOK_BYPASS = new RegExp(`${ALLOW_MAIN_COMMIT}|core\\.hookspath|\\bgit\\b[^|;&\\n]*\\bcommit\\b[^|;&\\n]*(--no-verify|\\s-[a-zA-Z]*n\\b)`, "i");

function hookScript(branches: string[]): string {
	return `#!/bin/sh
${HOOK_MARK}
# Installed by pi-atrium (req_worktree). Development happens in a requirement's worktree (req/<id>).
# To commit on this branch in the main checkout on purpose: ${ALLOW_MAIN_COMMIT}=1 git commit ...
if [ "\${${ALLOW_MAIN_COMMIT}:-}" != "1" ]; then
  git_dir="$(git rev-parse --absolute-git-dir)"
  common="$(cd "$(git rev-parse --git-common-dir)" && pwd -P)"
  if [ "$(cd "$git_dir" && pwd -P)" = "$common" ]; then
    branch="$(git symbolic-ref --short -q HEAD || true)"
    default="$(git symbolic-ref --short -q refs/remotes/origin/HEAD 2>/dev/null | sed 's|^origin/||')"
    for b in ${branches.map((b) => `'${b.replace(/'/g, "")}'`).join(" ")} "$default"; do
      if [ -n "$b" ] && [ "$branch" = "$b" ]; then
        echo "pi-atrium: 不在主 checkout 的 $branch 上 commit。開發請在需求的 worktree（req/<id>）做。" >&2
        echo "  真的要在這裡 commit：${ALLOW_MAIN_COMMIT}=1 git commit ..." >&2
        exit 1
      fi
    done
  fi
fi
chained="$(dirname "$0")/${CHAINED_HOOK}"
if [ -x "$chained" ]; then exec "$chained" "$@"; fi
exit 0
`;
}

/**
 * Install the pre-commit hook in the repo of `mainTop`. A hook already there is kept: moved to
 * pre-commit.pi-atrium-chained and run by ours after its check. With core.hooksPath set (husky and the
 * like: a folder of the person's, maybe shared by several repos) nothing is installed, and the message
 * says why. Returns what happened, for the owner to pass on.
 */
export function installMainGuard(mainTop: string, branches: string[]): { ok: boolean; message: string } {
	if (git(mainTop, ["config", "--get", "core.hooksPath"])) {
		return { ok: false, message: "沒有裝 pi-atrium 的 pre-commit hook：這個 repo 設了 core.hooksPath（自己的 hook 資料夾），pi-atrium 不改它。主 checkout 只靠 permission-gate 保護。" };
	}
	const common = git(mainTop, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
	if (!common) return { ok: false, message: "沒有裝 pre-commit hook：找不到 git 資料夾。" };
	const hooks = join(common, "hooks");
	const hook = join(hooks, "pre-commit");
	const want = hookScript([...new Set(["main", "master", ...branches])]);
	try {
		if (existsSync(hook)) {
			const now = readFileSync(hook, "utf8");
			if (now === want) return { ok: true, message: "pre-commit hook 已經裝好。" };
			if (!now.includes(HOOK_MARK)) {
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
			? `已裝 pre-commit hook（主 checkout 的預設分支上不能 commit），原本的 hook 改名為 ${CHAINED_HOOK}，照樣會執行。`
			: "已裝 pre-commit hook（主 checkout 的預設分支上不能 commit）。",
	};
}

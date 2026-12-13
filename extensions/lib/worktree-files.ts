/**
 * Gitignored files a new requirement worktree needs from the main checkout: `worktreeFiles` in the project
 * settings (lib/project.ts).
 *
 *   "worktreeFiles": { "copy": [".env", "config/master.key"], "link": ["node_modules", "storage"] }
 *
 * req_worktree puts them in place right after `git worktree add`, so no agent has to type `cp ../shop/.env .`
 * (which the permission gate asks about, since it names .env). `copy` makes a copy; `link` a symlink to the
 * main checkout's one, for large folders the worktrees share.
 *
 * Each entry must be a relative path inside the main checkout (no .., not .git or .pi-task, symlinks
 * followed), exist there, and be ignored by git (git check-ignore): this only fills in what git does not
 * bring, it never shares tracked files. One already in the worktree is left as it is. The agents still
 * never read a secret's contents without asking (rules.ts isSecretPath).
 * No pi imports: plain node.
 */
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, lstatSync, mkdirSync, symlinkSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { isWithin, realPath } from "./common.ts";

export interface WorktreeFiles {
	copy: string[];
	link: string[];
}

/** The error to show when the setting is wrong; undefined when it is right. */
export function checkWorktreeFiles(v: unknown): string | undefined {
	if (!v || typeof v !== "object" || Array.isArray(v)) return 'worktreeFiles 必須是物件，例如 {"copy":[".env"],"link":["node_modules"]}';
	for (const [k, list] of Object.entries(v)) {
		if (k !== "copy" && k !== "link") return `worktreeFiles 不認得的欄位：${k}（只能是 copy、link）`;
		if (!Array.isArray(list) || !list.every((p) => typeof p === "string")) return `worktreeFiles.${k} 必須是字串陣列`;
		const bad = list.find((p: string) => entryProblem(p));
		if (bad !== undefined) return `worktreeFiles.${k} 的「${bad}」：${entryProblem(bad)}`;
	}
	return undefined;
}

/** Why a path cannot be an entry (the written path alone; where it really is is checked when used). */
function entryProblem(p: string): string | undefined {
	if (!p.trim() || isAbsolute(p) || p.startsWith("~")) return "要寫成主 checkout 裡的相對路徑";
	const parts = p.split("/").filter((x) => x && x !== ".");
	if (!parts.length || parts.includes("..")) return "不能用 .. 或指到主 checkout 本身";
	if (parts[0] === ".git" || parts[0] === ".pi-task") return ".git 和 .pi-task 不能放進來";
	if (/[*?[\]{}]/.test(p)) return "不支援萬用字元";
	return undefined;
}

function ignored(main: string, rel: string): boolean {
	try {
		execFileSync("git", ["-C", main, "check-ignore", "-q", "--no-index", "--", rel], { stdio: "ignore", timeout: 10_000 });
		return true;
	} catch {
		return false;
	}
}

function exists(p: string): boolean {
	try {
		lstatSync(p);
		return true;
	} catch {
		return false;
	}
}

export interface WorktreeFilesResult {
	copied: string[];
	linked: string[];
	/** Entries left out, each with why. */
	skipped: string[];
}

/** Put the configured files from the main checkout `main` into the new worktree `wt`. Never throws. */
export function shareIgnoredFiles(main: string, wt: string, files: WorktreeFiles): WorktreeFilesResult {
	const out: WorktreeFilesResult = { copied: [], linked: [], skipped: [] };
	const mainReal = realPath(main);
	const entries: [string, "copy" | "link"][] = [...files.copy.map((p) => [p, "copy"] as [string, "copy"]), ...files.link.map((p) => [p, "link"] as [string, "link"])];
	for (const [rel, how] of entries) {
		const problem = entryProblem(rel);
		if (problem) {
			out.skipped.push(`${rel}（${problem}）`);
			continue;
		}
		const src = join(main, rel);
		const srcReal = realPath(src);
		if (!existsSync(src)) {
			out.skipped.push(`${rel}（主 checkout 裡沒有）`);
			continue;
		}
		if (srcReal === mainReal || !isWithin(srcReal, mainReal)) {
			out.skipped.push(`${rel}（實際位置不在主 checkout 裡）`);
			continue;
		}
		if (!ignored(main, rel)) {
			out.skipped.push(`${rel}（git 沒有忽略它：追蹤中的檔案 worktree 本來就有）`);
			continue;
		}
		const dest = join(wt, rel);
		if (exists(dest)) {
			out.skipped.push(`${rel}（worktree 裡已經有了）`);
			continue;
		}
		try {
			mkdirSync(dirname(dest), { recursive: true });
			if (how === "copy") {
				cpSync(srcReal, dest, { recursive: true, preserveTimestamps: true, errorOnExist: true, force: false });
				out.copied.push(rel);
			} else {
				symlinkSync(srcReal, dest);
				out.linked.push(rel);
			}
		} catch (e) {
			out.skipped.push(`${rel}（${(e as Error).message}）`);
		}
	}
	return out;
}

/** One line for req_worktree's answer; "" when nothing is configured. */
export function describeShared(r: WorktreeFilesResult): string {
	const parts = [
		...(r.copied.length ? [`已複製 ${r.copied.join("、")}`] : []),
		...(r.linked.length ? [`已連結 ${r.linked.join("、")}`] : []),
		...(r.skipped.length ? [`沒有放：${r.skipped.join("；")}`] : []),
	];
	return parts.length ? `worktreeFiles：${parts.join("，")}` : "";
}

/**
 * The reviewer: when a change is small enough to go without one, and what a review concluded.
 *
 * - review.smallChangeLines (lib/config.ts, default null: every change is reviewed). With a number, reviewer_start
 *   does not start a reviewer for a branch that changes at most that many lines (added + deleted, base...HEAD), in
 *   no file whose path is SENSITIVE and without weakened tests (lib/test-changes.ts): the gate and the verifier
 *   check such a change. force=true starts one anyway. Each skip is in the ledger (review-skipped).
 * - reviewOutcome: REVIEW.md's conclusion and how many items it lists under 必須修 and 建議. owner_report writes
 *   it to the ledger when a reviewer reports done (type "review"), so what reviews find can be counted later.
 * No pi imports: plain node.
 */
import { execFileSync } from "node:child_process";

export interface ChangeSize {
	/** Lines added plus lines deleted. A binary file counts as BINARY_LINES. */
	lines: number;
	files: string[];
}

/** What a binary file counts as: its diff has no lines, and nobody can tell how small it is. */
export const BINARY_LINES = 1000;

/**
 * Paths a reviewer always sees, however few lines change: who may do what (auth, sessions, permissions, secrets,
 * payments), what runs elsewhere (migrations, SQL, CI, containers, infrastructure, install and deploy scripts)
 * and what the project depends on.
 */
export const SENSITIVE =
	/auth|login|session|secur|permission|polic(y|ies)|secret|credential|token|password|crypt|payment|billing|sandbox|(^|\/)(db\/migrate|migrations?)\/|\.sql$|(^|\/)\.github\/|(^|\/)(Dockerfile[^/]*|(docker-)?compose[^/]*\.ya?ml)$|\.tf(vars)?$|(^|\/)\.env|(^|\/)(install|uninstall|deploy|release)[^/]*\.sh$|(^|\/)(package\.json|Gemfile|requirements[^/]*\.txt|go\.mod|Cargo\.toml|pyproject\.toml)$/i;

/** `git diff --numstat` as a size. */
export function parseNumstat(numstat: string): ChangeSize {
	const files: string[] = [];
	let lines = 0;
	for (const row of numstat.split("\n")) {
		const [added, deleted, ...path] = row.split("\t");
		if (!added || deleted === undefined || !path.length) continue;
		files.push(path.join("\t"));
		lines += added === "-" || deleted === "-" ? BINARY_LINES : Number(added) + Number(deleted);
	}
	return { lines, files };
}

/** What HEAD of `dir` changes since it left `base`. Undefined when git cannot tell. */
export function changeSizeIn(dir: string, base: string): ChangeSize | undefined {
	try {
		return parseNumstat(execFileSync("git", ["-C", dir, "diff", "--numstat", "--no-renames", `${base}...HEAD`], { encoding: "utf8", timeout: 30_000, maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] }));
	} catch {
		return undefined;
	}
}

/**
 * Why this change needs a reviewer, or undefined when it may go without one. Anything not known needs one:
 * no limit set, a size git could not tell, an empty diff (nothing committed yet, or a wrong base).
 */
export function reviewReason(size: ChangeSize | undefined, limit: number | null, testsWeakened: boolean): string | undefined {
	if (limit === null) return "沒有設定 review.smallChangeLines";
	if (!size) return "讀不到這個分支的變更大小";
	if (!size.files.length) return "這個分支相對 base 沒有變更";
	if (size.lines > limit) return `變更 ${size.lines} 行，超過 ${limit} 行`;
	const sensitive = size.files.find((f) => SENSITIVE.test(f));
	if (sensitive) return `改到敏感路徑 ${sensitive}`;
	if (testsWeakened) return "測試可能被放寬";
	return undefined;
}

export interface ReviewOutcome {
	/** 結論: merge (可以 merge), fix (需要修改), or unknown when REVIEW.md says neither. */
	verdict: "merge" | "fix" | "unknown";
	mustFix: number;
	suggestions: number;
}

/** An item of a list that says there is none: 無, 沒有, none, N/A, -. */
const NOTHING = /^[（(]?\s*(無|沒有|none|n\/a|-)?\s*[)）]?[。.]?$/i;

/** The list items (-, *, 1.) right under a `## <heading>` whose text starts with `heading`, until the next heading. */
function itemsUnder(md: string, heading: string): number {
	let inside = false;
	let n = 0;
	for (const line of md.split("\n")) {
		const h = /^#{1,6}\s+(.*)$/.exec(line);
		if (h) inside = h[1]!.trim().startsWith(heading);
		else if (inside) {
			const item = /^(?:[-*]|\d+[.)])\s+(.*)$/.exec(line);
			if (item && !NOTHING.test(item[1]!.trim())) n++;
		}
	}
	return n;
}

/** What a REVIEW.md (roles/reviewer.md's layout) concluded. */
export function reviewOutcome(md: string): ReviewOutcome {
	const line = /^結論[：:]\s*(.*)$/m.exec(md)?.[1] ?? "";
	const mustFix = itemsUnder(md, "必須修");
	const verdict = /需要修改/.test(line) ? "fix" : /可以\s*merge/i.test(line) ? "merge" : "unknown";
	return { verdict, mustFix, suggestions: itemsUnder(md, "建議（不擋 merge）") + itemsUnder(md, "建議補上的檢查") };
}

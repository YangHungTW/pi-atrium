/**
 * A requirement's branch name. By default feat/<ticket->id: the requirement id is already <YYYYMMDD>-<short english>,
 * the ticket number is optional (feat/PROJ-123-20261217-add-coupon, feat/20261217-add-coupon). When the person asks for
 * another name it is used as given (req_branch, owner_dispatch's branch), as long as git takes it, it is no environment's
 * base and no other requirement's, and no PR was opened from the old one (the PR stays on the old branch).
 *
 * The board's branch is data an agent could change: what is pushed (open_pr) is checked again here (pushTargetProblem).
 */

/** Branches never pushed to as a requirement's, besides the project's bases. */
const NEVER = ["main", "master", "HEAD"];

/** A ticket number as it goes in a branch name: letters, digits, - and _; "" when there is none. */
export function ticketPart(ticket: string | undefined): string {
	return (ticket ?? "")
		.trim()
		.replace(/[^A-Za-z0-9_-]+/g, "-")
		.replace(/^-+|-+$/g, "");
}

/** The default branch: feat/<ticket->id. */
export function defaultBranch(id: string, ticket?: string): string {
	const t = ticketPart(ticket);
	return `feat/${t ? `${t}-` : ""}${id}`;
}

/** Why git would not take `name` as a branch (git check-ref-format, kept to what a branch name needs), or undefined. */
export function branchNameProblem(name: string): string | undefined {
	if (!name) return "分支名稱是空的。";
	if (name.length > 200) return `分支名稱太長（${name.length} 個字元，最多 200）。`;
	if (!/^[A-Za-z0-9._/-]+$/.test(name)) return `分支名稱 ${name} 只能用英文字母、數字和 . _ / -。`;
	if (name.startsWith("-") || name.startsWith("/") || name.endsWith("/") || name.endsWith(".") || name.includes("//") || name.includes(".."))
		return `分支名稱 ${name} 不合 git 的規則（不能以 - 或 / 開頭、以 / 或 . 結尾，不能有 // 或 ..）。`;
	if (name.split("/").some((part) => part.startsWith(".") || part.endsWith(".lock"))) return `分支名稱 ${name} 不合 git 的規則（每一段不能以 . 開頭或以 .lock 結尾）。`;
	return undefined;
}

/** Why `branch` may not be a requirement's branch: not a branch name git takes, an environment's base, main/master. */
function notOwnBranch(branch: string, bases: string[]): string | undefined {
	const bad = branchNameProblem(branch);
	if (bad) return bad;
	if (bases.includes(branch) || NEVER.includes(branch)) return `${branch} 是環境的 base 或主要分支，不能當需求的分支。`;
	return undefined;
}

/** Why a new requirement may not take branch `wanted`, or undefined. */
export function newBranchProblem(wanted: string, bases: string[], others: string[]): string | undefined {
	const bad = notOwnBranch(wanted, bases);
	if (bad) return bad;
	if (others.includes(wanted)) return `${wanted} 已經是別的需求的分支。`;
	return undefined;
}

/**
 * Why requirement `r` may not move to branch `wanted`, or undefined. `others`: the branches of the project's other
 * requirements.
 */
export function renameProblem(r: { branch: string; prs: Record<string, { url: string }> }, wanted: string, bases: string[], others: string[]): string | undefined {
	if (wanted === r.branch) return `需求的分支已經是 ${wanted}。`;
	const bad = notOwnBranch(wanted, bases);
	if (bad) return bad;
	if (others.includes(wanted)) return `${wanted} 已經是別的需求的分支。`;
	const prs = Object.entries(r.prs);
	if (prs.length)
		return `已經從 ${r.branch} 開了 PR（${prs.map(([env, p]) => `${env}：${p.url}`).join("、")}），PR 綁在這條分支上，改名會讓 PR 斷掉，所以不改。要換名字請先關掉 PR，再請使用者決定。`;
	return undefined;
}

/**
 * Why `branch` may not be pushed for a requirement, or undefined: a name git takes, not an environment's base or
 * main/master, not another requirement's branch. The board's branch is data; the push trusts no more than this.
 */
export function pushTargetProblem(branch: string, bases: string[], others: string[] = []): string | undefined {
	const bad = notOwnBranch(branch, bases);
	if (bad) return `看板記錄的分支不能推：${bad}`;
	if (others.includes(branch)) return `看板記錄的分支 ${branch} 也是別的需求的分支，不推。`;
	return undefined;
}

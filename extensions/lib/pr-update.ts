/**
 * Updating a PR that is already open (open_pr when the environment's PR exists): where the requirement's
 * branch on origin stands against HEAD, the commits a rewrite would drop from it, and the push arguments.
 * Only <the approved commit>:refs/heads/req/<id> is ever pushed; a rewrite only with --force-with-lease=<ref>:<the remote
 * commit seen before asking>, never --force. The checks and the confirms are open_pr's (board.ts).
 */
type Exec = (cmd: string, args: string[], opts?: { timeout?: number }) => Promise<{ stdout: string; stderr?: string; code: number }>;

export interface Dropped {
	hash: string;
	title: string;
}

export type RemoteState =
	| { kind: "error"; message: string }
	| { kind: "same"; remote: string }
	| { kind: "ahead"; remote: string }
	| { kind: "rewrite"; remote: string; dropped: Dropped[]; total: number };

/** How many dropped commits are listed; the rest are counted. */
export const DROPPED_SHOWN = 10;

/** origin's req branch against head: the same commit, an ancestor (a plain push), or not (a rewrite drops commits). */
export async function remoteState(exec: Exec, wt: string, branch: string, head: string): Promise<RemoteState> {
	const ref = `refs/heads/${branch}`;
	const tracking = `refs/remotes/origin/${branch}`;
	const ls = await exec("git", ["-C", wt, "ls-remote", "origin", ref], { timeout: 60_000 });
	if (ls.code !== 0) return { kind: "error", message: `查不到 origin 上的 ${branch}：${ls.stderr || ls.stdout}` };
	if (!ls.stdout.trim()) return { kind: "error", message: `origin 上沒有 ${branch} 分支，不知道 PR 現在在哪個 commit。` };
	const fetch = await exec("git", ["-C", wt, "fetch", "origin", `+${ref}:${tracking}`], { timeout: 120_000 });
	if (fetch.code !== 0) return { kind: "error", message: `git fetch origin ${branch} 失敗：${fetch.stderr || fetch.stdout}` };
	const remote = (await exec("git", ["-C", wt, "rev-parse", tracking], { timeout: 10_000 })).stdout.trim();
	if (!/^[0-9a-f]{40,64}$/.test(remote)) return { kind: "error", message: `讀不到 origin/${branch} 的 commit。` };
	if (remote === head) return { kind: "same", remote };
	const anc = await exec("git", ["-C", wt, "merge-base", "--is-ancestor", remote, head], { timeout: 30_000 });
	if (anc.code === 0) return { kind: "ahead", remote };
	if (anc.code !== 1) return { kind: "error", message: `比不出 origin/${branch} 和 HEAD 的關係：${anc.stderr || anc.stdout}` };
	const log = await exec("git", ["-C", wt, "log", "--format=%H %s", remote, `^${head}`], { timeout: 30_000 });
	if (log.code !== 0) return { kind: "error", message: `列不出會消失的 commit：${log.stderr || log.stdout}` };
	const all = log.stdout.split("\n").filter(Boolean);
	const dropped = all.slice(0, DROPPED_SHOWN).map((l) => ({ hash: l.slice(0, 12), title: l.slice(l.indexOf(" ") + 1) }));
	return { kind: "rewrite", remote, dropped, total: all.length };
}

/** The dropped commits as lines for the person. */
export function droppedText(s: { dropped: Dropped[]; total: number }): string {
	const lines = s.dropped.map((d) => `- ${d.hash} ${d.title}`);
	if (s.total > s.dropped.length) lines.push(`…還有 ${s.total - s.dropped.length} 個（共 ${s.total} 個）`);
	return lines.join("\n");
}

/**
 * Why `branch` may not be pushed for requirement `id`, or undefined: only req/<id>, never an environment's base
 * (the board's branch is data; the push trusts no more than this).
 */
export function pushTargetProblem(id: string, branch: string, bases: string[]): string | undefined {
	if (branch !== `req/${id}`) return `看板記錄的分支是 ${branch}，不是 req/${id}，不推。`;
	if (bases.includes(branch)) return `${branch} 是環境的 base 分支，不推。`;
	return undefined;
}

/**
 * git arguments for the push: the commit that was accepted, gated and approved (never HEAD) to the req branch
 * only, no tags; with `lease`, a rewrite guarded by it.
 */
export function pushArgs(wt: string, branch: string, commit: string, lease?: string): string[] {
	const ref = `refs/heads/${branch}`;
	return ["-C", wt, "push", "--no-follow-tags", ...(lease ? [`--force-with-lease=${ref}:${lease}`] : []), "origin", `${commit}:${ref}`];
}

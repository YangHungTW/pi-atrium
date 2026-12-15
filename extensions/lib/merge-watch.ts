/**
 * The merge watch: the dispatcher's watch round (board.ts watchRound) also looks at every open requirement sitting
 * on a merge wait (a flow stage `type: "wait"`, e.g. prod-merged) and asks the PR platform whether its PR is merged.
 * Nothing else polls the platform: before this, the stage only finished when its owner called stage_done or
 * req_update done, so a PR merged on GitHub stayed on the board as waiting on the person.
 *
 * When the PR is merged: the PR is marked merged (it no longer counts as waiting on the person), the stage is
 * completed by the dispatcher, and
 *   - with stages left, the owner is told what is next (and the dispatcher too when it is the person's);
 *   - with none left, the requirement is done: requirements that waited on it are released, and the owner is
 *     told to clean up its worktree and branch.
 * A PR closed without merging is reported to the dispatcher, once: the person decides.
 *
 * A blocked requirement is left alone (someone is deciding something about it). It never asks anything: a written flow the person has not approved, an unapproved PR plugin or a requirement whose
 * flow changed under it (req_realign) is left alone, for the owner's tools to handle. Each requirement is checked
 * at most once every PI_ATRIUM_MERGE_CHECK_MS (default 5 minutes), to keep the platform calls few.
 */

import { isOpen, type Requirement, writeReq } from "./board-store.ts";
import { releaseWaiters } from "./blocked.ts";
import { appendLedger, clock, ownerOf } from "./common.ts";
import { completeStage, currentStage, flowMismatch, type Stage, stageName, WHO } from "./flow.ts";
import { type Exec, sendOrKeepWith } from "./herdr.ts";

export interface MergeWatchDeps {
	exec: Exec;
	/** The requirement's project flow as it is now, where to run, and its PR provider; error: leave it alone. */
	flowOf(r: Requirement): Promise<{ stages: Stage[]; dir: string; provider?: unknown } | { error: string }>;
	/** The PR's state as the platform says (OPEN, MERGED, CLOSED). */
	prState(dir: string, provider: unknown, url: string): Promise<{ state: string } | { error: string }>;
}

const checkedAt = new Map<string, number>();
const toldClosed = new Set<string>();

export function mergeCheckEveryMs(): number {
	const v = Number(process.env.PI_ATRIUM_MERGE_CHECK_MS);
	return Number.isFinite(v) && v >= 0 ? v : 5 * 60_000;
}

/** For tests: forget when each requirement was last checked. */
export function resetMergeWatch(): void {
	checkedAt.clear();
	toldClosed.clear();
}

/** One round. Returns lines for the dispatcher ("" when there is nothing to say). */
export async function watchMerges(reqs: Requirement[], deps: MergeWatchDeps): Promise<string> {
	const out: string[] = [];
	const every = mergeCheckEveryMs();
	for (const r of reqs) {
		// the recorded pointer says which ones can be on a merge wait: only those cost a look at the project
		// blocked: someone is deciding something about it; that comes first
		if (!isOpen(r) || r.status === "blocked" || r.type === "task" || r.stage?.type !== "wait") continue;
		const key = `${r.project}/${r.id}`;
		const now = clock().getTime();
		if (now - (checkedAt.get(key) ?? Number.NEGATIVE_INFINITY) < every) continue;
		checkedAt.set(key, now);
		try {
			const line = await checkOne(r, deps);
			if (line) out.push(line);
		} catch (e) {
			appendLedger({ type: "merge-watch-error", project: r.project, id: r.id, error: (e as Error).message });
		}
	}
	return out.join("\n");
}

async function checkOne(r: Requirement, deps: MergeWatchDeps): Promise<string> {
	const f = await deps.flowOf(r);
	if ("error" in f) return "";
	if (flowMismatch(r, f.stages)) return "";
	const stage = currentStage(r, f.stages);
	if (!stage || stage.type !== "wait" || !stage.pr) return "";
	const pr = r.prs[stage.pr];
	if (!pr) return "";
	const st = await deps.prState(f.dir, f.provider, pr.url);
	if ("error" in st) {
		appendLedger({ type: "merge-watch-error", project: r.project, id: r.id, url: pr.url, error: st.error });
		return "";
	}
	const head = `[${r.project}] ${r.id}「${r.title}」`;
	if (st.state === "CLOSED") {
		const key = `${r.project}/${r.id}/${pr.url}`;
		if (toldClosed.has(key)) return "";
		toldClosed.add(key);
		appendLedger({ type: "merge-watch", project: r.project, id: r.id, url: pr.url, state: "CLOSED" });
		return `${head}：${stage.pr} PR 被關掉了，沒有 merge（${pr.url}）。要重開、改做法還是殺掉這個需求，請使用者決定。`;
	}
	if (st.state !== "MERGED") return "";

	const at = clock().toISOString();
	pr.merged = at;
	const note = "PR 已 merge（自動偵測）";
	const next = completeStage(r, f.stages, stage, "dispatcher", note);
	r.updated = at;
	r.history.push({ ts: at, status: r.status, note: `完成關卡「${stageName(stage)}」：${note}`, by: "dispatcher" });
	appendLedger({ type: "stage", project: r.project, id: r.id, stage: stage.id, by: "merge-watch" });
	const owner = ownerOf(r.project);
	const forOwner = { project: r.project, req: r.id };

	if (next) {
		writeReq(r);
		const person = WHO[next.type] === "person";
		sendOrKeepWith(
			deps.exec,
			owner,
			`${head}：${pr.url} 已經 merge，關卡「${stageName(stage)}」自動完成了。下一個關卡：${stageName(next)}${person ? "（要等使用者，總管會處理）" : "，請繼續（stage_done）"}。`,
			forOwner,
		);
		return `${head}：${stage.pr} PR 已 merge，自動完成「${stageName(stage)}」。下一個關卡：${stageName(next)}${person ? "，等你處理" : "，負責人會接著做"}。`;
	}

	r.status = "done";
	r.history.push({ ts: at, status: "done", note: `所有關卡都完成了（${stage.pr} PR 已 merge，自動偵測）`, by: "dispatcher" });
	writeReq(r);
	appendLedger({ type: "req", project: r.project, id: r.id, status: "done", by: "merge-watch" });
	sendOrKeepWith(
		deps.exec,
		owner,
		`${head}：${pr.url} 已經 merge，需求已自動標記完成。請收尾：移除它的 worktree${r.worktree ? `（${r.worktree}）` : ""}和分支 ${r.branch}，不用再呼叫 req_update。`,
		forOwner,
	);
	const freed = releaseWaiters(r, "dispatcher", deps.exec);
	return `${head}：${stage.pr} PR 已 merge，需求完成了（自動偵測）。${freed ? `\n${freed}` : ""}`;
}

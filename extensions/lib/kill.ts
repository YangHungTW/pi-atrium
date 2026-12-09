/**
 * Killing a requirement once the person said so, shared by board.ts's req_kill (the dialog, or the front end's
 * answer it waits for) and the engine interface's `decide kill` (a kill ask the front end opened itself, with
 * no tool waiting on it): the same confirm, the same board, ledger and message (docs/engine-protocol.md).
 * No pi imports: bin/pi-atrium runs it.
 */
import { type Requirement, writeReq } from "./board-store.ts";
import { appendLedger, clock, ownerOf, type Role } from "./common.ts";

/** The kill confirm's title and detail: the same words open the same ask (lib/ask-bridge.ts). */
export function killConfirm(r: Requirement, reason: string): { title: string; detail: string } {
	return {
		title: `殺掉 ${r.project} / ${r.id}？`,
		detail: `${r.title}\n理由：${reason}${r.spec?.metric ? `\n指標：${r.spec.metric}` : ""}${
			Object.keys(r.prs).length ? `\n會請負責人關閉：${Object.values(r.prs).map((p) => p.url).join("、")}` : ""
		}`,
	};
}

/** The person's answer to the kill confirm, in the ledger. */
export function recordKillDecision(r: Requirement, reason: string, ok: boolean) {
	appendLedger({ type: "kill", project: r.project, id: r.id, decision: ok ? "approved" : "denied", reason });
}

/** The person approved: killed on the board, its owner told. `send`: hc send (lib/herdr.ts); returns what it says. */
export function applyKill(r: Requirement, reason: string, by: Role, send: (to: string | undefined, text: string) => string): string {
	const now = clock().toISOString();
	r.status = "killed";
	r.killed = { at: now, reason };
	r.updated = now;
	r.history.push({ ts: now, status: "killed", note: `使用者決定殺掉：${reason}`, by });
	writeReq(r);
	return r.type === "task"
		? send(r.owner, `使用者決定停止這個任務（${reason}）。請停下手上的工作，不用再交付。`)
		: send(
				ownerOf(r.project),
				`使用者決定殺掉 ${r.id}（${reason}）。請停掉它的 worker，關閉還開著的 PR（會跳確認視窗請使用者核准），問使用者要不要移除 worktree；如果是因為 agent 做不到，用 impossible 記下來。`,
			);
}

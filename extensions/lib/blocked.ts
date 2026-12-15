/**
 * Why a requirement is blocked, and who is told when what it waits for is over.
 *
 * `blocked` on the board is three different situations (BLOCK_REASONS): the person must decide something
 * (decision), an agent waits at a permission dialog (permission, with its terminal), or the requirement only
 * waits for another requirement of the same project (dependency, with its id): nothing for the person to do.
 * req_update and task_update take the reason (blockFor); a call without one keeps none, read as a decision.
 *
 * When a requirement others wait on closes (releaseWaiters), each waiting one's owner is told, once: on done
 * that it can continue; on killed or cancelled that what it waited for will never come, and the dispatcher is
 * told too (the waiting requirement then shows as needing the person: flow/requirement.ts blockedOn).
 * No pi imports: bin/pi-atrium runs it (lib/engine-write.ts, decide kill).
 */
import { BLOCK_REASONS, type Blocked, isOpen, listReqs, readReq, type Requirement, STATUS_LABEL, writeReq } from "./board-store.ts";
import { appendLedger, clock, ownerOf, type Role } from "./common.ts";
import { type Exec, reportToDispatcherWith, sendOrKeepWith } from "./herdr.ts";

/** For the tools' parameter descriptions. */
export const REASON_HELP =
	"decision: the person must decide something (a split proposal, a contract question, a kill suggestion). " +
	"permission: an agent waits at a permission dialog the person must answer; give terminal. " +
	"dependency: it only waits for another requirement of this project to be done (e.g. the previous one of a chain split for the PR size limit); give waitsOn. The person is not asked to do anything, and you are told when that requirement is done.";

/**
 * What to keep on `r` for a move to blocked: the reason with its terminal or requirement, or nothing when no
 * reason is given. Refused: an unknown reason, a missing terminal or id, a dependency on itself, on a
 * requirement that is not on the board or is closed already, or one that would wait in a circle.
 */
export function blockFor(r: Requirement, p: { reason?: string; terminal?: string; waitsOn?: string }): { blocked: Blocked | undefined } | { error: string } {
	const reason = p.reason?.trim();
	const terminal = p.terminal?.trim();
	const waitsOn = p.waitsOn?.trim();
	if (!reason) return terminal || waitsOn ? { error: "有 terminal 或 waitsOn 時要給 reason（permission 或 dependency）。" } : { blocked: undefined };
	if (!(BLOCK_REASONS as readonly string[]).includes(reason)) return { error: `reason 不對：${reason}。可用：${BLOCK_REASONS.join(", ")}` };
	if (reason === "decision") return { blocked: { reason } };
	if (reason === "permission") {
		const who = terminal ?? (r.type === "task" ? r.owner : undefined);
		return who ? { blocked: { reason, terminal: who } } : { error: "reason=permission 要給 terminal：哪個 terminal（agent）卡在權限確認。" };
	}
	if (!waitsOn) return { error: "reason=dependency 要給 waitsOn：在等的需求 id（同一個專案）。" };
	if (waitsOn === r.id) return { error: "需求不能等自己。" };
	const dep = readReq(r.project, waitsOn);
	if (!dep) return { error: `看板上找不到 ${r.project}/${waitsOn}，不能等它。` };
	if (!isOpen(dep)) {
		return { error: dep.status === "done" ? `${waitsOn} 已經完成，不用等，可以直接繼續。` : `${waitsOn} ${STATUS_LABEL[dep.status]}，不會完成。需要使用者決定怎麼處理時，用 reason=decision。` };
	}
	// follow what it waits on, in turn: coming back to r is a circle nobody would ever leave
	const chain = [r.id, dep.id];
	for (let cur: Requirement | undefined = dep; cur?.status === "blocked" && cur.blocked?.reason === "dependency" && cur.blocked.waitsOn; ) {
		const next: string = cur.blocked.waitsOn;
		if (next === r.id) return { error: `這樣會互相等待，誰都不會動：${[...chain, r.id].join(" → ")}。` };
		if (chain.includes(next)) break;
		chain.push(next);
		cur = readReq(r.project, next);
	}
	return { blocked: { reason, waitsOn } };
}

/**
 * `closed` is done, killed or cancelled: tell the owner of every requirement that waits on it, once
 * (blocked.told keeps what was told; the board's history gets a line). The message goes with `hc send`; when
 * that fails (the terminal is gone) it is kept in the outbox for the dispatcher. `callerIsOwner` (req_update):
 * the caller is the project's owner, so the returned text, for the tool's result, is the telling. killed or
 * cancelled: the dispatcher is told too. Returns the messages, one a line ("" when nothing waited).
 */
export function releaseWaiters(closed: Requirement, by: Role, exec: Exec, callerIsOwner = false): string {
	if (isOpen(closed)) return "";
	const done = closed.status === "done";
	const lines: string[] = [];
	for (const w of listReqs(closed.project)) {
		if (w.status !== "blocked" || w.blocked?.reason !== "dependency" || w.blocked.waitsOn !== closed.id || w.blocked.told === closed.status) continue;
		const tool = w.type === "task" ? "task_update" : "req_update";
		const head = w.type === "task" ? "[任務]" : `[${w.project}]`;
		const text = done
			? `${head} ${w.id}「${w.title}」在等的 ${closed.id}「${closed.title}」已經完成，${w.id} 可以繼續了：用 ${tool} 把它改回進行中的狀態。`
			: `${head} ${w.id}「${w.title}」在等的 ${closed.id}「${closed.title}」${STATUS_LABEL[closed.status]}，不會完成了。${w.id} 現在需要使用者決定怎麼處理（繼續、改做法或取消）。`;
		const now = clock().toISOString();
		w.blocked.told = closed.status;
		w.updated = now;
		w.history.push({ ts: now, status: w.status, note: done ? `在等的 ${closed.id} 已經完成，可以繼續` : `在等的 ${closed.id} ${STATUS_LABEL[closed.status]}，不會完成：需要使用者決定`, by });
		writeReq(w);
		appendLedger({ type: "dependency", project: w.project, id: w.id, waitsOn: closed.id, status: closed.status });
		if (!(callerIsOwner && w.type !== "task")) sendOrKeepWith(exec, w.type === "task" ? w.owner : ownerOf(w.project), text, w.type === "task" ? undefined : { project: w.project, req: w.id });
		if (!done) reportToDispatcherWith(exec, text);
		lines.push(text);
	}
	return lines.join("\n");
}

/**
 * owner-context: keep the project owner's context small. The owner runs on the most expensive model and lives
 * as long as its project, so every <hc> report, file it read and tool result stays in what each later turn
 * pays for. pi compacts only when the window is nearly full; the owner does not need that much: what a
 * requirement is at lives on the board and in .pi-task/req/<id>/REQ.md, which it reads again when needed.
 *
 * When an owner's run has settled (agent_settled, not aborted, idle, nothing queued) with more context than
 * owner.compactAtTokens (lib/config.ts, default 80000; null: off), it compacts, keeping what is not written
 * anywhere else. One at a time; each is written to the ledger (owner-compact).
 *
 * The dispatcher the same (dispatcher.compactAtTokens, default 60000; ledger dispatcher-compact): it lives as long as
 * the office and every report lands in its context. What it must keep is what the person said and what waits for them.
 */
import type { ContextUsage, ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { appendLedger, getRole, type Role } from "./lib/common.ts";
import { config } from "./lib/config.ts";

export const OWNER_COMPACT_INSTRUCTIONS = [
	"你是專案負責人。需求的狀態都記在看板（board 工具）和 .pi-task/req/<id>/REQ.md，壓縮之後隨時可以重讀，所以摘要不用重複它們。",
	"摘要只留看板和檔案裡沒有的事：",
	"- 每個還在進行的需求：id、目前階段、在等誰（worker、reviewer、驗收員、研究員、使用者）",
	"- 總管問了、還沒用 owner_reply 回答的問題",
	"- 使用者說過、還沒寫進合約（req_define）的決定",
	"- 正在進行中、還沒做完的下一步",
	"不要留程式碼、檔案內容、指令輸出或已經結束的需求的細節。",
].join("\n");

/** The dispatcher's: it holds no project's state, only what the person said and what waits for them. */
export const DISPATCHER_COMPACT_INSTRUCTIONS = [
	"你是總管。需求和任務的狀態都記在看板（board 工具），壓縮之後隨時可以重查，所以摘要不用重複它們。",
	"摘要只留看板上沒有的事：",
	"- 使用者交代過、還沒交出去或還沒完成的事（原話）",
	"- 你問了使用者、他還沒回答的問題；他問了你、你還沒回答的問題",
	"- 你已經告訴過使用者、正在等他處理的事（一行一件，不用細節）",
	"- 使用者說過的偏好和決定（例如怎麼稱呼、哪些事不用問他）",
	"不要留 agent 回報的全文、指令、路徑、終端編號，或已經結束的需求的細節。",
].join("\n");

/** The limit and the instructions for a role that compacts early; undefined for the others. */
export function compactFor(role: Role): { limit: number | null; instructions: string } | undefined {
	if (role === "owner") return { limit: config().owner.compactAtTokens, instructions: OWNER_COMPACT_INSTRUCTIONS };
	if (role === "dispatcher") return { limit: config().dispatcher.compactAtTokens, instructions: DISPATCHER_COMPACT_INSTRUCTIONS };
	return undefined;
}

/** Whether a settled run should compact now. */
export function shouldCompact(role: Role, aborted: boolean, usage: ContextUsage | undefined, limit: number | null): boolean {
	return (role === "owner" || role === "dispatcher") && !aborted && limit !== null && usage?.tokens != null && usage.tokens > limit;
}

export default function ownerContext(pi: ExtensionAPI) {
	let busy = false;
	pi.on("agent_settled", async (event, ctx) => {
		if (busy || !ctx.isIdle() || ctx.hasPendingMessages()) return;
		const role = getRole();
		const how = compactFor(role);
		if (!how) return;
		const { limit } = how;
		const usage = ctx.getContextUsage();
		if (!shouldCompact(role, event.aborted, usage, limit)) return;
		busy = true;
		const tokens = usage!.tokens;
		ctx.compact({
			customInstructions: how.instructions,
			onComplete: () => {
				busy = false;
				appendLedger({ type: role === "owner" ? "owner-compact" : "dispatcher-compact", ok: true, tokens, limit });
			},
			onError: (e) => {
				busy = false;
				appendLedger({ type: role === "owner" ? "owner-compact" : "dispatcher-compact", ok: false, tokens, limit, error: e.message });
			},
		});
	});
}

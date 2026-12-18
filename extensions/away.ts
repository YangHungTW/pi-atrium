/**
 * /away: the person says they are leaving, or back (lib/away.ts).
 *
 *   /away        whether away mode is on, since when, and how many asks were kept
 *   /away on     nothing waits for the person from now on: asks are refused and kept, reports are kept
 *   /away off    back: the kept asks and reports come as one list, and the agents that asked may try again
 *
 * A slash command only, in the dispatcher's session with the manager on: there is no tool for it, so no model
 * can say the person left or came back. Away mode never approves anything; it only refuses and keeps.
 */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { awayReport, awayState, endAway, readDeferred, startAway } from "./lib/away.ts";
import { appendLedger, getRole } from "./lib/common.ts";
import { managerEnabled } from "./lib/config.ts";
import { keepOutbox, outboxMessage, takeOutbox } from "./lib/outbox.ts";

const STATUS = "pi-atrium-away";
/** "12-18 23:10", in the person's own time zone. */
const when = (iso: string) => {
	const d = new Date(iso);
	const p = (n: number) => String(n).padStart(2, "0");
	return Number.isNaN(d.getTime()) ? iso : `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
};

/** What an agent whose ask was refused is told when the person is back. */
export const BACK_NOTE =
	"使用者回來了（離開模式結束）。離開期間因為沒有人能核准而被擋下的動作，現在可以照原本的做法再試一次：會照常跳確認視窗。已經因此標成 blocked 的需求或任務，試成功後記得更新狀態。";

export default function away(pi: ExtensionAPI) {
	if (getRole() !== "dispatcher" || !managerEnabled()) return;

	const show = (ctx: ExtensionContext) => {
		try {
			const on = awayState();
			if (ctx.hasUI) ctx.ui.setStatus(STATUS, on ? `離開模式 · ${when(on.since)} 起` : undefined);
		} catch {
			// cosmetic only
		}
	};

	// a dispatcher started while away mode is still on says so: it is easy to forget
	pi.on("session_start", async (_event, ctx) => {
		show(ctx);
		const on = awayState();
		try {
			if (on && ctx.hasUI) ctx.ui.notify(`離開模式還開著（${when(on.since)} 起）：agent 的確認都會被擋下並留著。回來了請輸入 /away off。`, "warning");
		} catch {}
	});

	pi.registerCommand("away", {
		description: "Away mode: /away on when you leave (nothing waits for you; asks are refused and kept), /away off when you are back (one list of what waited), /away for the state",
		handler: async (args, ctx) => {
			const arg = args.trim().toLowerCase();
			const on = awayState();
			if (arg === "on") {
				const state = startAway();
				show(ctx);
				ctx.ui.notify(
					on
						? `離開模式已經開著（${when(state.since)} 起）。`
						: "離開模式開始：agent 需要你確認的動作會直接擋下並留著（不會代你核准任何事），要給你的回報先存起來。已經開著的確認視窗不受影響，要先處理請用 /asks。回來時輸入 /away off。",
					"info",
				);
				return;
			}
			if (arg === "off") {
				const ended = endAway();
				show(ctx);
				if (!ended) return ctx.ui.notify("離開模式沒有開著。", "info");
				// everything kept for the person, now (the watch round did not take it while away)
				const taken = takeOutbox();
				keepOutbox(taken.filter((e) => e.project && e.req)); // an owner's: the watch round sends those again
				const reports = outboxMessage(taken.filter((e) => !(e.project && e.req)));
				pi.sendMessage({ customType: "atrium-away", content: awayReport(ended.state, ended.deferred, reports), display: true }, { triggerTurn: true, deliverAs: "followUp" });
				// each agent that was refused may try again; its dialog then shows as usual
				const terminals = [...new Set(ended.deferred.map((a) => a.terminal).filter((t): t is string => !!t && t !== process.env.HC_TERMINAL_ID))];
				for (const to of terminals) {
					void pi
						.exec("hc", ["send", to, BACK_NOTE], { timeout: 30_000 })
						.then((r) => appendLedger({ type: "away-back", to, ok: r.code === 0 }))
						.catch(() => appendLedger({ type: "away-back", to, ok: false }));
				}
				ctx.ui.notify(`離開模式結束（${when(ended.state.since)} 起）。擋下的確認 ${ended.deferred.length} 筆，已通知 ${terminals.length} 個 agent 可以再試；清單交給總管整理。`, "info");
				return;
			}
			if (arg) return ctx.ui.notify("用法：/away（狀態）、/away on（離開）、/away off（回來）", "warning");
			ctx.ui.notify(on ? `離開模式開著（${when(on.since)} 起），目前擋下 ${readDeferred().length} 筆確認。回來了請輸入 /away off。` : "離開模式沒有開著。要離開時輸入 /away on。", "info");
		},
	});
}

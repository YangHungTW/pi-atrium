/**
 * Running agents kept up to date (lib/lifecycle.ts): an idle agent reloads after install.sh ran, and hands over
 * to a new session of the same role when asked.
 *
 *   /handover              this agent: summary, then a new session in this terminal (new model and settings)
 *   /handover all          every running agent, each when it is idle
 *   /handover <terminal>   the agent in that terminal (the id /agents and `hc ls` show, e.g. t3p)
 *
 * Checked when a run settles and every PI_ATRIUM_LIFECYCLE_EVERY_MS (30 s) while the session lives; acted on only
 * when the agent is idle with nothing queued. A hand-over comes before a reload (the new session loads the new
 * code anyway). Each is written to the ledger (agent-reload, agent-handover).
 */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { appendLedger, getRole } from "./lib/common.ts";
import { clearRequest, handoffInstructions, handoverRequested, installChanged, readStamp, requestHandover, writeHandoff } from "./lib/lifecycle.ts";

/** pi's own refusals of a compaction that has nothing to summarise: the hand-over goes on without a summary. */
const NOTHING_TO_SUMMARISE = /nothing to compact|already compacted/i;

export default function lifecycle(pi: ExtensionAPI) {
	const loaded = readStamp();
	const started = Date.now();
	const key = process.env.HC_TERMINAL_ID;
	const go = process.env.PI_ATRIUM_HANDOVER_GO;
	let busy = false;
	let timer: ReturnType<typeof setInterval> | undefined;

	function handOver(ctx: ExtensionContext) {
		busy = true;
		const role = getRole();
		const finish = (summary: string) => {
			const file = writeHandoff(key ?? `pid-${process.pid}`, role, summary, go!);
			clearRequest(key);
			appendLedger({ type: "agent-handover", ok: true, file });
			ctx.shutdown();
		};
		ctx.compact({
			customInstructions: handoffInstructions(role),
			onComplete: (r) => finish(r.summary),
			onError: (e) => {
				if (NOTHING_TO_SUMMARISE.test(e.message)) return finish("");
				busy = false;
				clearRequest(key); // not again every 30 seconds: the person asks again
				appendLedger({ type: "agent-handover", ok: false, error: e.message });
				if (ctx.hasUI) ctx.ui.notify(`換人沒有完成：寫交接摘要失敗（${e.message}）。這個 session 照常繼續，可以再試一次 /handover。`, "error");
			},
		});
	}

	function check(ctx: ExtensionContext) {
		if (busy || !ctx.isIdle() || ctx.hasPendingMessages()) return;
		if (go && handoverRequested(key, started)) return handOver(ctx);
		if (installChanged(loaded)) {
			busy = true;
			appendLedger({ type: "agent-reload", from: loaded, to: readStamp() });
			void pi.sendUserMessage("/atrium-reload", { expandPromptTemplates: true });
		}
	}

	pi.on("session_start", (_event, ctx) => {
		const every = Number(process.env.PI_ATRIUM_LIFECYCLE_EVERY_MS ?? 30_000);
		if (timer || !(every > 0)) return;
		timer = setInterval(() => {
			try {
				check(ctx);
			} catch {
				// a context gone stale (the session was replaced): the next session_start sets a new timer
			}
		}, every);
		timer.unref?.();
	});
	pi.on("session_shutdown", () => {
		if (timer) clearInterval(timer);
		timer = undefined;
	});
	pi.on("agent_settled", (event, ctx) => {
		if (!event.aborted) check(ctx);
	});

	pi.registerCommand("atrium-reload", {
		description: "重新載入 pi-atrium 的程式和角色說明（install.sh 之後會自動執行）",
		handler: async (_args, ctx) => {
			await ctx.reload();
			return;
		},
	});

	pi.registerCommand("handover", {
		description: "換人：寫交接摘要，在同一個終端開新的 session（套用新的模型和設定）。all：所有執行中的 agent；或指定終端編號",
		handler: async (args, ctx) => {
			const target = String(args ?? "").trim();
			if (!target) {
				if (!go) return ctx.ui.notify("這個 agent 不是用支援換人的啟動腳本開的（pi-dispatcher、pi-owner…，引擎模式除外），沒辦法原地換人。", "error");
				if (busy) return ctx.ui.notify("已經在換人或重新載入了。", "info");
				ctx.ui.notify("換人：先寫交接摘要，寫完會在這個終端開新的 session。", "info");
				return handOver(ctx);
			}
			if (!requestHandover(target)) return ctx.ui.notify(`「${target}」不是終端編號。用 /agents 或 hc ls 看編號，或用 /handover all。`, "error");
			appendLedger({ type: "agent-handover-request", target });
			ctx.ui.notify(
				target === "all"
					? "已要求所有執行中的 agent 換人：每一個會在自己閒下來時寫交接、原地開新的 session（包括這一個）。正在做事或在等權限確認的，做完才換。"
					: `已要求 ${target} 換人：它閒下來時會寫交接、原地開新的 session。`,
				"info",
			);
			if (target === "all" && go) check(ctx);
		},
	});
}

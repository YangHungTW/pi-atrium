/**
 * ledger: one JSON line per model response in ~/.pi/ledger/YYYY-MM.jsonl
 * (role, herdr terminal, model, tokens, cost), plus gate decisions written
 * by the other extensions. `/ledger` shows this month's cost by role and model.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { appendLedger, clock, LEDGER_DIR } from "./lib/common.ts";

interface UsageLike {
	input?: number;
	output?: number;
	cacheRead?: number;
	cacheWrite?: number;
	totalTokens?: number;
	cost?: { total?: number };
}

export default function ledger(pi: ExtensionAPI) {
	let sessionId = "";

	pi.on("session_start", async (event, ctx) => {
		sessionId = ctx.sessionManager.getSessionId();
		appendLedger({ type: "session", reason: event.reason, session: sessionId, cwd: ctx.cwd });
	});

	pi.on("turn_end", async (event, ctx) => {
		const msg = event.message as { role?: string; provider?: string; model?: string; usage?: UsageLike };
		if (msg.role !== "assistant" || !msg.usage) return;
		const u = msg.usage;
		appendLedger({
			type: "usage",
			session: sessionId,
			cwd: ctx.cwd,
			provider: msg.provider,
			model: msg.model,
			input: u.input ?? 0,
			output: u.output ?? 0,
			cacheRead: u.cacheRead ?? 0,
			cacheWrite: u.cacheWrite ?? 0,
			cost: u.cost?.total ?? 0,
		});
	});

	pi.registerCommand("ledger", {
		description: "This month's model cost by role and model (from ~/.pi/ledger)",
		handler: async (_args, ctx) => {
			const file = join(LEDGER_DIR, `${clock().toISOString().slice(0, 7)}.jsonl`);
			if (!existsSync(file)) {
				ctx.ui.notify("這個月還沒有紀錄", "info");
				return;
			}
			const totals = new Map<string, { cost: number; turns: number }>();
			let gates = 0;
			for (const line of readFileSync(file, "utf8").split("\n")) {
				if (!line) continue;
				try {
					const r = JSON.parse(line) as { type?: string; role?: string; model?: string; cost?: number; decision?: string };
					if (r.type === "usage") {
						const key = `${r.role ?? "?"} · ${r.model ?? "?"}`;
						const t = totals.get(key) ?? { cost: 0, turns: 0 };
						t.cost += r.cost ?? 0;
						t.turns += 1;
						totals.set(key, t);
					} else if (r.type === "gate" && r.decision !== "allowed") {
						gates += 1;
					}
				} catch {
					// skip broken lines
				}
			}
			const rows = [...totals.entries()].sort((a, b) => b[1].cost - a[1].cost);
			const sum = rows.reduce((s, [, t]) => s + t.cost, 0);
			const text = [
				`本月合計 $${sum.toFixed(2)}`,
				...rows.map(([k, t]) => `${k}: $${t.cost.toFixed(2)}（${t.turns} 次回應）`),
				`被擋下或拒絕的操作：${gates} 次`,
			].join("\n");
			ctx.ui.notify(text, "info");
		},
	});
}

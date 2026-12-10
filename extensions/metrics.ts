/**
 * metrics: the three signals that show whether more ambition is safe.
 *
 *   1. Rework rate (slop): of requirements that reached a PR, how many went back to work after
 *      the PR was opened or after done, plus revert commits on the production branch.
 *   2. Evidence to decision: how long things wait for the person — plan approval, environment
 *      verification, final merge.
 *   3. Killed on time: of experiments past their kill date, how many were decided by then.
 *
 * If rework goes up, add verification (better checks, smaller PRs) before adding ambition.
 *
 * Command /metrics [days], tool `metrics` (dispatcher).
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { CLOSED, listReqs, type Requirement } from "./lib/board-store.ts";
import { clock, getRole, QUICK_CMD_MS } from "./lib/common.ts";
import { loadProject } from "./lib/project.ts";

const HOUR = 3_600_000;

function median(xs: number[]): number | undefined {
	if (!xs.length) return undefined;
	const s = [...xs].sort((a, b) => a - b);
	const m = Math.floor(s.length / 2);
	return s.length % 2 ? s[m] : (s[m - 1]! + s[m]!) / 2;
}

const fmt = (h: number | undefined) => (h === undefined ? "—" : h < 48 ? `${h.toFixed(1)} 小時` : `${(h / 24).toFixed(1)} 天`);
const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%（${a}/${b}）` : "—（沒有資料）");

export interface Signals {
	window: number;
	reachedPr: number;
	reworked: number;
	reverts: Record<string, number>;
	planWait: number[];
	verifyWait: number[];
	mergeWait: number[];
	acceptWait: number[];
	waitingNow: { what: string; hours: number }[];
	pastKillBy: number;
	killedOnTime: number;
	overdue: string[];
	shipped: number;
	killed: number;
}

export function computeSignals(reqs: Requirement[], days: number, now = clock().getTime()): Omit<Signals, "reverts"> {
	const since = now - days * 24 * HOUR;
	const recent = reqs.filter((r) => Date.parse(r.updated) >= since);
	// reached the person for checking: a PR was opened, or a task was delivered
	const reachedPr = recent.filter((r) => Object.keys(r.prs).length > 0 || r.history.some((h) => h.status === "delivered"));
	const reworked = reachedPr.filter((r) => (r.rework ?? 0) > 0);

	const planWait: number[] = [];
	const verifyWait: number[] = [];
	const mergeWait: number[] = [];
	const acceptWait: number[] = [];
	const waitingNow: { what: string; hours: number }[] = [];
	for (const r of recent) {
		// plan_review -> the next status set after it
		r.history.forEach((h, i) => {
			if (h.status !== "plan_review") return;
			const next = r.history.slice(i + 1).find((x) => x.status !== "plan_review");
			if (next) planWait.push((Date.parse(next.ts) - Date.parse(h.ts)) / HOUR);
			else if (r.status === "plan_review") waitingNow.push({ what: `${r.project}/${r.id} 計畫待確認`, hours: (now - Date.parse(h.ts)) / HOUR });
		});
		r.history.forEach((h, i) => {
			if (h.status !== "delivered") return;
			const next = r.history.slice(i + 1).find((x) => x.status !== "delivered");
			if (next) acceptWait.push((Date.parse(next.ts) - Date.parse(h.ts)) / HOUR);
			else if (r.status === "delivered") waitingNow.push({ what: `任務 ${r.id} 等你收下`, hours: (now - Date.parse(h.ts)) / HOUR });
		});
		for (const [env, pr] of Object.entries(r.prs)) {
			const opened = Date.parse(pr.opened);
			if (r.verified[env]) verifyWait.push((Date.parse(r.verified[env]!) - opened) / HOUR);
			else if (!CLOSED.includes(r.status)) waitingNow.push({ what: `${r.project}/${r.id} ${env} 等驗證`, hours: (now - opened) / HOUR });
		}
		if (r.status === "done") {
			const lastPr = Object.values(r.prs).sort((a, b) => b.opened.localeCompare(a.opened))[0];
			const doneAt = r.history.filter((h) => h.status === "done").at(-1)?.ts;
			if (lastPr && doneAt) mergeWait.push((Date.parse(doneAt) - Date.parse(lastPr.opened)) / HOUR);
		}
	}

	const experiments = reqs.filter((r) => r.spec?.kind === "experiment" && r.spec.killBy);
	let pastKillBy = 0;
	let killedOnTime = 0;
	const overdue: string[] = [];
	for (const r of experiments) {
		const deadline = Date.parse(`${r.spec!.killBy}T23:59:59`);
		if (deadline > now || deadline < since) continue;
		pastKillBy++;
		const decided = r.history.find((h) => h.status === "killed" || h.status === "done");
		if (decided && Date.parse(decided.ts) <= deadline) killedOnTime++;
		else if (!decided) overdue.push(`${r.project}/${r.id}（${r.spec!.killBy}）`);
	}
	return {
		window: days,
		reachedPr: reachedPr.length,
		reworked: reworked.length,
		planWait,
		verifyWait,
		mergeWait,
		acceptWait,
		waitingNow: waitingNow.sort((a, b) => b.hours - a.hours),
		pastKillBy,
		killedOnTime,
		overdue,
		shipped: recent.filter((r) => r.status === "done").length,
		killed: recent.filter((r) => r.status === "killed").length,
	};
}

export function renderSignals(s: Signals): string {
	const reverts = Object.entries(s.reverts);
	const revertTotal = reverts.reduce((n, [, c]) => n + c, 0);
	const lines = [
		`過去 ${s.window} 天：完成 ${s.shipped} 個需求，殺掉 ${s.killed} 個`,
		"",
		"1. 回退率（垃圾指標）",
		`   開了 PR 或交付之後又回去重做：${pct(s.reworked, s.reachedPr)}`,
		`   production 分支上的 revert commit：${revertTotal}${reverts.length ? `（${reverts.map(([p, c]) => `${p} ${c}`).join("、")}）` : ""}`,
		"",
		"2. 從證據到決策的時間（中位數）",
		`   計畫確認：${fmt(median(s.planWait))}`,
		`   環境驗證：${fmt(median(s.verifyWait))}`,
		`   最後一個 PR 到完成：${fmt(median(s.mergeWait))}`,
		`   任務交付到收下：${fmt(median(s.acceptWait))}`,
		...(s.waitingNow.length
			? ["   現在還在等你的：", ...s.waitingNow.slice(0, 8).map((w) => `   • ${w.what}，已等 ${fmt(w.hours)}`)]
			: []),
		"",
		"3. 準時殺掉的比例",
		`   到期的實驗準時做出決定：${pct(s.killedOnTime, s.pastKillBy)}`,
		...(s.overdue.length ? [`   逾期沒決定：${s.overdue.join("、")}`] : []),
		"",
		s.reachedPr >= 3 && s.reworked / s.reachedPr > 0.3
			? "→ 回退率偏高：先補驗證（更明確的完成定義、更好的檢查指令、更小的 PR），再加野心。"
			: s.waitingNow.length >= 3
				? "→ 瓶頸在你的決策：先清掉等你的項目，再開新需求。"
				: "→ 驗證跟得上，可以試更有野心的需求。",
	];
	return lines.join("\n");
}

export default function metrics(pi: ExtensionAPI) {
	async function revertCounts(days: number): Promise<Record<string, number>> {
		const out: Record<string, number> = {};
		const seen = new Set<string>();
		for (const r of listReqs()) {
			if (seen.has(r.project)) continue;
			seen.add(r.project);
			const project = await loadProject(pi.exec.bind(pi), r.projectPath);
			const base = project.config.environments.at(-1)?.base ?? "main";
			const ref = (await pi.exec("git", ["-C", r.projectPath, "rev-parse", "--verify", "--quiet", `origin/${base}`], { timeout: QUICK_CMD_MS })).code === 0 ? `origin/${base}` : base;
			const log = await pi.exec("git", ["-C", r.projectPath, "log", ref, `--since=${days}.days`, "-i", "--grep=^revert", "--format=%h"], { timeout: 15_000 });
			const n = log.code === 0 ? log.stdout.split("\n").filter(Boolean).length : 0;
			if (n) out[r.project] = n;
		}
		return out;
	}

	async function report(days: number): Promise<string> {
		const s = computeSignals(listReqs(), days);
		return renderSignals({ ...s, reverts: await revertCounts(days) });
	}

	pi.registerTool({
		name: "metrics",
		label: "Metrics",
		description:
			"The three signals: rework rate (slop), time from evidence to decision, experiments killed on time. Use it for a weekly review, and before taking on a bigger batch of work.",
		parameters: Type.Object({ days: Type.Optional(Type.Number({ description: "Window in days, default 30" })) }),
		async execute(_id, params) {
			if (getRole() !== "dispatcher" && getRole() !== "solo") return { content: [{ type: "text", text: "只有總管能看指標。" }], details: {} };
			return { content: [{ type: "text", text: await report(params.days ?? 30) }], details: {} };
		},
	});

	pi.registerCommand("metrics", {
		description: "Rework rate, evidence-to-decision time, experiments killed on time (default: last 30 days)",
		handler: async (args, ctx) => {
			const days = Number(args.trim()) || 30;
			ctx.ui.notify(await report(days), "info");
		},
	});
}

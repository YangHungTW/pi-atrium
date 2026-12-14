/**
 * owner_report: a worker's or reviewer's report to its requirement's owner (done, stuck, a question).
 *
 *   owner_report(kind, text)          (worker / reviewer, in the requirement's worktree; solo as with verify_report)
 *   research_report(id, kind, text)   (researcher, in the project's main checkout: lib/research.ts)
 *
 * Not to the `reach` address of the task message (the terminal that started it, gone after a hand-over): to the
 * owner the board has now (r.owner), else owner-<project>, else the outbox with project and requirement, which
 * sends it to owner-<project> again before the dispatcher gets it (lib/herdr.ts reportToOwnerWith,
 * lib/outbox.ts redeliverToOwners). The message starts with who sends it and for which requirement.
 * Anywhere but the board's worktree of a requirement, on its branch, it is refused and nothing is sent.
 */
import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { appendLedger, getRole, realPath, slug } from "./lib/common.ts";
import { listReqs } from "./lib/board-store.ts";
import { checkoutOf, projectKeyOf } from "./lib/main-checkout.ts";
import { reportToOwnerWith } from "./lib/herdr.ts";
import { displayName, withTerminal } from "./lib/agent-names.ts";
import { researchDir } from "./lib/research.ts";
import { reviewOutcome } from "./lib/review-policy.ts";

const text = (t: string) => ({ content: [{ type: "text" as const, text: t }], details: {} });

const KINDS: Record<string, string> = { done: "完成", stuck: "卡住", question: "提問", note: "通知" };

/** The first line the owner reads: which agent ("worker - Mina · add-login (t3p)"), which requirement, what kind of report. */
export function reportHeader(role: string, who: string | undefined, project: string, id: string, kind: string): string {
	const label = role === "worker" || role === "reviewer" ? displayName(`${role[0]}-${id}`) : role === "researcher" ? displayName(`q-${id}`) : role;
	return `[${withTerminal(label, who)} · ${project}/${id} · ${KINDS[kind] ?? kind}]`;
}

export default function reportTools(pi: ExtensionAPI) {
	/**
	 * A researcher ends once its answer is reported (herdr only): the answer is in ANSWER.md, and pi would wait for a
	 * next message for ever. A later question (research_start, same id) starts it again with a handoff
	 * (lib/restart.ts). `sending`: the report's hc calls, which must be over before pi goes.
	 */
	let endAfterReport = false;
	const sending: Promise<unknown>[] = [];
	pi.on("agent_settled", async (event, ctx) => {
		if (!endAfterReport) return;
		endAfterReport = false;
		for (let n = -1; n !== sending.length; ) {
			n = sending.length;
			await Promise.all(sending);
			await new Promise((res) => setTimeout(res, 50)); // a second address, or the outbox, starts after the first fails
		}
		sending.length = 0;
		// the owner asked again in the meantime, or the person stopped the run: stay
		if (event.aborted || ctx.hasPendingMessages()) return;
		appendLedger({ type: "agent-ended", why: "research-reported" });
		ctx.shutdown();
	});

	pi.registerTool({
		name: "owner_report",
		label: "Report to owner",
		description:
			"Report to the owner of the requirement whose worktree you are in: done (one status line and the absolute path of SUMMARY.md / REVIEW.md), stuck, or a question you must ask before going on. Use this instead of `hc send` to the task message's reach address: it reaches the requirement's current owner even after the owner changed, and is kept and resent when no owner can be reached.",
		parameters: Type.Object({
			kind: Type.String({ description: "done, stuck, question or note" }),
			text: Type.String({ description: "The report itself" }),
		}),
		async execute(_id, p, _signal, _onUpdate, ctx) {
			const role = getRole();
			if (role !== "worker" && role !== "reviewer" && role !== "solo") return text("只有 worker 和 reviewer 用 owner_report 回報負責人。");
			if (!Object.hasOwn(KINDS, p.kind)) return text(`kind 要是 ${Object.keys(KINDS).join("、")} 其中之一，沒有送出。`);
			const body = String(p.text ?? "").trim();
			if (!body) return text("回報內容是空的，沒有送出。");
			const c = checkoutOf(ctx.cwd);
			if (!c) return text(`${ctx.cwd} 不是 git repo，沒有送出。`);
			if (c.main) return text("owner_report 只在需求的 worktree 裡用（不是主 checkout），沒有送出。");
			const top = realPath(c.top);
			const r = listReqs().find((x) => x.worktree && realPath(x.worktree) === top);
			if (!r) return text(`看板上沒有哪個需求的 worktree 是 ${c.top}，沒有送出。`);
			if (r.branch !== c.branch) return text(`${c.top} 目前的分支是 ${c.branch || "（detached）"}，不是需求的 ${r.branch}，沒有送出。`);
			const who = process.env.HC_TERMINAL_ID;
			const msg = `${reportHeader(role, who, r.project, r.id, p.kind)} ${body}`;
			appendLedger({ type: "owner-report", project: r.project, id: r.id, kind: p.kind, from: who ?? role });
			// what the review concluded, so that what reviews find can be counted (lib/review-policy.ts)
			if (role === "reviewer" && p.kind === "done") {
				let md: string | undefined;
				try {
					md = readFileSync(join(top, ".pi-task", "REVIEW.md"), "utf8");
				} catch {
					// no REVIEW.md: recorded as such
				}
				appendLedger({ type: "review", project: r.project, id: r.id, from: who ?? role, ...(md === undefined ? { verdict: "missing" } : reviewOutcome(md)) });
			}
			const sent = reportToOwnerWith((cmd, args, opts) => pi.exec(cmd, args, opts), r, msg);
			return text(sent || "你就是這個需求的負責人，沒有另外送出。");
		},
	});

	pi.registerTool({
		name: "research_report",
		label: "Research report",
		description:
			"Researcher: report to the project's owner (done: one line and the absolute path of ANSWER.md; stuck; question; note). It reaches the owner even after the owner changed, and is kept and resent when no owner can be reached.",
		parameters: Type.Object({
			id: Type.String({ description: "The research id from your task, e.g. 20261216-ask-counts" }),
			kind: Type.String({ description: "done, stuck, question or note" }),
			text: Type.String({ description: "The report itself" }),
		}),
		async execute(_id, p, _signal, _onUpdate, ctx) {
			const role = getRole();
			if (role !== "researcher" && role !== "solo") return text("只有研究員用 research_report 回報負責人。");
			if (!Object.hasOwn(KINDS, p.kind)) return text(`kind 要是 ${Object.keys(KINDS).join("、")} 其中之一，沒有送出。`);
			const body = String(p.text ?? "").trim();
			if (!body) return text("回報內容是空的，沒有送出。");
			const c = checkoutOf(ctx.cwd);
			if (!c?.main) return text("research_report 只在專案的主 checkout 裡用，沒有送出。");
			const id = slug(String(p.id ?? ""));
			if (!id) return text("id 是空的，沒有送出。");
			const project = projectKeyOf(c.top);
			const who = process.env.HC_TERMINAL_ID;
			const msg = `${reportHeader("researcher", who, project, id, p.kind)} ${body}${p.kind === "done" ? `（答案：${researchDir(c.top, id)}/ANSWER.md）` : ""}`;
			appendLedger({ type: "research-report", project, id, kind: p.kind, from: who ?? role });
			const ends = role === "researcher" && p.kind === "done" && !!process.env.HC_TERMINAL_ID;
			const sent = reportToOwnerWith(
				(cmd, args, opts) => {
					const call = pi.exec(cmd, args, opts);
					if (ends) sending.push(call.catch(() => undefined));
					return call;
				},
				{ project, id },
				msg,
			);
			if (ends && sent) endAfterReport = true;
			return text(sent ? `${sent}${ends ? "\n研究完成：這一輪結束後這個 session 會自動結束。負責人之後再問，會重開一個研究員，從 ANSWER.md 和這個資料夾的筆記接上。" : ""}` : "沒有可回報的負責人。");
		},
	});
}

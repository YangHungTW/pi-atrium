/**
 * verify_report: the verifier's acceptance of a requirement (lib/acceptance.ts says what acceptance is).
 *
 *   verify_report(verdict, items[{ done, pass, how, evidence[] }], notes?)   (verifier, in the requirement's worktree)
 *
 * Checks: run from a requirement's worktree (the board's, on the branch it records), every item of the definition
 * of done answered once, a pass item has evidence, the verdict matches the items, no uncommitted changes to
 * tracked files (the pass is for a commit). Then it records r.acceptance at HEAD, writes .pi-task/VERIFY.md and
 * tells the requirement's owner (r.owner, else owner-<project>); when both fail, the outbox (lib/herdr.ts reportToOwnerWith).
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { appendLedger, clock, getRole, realPath, TASK_DIR } from "./lib/common.ts";
import { listReqs, writeReq } from "./lib/board-store.ts";
import { checkoutOf } from "./lib/main-checkout.ts";
import { reportToOwnerWith } from "./lib/herdr.ts";
import { displayName, withTerminal } from "./lib/agent-names.ts";
import { type AcceptanceItem, ownerMessage, recordAcceptance, renderVerifyMd, reportError, type Verdict } from "./lib/acceptance.ts";

const text = (t: string) => ({ content: [{ type: "text" as const, text: t }], details: {} });

export default function verifyTools(pi: ExtensionAPI) {
	pi.registerTool({
		name: "verify_report",
		label: "Acceptance report",
		description:
			"Record the acceptance of the requirement whose worktree you are in: one item per entry of the definition of done (numbered from 1), each with how you checked it and the evidence you saw (command and exit code with the decisive output lines, screenshot paths relative to the worktree, quoted page text). An item you could not check is a fail, with the reason. verdict=pass only when every item passed. The owner is told; a pass is for the current commit only.",
		parameters: Type.Object({
			verdict: Type.String({ description: "pass or fail" }),
			items: Type.Array(
				Type.Object({
					done: Type.Number({ description: "Which item of the definition of done, from 1" }),
					pass: Type.Boolean({ description: "Whether it holds" }),
					how: Type.String({ description: "What you did to check it" }),
					evidence: Type.Array(Type.String(), { description: "What you saw that proves it (or shows why not)" }),
				}),
				{ description: "One entry per item of the definition of done" },
			),
			notes: Type.Optional(Type.String({ description: "Anything else the owner should know (flaky test, a risk you noticed)" })),
		}),
		async execute(_id, p, _signal, _onUpdate, ctx) {
			const role = getRole();
			if (role !== "verifier" && role !== "solo") return text("只有驗收員能回報驗收結果。");
			const c = checkoutOf(ctx.cwd);
			if (!c || c.main) return text("verify_report 只在需求的 worktree 裡用（不是主 checkout）。");
			const top = realPath(c.top);
			const r = listReqs().find((x) => x.worktree && realPath(x.worktree) === top);
			if (!r) return text(`看板上沒有哪個需求的 worktree 是 ${c.top}。`);
			if (r.branch !== c.branch) return text(`${c.top} 目前的分支是 ${c.branch || "（detached）"}，不是需求的 ${r.branch}。`);
			if (!r.spec) return text("這個需求沒有完成定義。請負責人先用 req_define 寫下。");
			const items = p.items as AcceptanceItem[];
			const bad = reportError(r.spec.done, p.verdict, items);
			if (bad) return text(`沒有記錄：${bad}`);
			const exec = pi.exec.bind(pi);
			const dirty = await exec("git", ["-C", c.top, "status", "--porcelain", "--untracked-files=no"], { timeout: 10_000 });
			if (dirty.code !== 0) return text(`讀不出 git 狀態：${dirty.stderr || dirty.stdout}`);
			if (dirty.stdout.trim()) {
				return text(`worktree 有未 commit 的變更，驗收要對應一個 commit。驗收員不改程式碼：把這些變更還原（git checkout -- <檔案>），或請負責人讓 worker commit：\n${dirty.stdout.trim()}`);
			}
			const head = await exec("git", ["-C", c.top, "rev-parse", "HEAD"], { timeout: 10_000 });
			if (head.code !== 0 || !/^[0-9a-f]{40}$/.test(head.stdout.trim())) return text(`讀不出 HEAD：${head.stderr || head.stdout}`);
			const now = clock().toISOString();
			const a = recordAcceptance(r, { verdict: p.verdict as Verdict, items, notes: p.notes }, now, head.stdout.trim(), process.env.HC_TERMINAL_ID ?? role);
			r.updated = now;
			writeReq(r);
			const file = join(c.top, TASK_DIR, "VERIFY.md");
			try {
				mkdirSync(join(c.top, TASK_DIR), { recursive: true });
				writeFileSync(file, renderVerifyMd(r, a));
			} catch (e) {
				return text(`已記錄到看板，但寫不出 ${file}：${(e as Error).message}`);
			}
			appendLedger({ type: "acceptance", project: r.project, id: r.id, verdict: a.verdict, round: a.round, commit: a.commit, failed: a.items.filter((i) => !i.pass).map((i) => i.done) });
			const by = role === "verifier" ? withTerminal(displayName(`v-${r.id}`), process.env.HC_TERMINAL_ID) : undefined;
			const msg = ownerMessage(r, a, file, by);
			// report-always-back: to the owner the board has, else owner-<project> (the owner now, after a hand-over);
			// when neither takes it, kept in the outbox, sent to owner-<project> again, then the dispatcher (lib/outbox.ts)
			const sent = reportToOwnerWith((cmd, args, opts) => pi.exec(cmd, args, opts), r, msg);
			return text(`已記錄驗收：${a.verdict === "pass" ? "通過" : "沒過"}（第 ${a.round} 輪，commit ${a.commit.slice(0, 12)}），寫在 ${file}。${sent}`);
		},
	});
}

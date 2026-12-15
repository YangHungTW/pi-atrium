/**
 * tasks: work that belongs to no project — research and write-ups, file and data clean-up,
 * one-off scripts, homelab operations.
 *
 *   ~/pi-tasks/<id>/            the task's folder: TASK.md (the brief), RESULT.md + outputs
 *   ~/.pi/board/_tasks/<id>.json  on the same board as project requirements
 *
 * No worktree, no PR, no plan review: the assistant starts at once. The safety net is the
 * permission gate (ssh, deletes, uploads, files outside the folder still wait for approval),
 * and the task is done only when the person accepts the delivery.
 *
 * kind=admin starts pi-admin instead of an assistant: the only agent allowed to change global
 * settings and skills, and every action it takes waits for the person's approval (admin.ts).
 * Starting it asks the person first.
 *
 * Tools
 *   task_start   (dispatcher)  create the folder and brief, start an assistant (or the admin) in herdr
 *   task_update  (assistant)   progress, blocked (with the reason: lib/blocked.ts), delivered (needs RESULT.md); reports to the dispatcher
 *   task_accept  (dispatcher)  the person accepted the delivery: done. In engine mode (PI_ATRIUM_ENGINE=1) the
 *                              person says so through the front end: an accept confirm (lib/ask-bridge.ts) it answers
 * Killing a task uses req_kill with project "_tasks".
 */
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { ID_RE, isOpen, readReq, type Requirement, STATUS_LABEL, type Status, statusText, writeReq } from "./lib/board-store.ts";
import { blockFor, REASON_HELP, releaseWaiters } from "./lib/blocked.ts";
import { appendLedger, clock, getRole, isWithin, TASKS_PROJECT, TASKS_ROOT } from "./lib/common.ts";
import { sendOrStart, StartError } from "./lib/restart.ts";
import { confirmVia } from "./lib/ask-bridge.ts";
import { adminEnabled, engineMode } from "./lib/config.ts";
import { hcSend, reportToDispatcher } from "./lib/herdr.ts";
import { KIND_LABEL, KINDS, newId, renderTaskMd, taskRequirement } from "./lib/task-brief.ts";

const TASK_STATUSES: Status[] = ["implementing", "blocked", "delivered", "cancelled"];

export default function tasks(pi: ExtensionAPI) {
	const role = getRole();
	const text = (t: string) => ({ content: [{ type: "text" as const, text: t }], details: {} });

	pi.registerTool({
		name: "task_start",
		label: "Start task",
		description:
			"Start a task that belongs to no project (research and write-ups, file or data clean-up, one-off scripts, machine and service operations). Creates ~/pi-tasks/<id>/ with the brief and starts an assistant there in herdr; it begins at once, no plan review. kind=admin is for global settings and skills (~/.pi/agent, ~/.agents/skills, atrium.env, herdr settings): it starts pi-admin, asks the person to confirm first, and every change the admin makes waits for approval. Use projects' owners for anything that changes a project's code, and the pi-atrium project for pi-atrium's own code.",
		parameters: Type.Object({
			title: Type.String({ description: "Short title" }),
			brief: Type.String({ description: "What the person wants, in their words, with all the context you have" }),
			kind: Type.Optional(Type.String({ description: `One of: ${KINDS.join(", ")}` })),
			done: Type.Optional(Type.Array(Type.String(), { description: "What done looks like, if the person said so" })),
			id: Type.Optional(Type.String({ description: "Optional id, lowercase, e.g. 20261207-nas-disk-report" })),
		}),
		async execute(_id, p, _signal, _onUpdate, ctx) {
			if (role !== "dispatcher" && role !== "solo") return text("只有總管能開新任務。");
			const kind = (KINDS as readonly string[]).includes(p.kind ?? "") ? (p.kind as (typeof KINDS)[number]) : "other";
			const isAdmin = kind === "admin";
			if (isAdmin) {
				if (!adminEnabled()) return text("這個 office 關閉了管理員（引擎模式或 PI_ATRIUM_ADMIN=0），不能開管理員任務。");
				if (!ctx.hasUI) return text("要請管理員處理全域設定，需要使用者在互動模式確認。");
				const ok = await ctx.ui.confirm(
					"要請管理員改全域設定嗎？",
					`${p.title}\n\n${p.brief}\n\n管理員每一個寫入或指令都會再請你核准。`,
					{ blockedKind: "permission" },
				);
				appendLedger({ type: "admin-start", title: p.title, decision: ok ? "approved" : "denied" });
				if (!ok) return text("使用者沒有同意啟動管理員。");
			}
			const id = p.id ?? newId(p.title);
			if (!ID_RE.test(id)) return text(`任務 id 格式不對：${id}（小寫英數與 -，3 到 64 字）`);
			if (readReq(TASKS_PROJECT, id)) return text(`任務 ${id} 已經存在。`);
			const dir = join(TASKS_ROOT, id);
			if (existsSync(dir)) return text(`${dir} 已經存在，換一個 id。`);
			mkdirSync(dir, { recursive: true });

			const r = taskRequirement({ id, dir, title: p.title, brief: p.brief, kind, done: p.done ?? [], by: role });
			writeFileSync(join(dir, "TASK.md"), renderTaskMd(r, kind));
			writeReq(r);
			appendLedger({ type: "task-start", id, kind });

			const launcher = isAdmin ? "pi-admin" : "pi-assistant";
			const who = isAdmin ? "管理員" : "助理";
			if (!process.env.HC_TERMINAL_ID) {
				return text(
					`已建立任務 ${id}：${dir}\n不在 herdr 裡，沒辦法自動啟動${who}。請在 Herdr App 開分頁，到這個資料夾執行 ${launcher}，或：hc run --bg --outlive-parent --name ${r.owner} --cwd ${dir} ${launcher} "照 TASK.md 做"`,
				);
			}
			const name = r.owner!;
			const hc = (args: string[], timeout = 60_000) => pi.exec("hc", args, { timeout });
			try {
				await sendOrStart(hc, { name, cwd: dir, message: `任務說明在 ${dir}/TASK.md，現在開始。`, run: (m) => ["run", "--bg", "--outlive-parent", "--name", name, "--cwd", dir, launcher, m], first: "run" });
			} catch (e) {
				if (!(e instanceof StartError) || !e.result) throw e;
				return text(`已建立任務 ${id}（${dir}），但啟動${who}失敗：${e.result.stdout}`);
			}
			return text(`已開始任務 ${id}「${r.title}」：${who} ${r.owner} 在 ${dir} 工作${isAdmin ? "，每個變更都會請使用者核准" : ""}，交付時會回報。`);
		},
	});

	pi.registerTool({
		name: "task_update",
		label: "Task update",
		description:
			"Report progress on your task to the dispatcher (and the board). status: implementing (working; say what you are on), blocked (always with reason: decision when you need the person, e.g. a choice, access, a missing file; see reason), delivered (done: RESULT.md must exist in the task folder), cancelled (not needed after all). Call it whenever something changes for the person.",
		parameters: Type.Object({
			status: Type.String({ description: `One of: ${TASK_STATUSES.join(", ")}` }),
			note: Type.String({ description: "One or two lines for the person" }),
			id: Type.Optional(Type.String({ description: "Task id (default: this task folder)" })),
			reason: Type.Optional(Type.String({ description: `With status=blocked, why. ${REASON_HELP.replaceAll("requirement", "task").replace("of this project ", "")}` })),
			terminal: Type.Optional(Type.String({ description: "reason=permission: the terminal waiting at the permission dialog (default: yours)" })),
			waitsOn: Type.Optional(Type.String({ description: "reason=dependency: the id of the task it waits for" })),
		}),
		async execute(_id, p, _signal, _onUpdate, ctx) {
			if (role !== "assistant" && role !== "admin" && role !== "solo") return text("只有任務的助理或管理員能更新任務。");
			const id = p.id ?? basename(ctx.cwd);
			const r = readReq(TASKS_PROJECT, id);
			if (!r || r.type !== "task") return text(`找不到任務 ${id}。`);
			if ((role === "assistant" || role === "admin") && !isWithin(ctx.cwd, join(TASKS_ROOT, id))) return text("只能更新自己資料夾的任務。");
			if (!(TASK_STATUSES as string[]).includes(p.status)) return text(`狀態不對：${p.status}。可用：${TASK_STATUSES.join(", ")}`);
			if (!isOpen(r)) return text(`這個任務已經${STATUS_LABEL[r.status]}。`);
			const status = p.status as Status;
			if (status === "delivered" && !existsSync(join(r.worktree ?? r.projectPath, "RESULT.md"))) {
				return text("交付前要在任務資料夾寫 RESULT.md：結論、成果檔案、怎麼驗證的、還有什麼不確定。");
			}
			const why = status === "blocked" ? blockFor(r, p) : undefined;
			if (why && "error" in why) return text(why.error);
			if (why) r.blocked = why.blocked;
			if (r.status === "delivered" && status === "implementing") r.rework = (r.rework ?? 0) + 1;
			const now = clock().toISOString();
			r.status = status;
			r.updated = now;
			r.history.push({ ts: now, status, note: p.note, by: role });
			writeReq(r);
			appendLedger({ type: "task", id: r.id, status });
			const where = status === "delivered" ? `成果在 ${r.worktree}（先看 RESULT.md）。` : "";
			const sent = reportToDispatcher(pi, `[任務] ${r.id}「${r.title}」：${statusText(r)}。${p.note}${where}`);
			const freed = releaseWaiters(r, role, (cmd, args, opts) => pi.exec(cmd, args, opts));
			return text(`已更新任務 ${r.id} → ${statusText(r)}。${sent}${freed ? `\n${freed}` : ""}`);
		},
	});

	pi.registerTool({
		name: "task_accept",
		label: "Accept task",
		description: "The person accepted a task's delivery: mark it done. Only on the person's word. If they want changes instead, send them to the assistant (hc send a-<id>).",
		parameters: Type.Object({ id: Type.String({ description: "Task id" }) }),
		async execute(_id, p, _signal, _onUpdate, ctx) {
			if (role !== "dispatcher" && role !== "solo") return text("只有總管能收下任務。");
			const r = readReq(TASKS_PROJECT, p.id);
			if (!r || r.type !== "task") return text(`找不到任務 ${p.id}。`);
			if (r.status !== "delivered") return text(`任務還沒交付（${STATUS_LABEL[r.status]}），不能收下。`);
			// engine mode: the person accepts in the front end (pi-atrium decide accept); without it, their word to the dispatcher
			if (engineMode()) {
				const { ok, ended } = await confirmVia(ctx, `收下任務 ${r.id}？`, r.title, { kind: "accept", subject: { project: TASKS_PROJECT, req: r.id }, dialog: { blockedKind: "permission" } });
				if (!ok) return text(ended === "cancelled" ? "已取消，沒有收下。" : "使用者沒有確認收下。");
				// the task may have changed while the person decided
				const now = readReq(TASKS_PROJECT, p.id);
				if (now?.status !== "delivered") return text(`任務已經不是已交付（${now ? STATUS_LABEL[now.status] : "不見了"}），沒有收下。`);
				Object.assign(r, now);
			}
			const now = clock().toISOString();
			r.status = "done";
			r.updated = now;
			r.history.push({ ts: now, status: "done", note: "使用者確認收下", by: role });
			writeReq(r);
			appendLedger({ type: "task", id: r.id, status: "done" });
			const sent = hcSend(pi, r.owner, "使用者已經收下這個任務，可以結束了。");
			const freed = releaseWaiters(r, role, (cmd, args, opts) => pi.exec(cmd, args, opts));
			return text(`已收下任務 ${r.id}。${sent}${freed ? `（${freed}）` : ""}助理的 terminal 可以用 hc kill a-${r.id}; hc rm a-${r.id} 清掉。`);
		},
	});
}

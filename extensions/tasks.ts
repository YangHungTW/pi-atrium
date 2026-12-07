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
 *   task_update  (assistant)   progress, blocked, delivered (needs RESULT.md); reports to the dispatcher
 *   task_accept  (dispatcher)  the person accepted the delivery: done
 * Killing a task uses req_kill with project "_tasks".
 */
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { ID_RE, isOpen, readReq, type Requirement, STATUS_LABEL, type Status, writeReq } from "./lib/board-store.ts";
import { appendLedger, getRole, isWithin, TASKS_PROJECT, TASKS_ROOT } from "./lib/common.ts";
import { dispatcherAddress, hcSend } from "./lib/herdr.ts";

const KINDS = ["research", "files", "ops", "script", "admin", "other"] as const;
const KIND_LABEL: Record<(typeof KINDS)[number], string> = {
	research: "查資料、寫報告",
	files: "檔案或資料整理",
	ops: "維運（機器、服務）",
	script: "一次性腳本",
	admin: "全域設定與 skills（管理員，每個動作都要使用者核准）",
	other: "其他",
};
const TASK_STATUSES: Status[] = ["implementing", "blocked", "delivered", "cancelled"];

function newId(title: string, now = new Date()): string {
	const day = now.toISOString().slice(0, 10).replace(/-/g, "");
	const words = title
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 40);
	const time = now.toISOString().slice(11, 19).replace(/:/g, "");
	return words.length >= 3 ? `${day}-${words}` : `${day}-task-${time}`;
}

function renderTaskMd(r: Requirement, kind: (typeof KINDS)[number]): string {
	const s = r.spec!;
	return `# ${r.title}

任務：${r.id}　類型：${KIND_LABEL[kind]}　資料夾：${r.worktree}

## 要做什麼
${s.goal}

## 完成的樣子
${s.done.map((d) => `- [ ] ${d}`).join("\n")}

## 護欄
${s.guardrails.map((g) => `- ${g}`).join("\n")}

## 交付
- 成果放在這個資料夾
- 交付前寫 RESULT.md：結論先講、成果檔案清單、怎麼驗證的、還有什麼不確定
- 用 task_update（status=delivered）回報，等使用者確認收下
`;
}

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

			const now = new Date().toISOString();
			const done = (p.done ?? []).map((d) => d.trim()).filter(Boolean);
			const r: Requirement = {
				type: "task",
				id,
				project: TASKS_PROJECT,
				projectPath: dir,
				worktree: dir,
				title: p.title.trim(),
				status: "implementing",
				branch: "",
				owner: isAdmin ? `admin-${id}` : `a-${id}`,
				created: now,
				updated: now,
				spec: {
					kind: "feature",
					goal: p.brief.trim(),
					guardrails: [
						"成果只放在這個任務資料夾；要動到資料夾外的檔案、其他機器或服務時，確認視窗會請使用者核准",
						"改東西之前先保留原狀（備份、複本或可以還原的步驟），寫進 RESULT.md",
						...(kind === "ops" ? ["先唯讀檢查，確認原因後才做變更；每個變更都寫下怎麼還原"] : []),
						...(isAdmin
							? [
									"只改全域設定與 skills：~/.pi/agent（不含 auth.json）、~/.agents/skills、atrium.env、herdr 設定；每一個寫入和指令都要使用者核准",
									"不改 pi-atrium 的程式：那要當成專案（~/Projects/pi-atrium）走需求流程",
								]
							: []),
					],
					done: done.length ? done : ["RESULT.md 寫清楚結論與成果", "使用者確認收下"],
					checks: [],
					constraints: [],
				},
				prs: {},
				verified: {},
				history: [{ ts: now, status: "implementing", note: `開始任務（${KIND_LABEL[kind]}）`, by: role }],
			};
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
			const res = await pi.exec(
				"hc",
				["run", "--bg", "--outlive-parent", "--name", r.owner!, "--cwd", dir, launcher, `任務說明在 ${dir}/TASK.md，現在開始。`],
				{ timeout: 60_000 },
			);
			if (res.code !== 0) return text(`已建立任務 ${id}（${dir}），但啟動${who}失敗：${res.stdout}`);
			return text(`已開始任務 ${id}「${r.title}」：${who} ${r.owner} 在 ${dir} 工作${isAdmin ? "，每個變更都會請使用者核准" : ""}，交付時會回報。`);
		},
	});

	pi.registerTool({
		name: "task_update",
		label: "Task update",
		description:
			"Report progress on your task to the dispatcher (and the board). status: implementing (working; say what you are on), blocked (need the person: a decision, access, a missing file), delivered (done: RESULT.md must exist in the task folder), cancelled (not needed after all). Call it whenever something changes for the person.",
		parameters: Type.Object({
			status: Type.String({ description: `One of: ${TASK_STATUSES.join(", ")}` }),
			note: Type.String({ description: "One or two lines for the person" }),
			id: Type.Optional(Type.String({ description: "Task id (default: this task folder)" })),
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
			if (r.status === "delivered" && status === "implementing") r.rework = (r.rework ?? 0) + 1;
			const now = new Date().toISOString();
			r.status = status;
			r.updated = now;
			r.history.push({ ts: now, status, note: p.note, by: role });
			writeReq(r);
			appendLedger({ type: "task", id: r.id, status });
			const where = status === "delivered" ? `成果在 ${r.worktree}（先看 RESULT.md）。` : "";
			const sent = hcSend(pi, dispatcherAddress(), `[任務] ${r.id}「${r.title}」：${STATUS_LABEL[status]}。${p.note}${where}`);
			return text(`已更新任務 ${r.id} → ${STATUS_LABEL[status]}。${sent}`);
		},
	});

	pi.registerTool({
		name: "task_accept",
		label: "Accept task",
		description: "The person accepted a task's delivery: mark it done. Only on the person's word. If they want changes instead, send them to the assistant (hc send a-<id>).",
		parameters: Type.Object({ id: Type.String({ description: "Task id" }) }),
		async execute(_id, p) {
			if (role !== "dispatcher" && role !== "solo") return text("只有總管能收下任務。");
			const r = readReq(TASKS_PROJECT, p.id);
			if (!r || r.type !== "task") return text(`找不到任務 ${p.id}。`);
			if (r.status !== "delivered") return text(`任務還沒交付（${STATUS_LABEL[r.status]}），不能收下。`);
			const now = new Date().toISOString();
			r.status = "done";
			r.updated = now;
			r.history.push({ ts: now, status: "done", note: "使用者確認收下", by: role });
			writeReq(r);
			appendLedger({ type: "task", id: r.id, status: "done" });
			const sent = hcSend(pi, r.owner, "使用者已經收下這個任務，可以結束了。");
			return text(`已收下任務 ${r.id}。${sent}助理的 terminal 可以用 hc kill a-${r.id}; hc rm a-${r.id} 清掉。`);
		},
	});
}

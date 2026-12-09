/**
 * A task (work that belongs to no project, tasks.ts) as the board and its folder hold it: shared by task_start
 * and the engine interface's `dispatch --task` (lib/dispatch.ts), so both make the same task.
 * No pi imports: bin/pi-atrium runs it.
 */
import type { Requirement } from "./board-store.ts";
import { agentName, clock, type Role, TASKS_PROJECT } from "./common.ts";

export const KINDS = ["research", "files", "ops", "script", "admin", "other"] as const;
export type TaskKind = (typeof KINDS)[number];
export const KIND_LABEL: Record<TaskKind, string> = {
	research: "查資料、寫報告",
	files: "檔案或資料整理",
	ops: "維運（機器、服務）",
	script: "一次性腳本",
	admin: "全域設定與 skills（管理員，每個動作都要使用者核准）",
	other: "其他",
};

export function newId(title: string, now = clock()): string {
	const day = now.toISOString().slice(0, 10).replace(/-/g, "");
	const words = title
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 40);
	const time = now.toISOString().slice(11, 19).replace(/:/g, "");
	return words.length >= 3 ? `${day}-${words}` : `${day}-task-${time}`;
}

/** The task on the board: started at once (implementing), its assistant (or the admin) as owner. */
export function taskRequirement(p: { id: string; dir: string; title: string; brief: string; kind: TaskKind; done: string[]; by: Role }): Requirement {
	const { id, dir, kind } = p;
	const isAdmin = kind === "admin";
	const now = clock().toISOString();
	const done = p.done.map((d) => d.trim()).filter(Boolean);
	return {
		type: "task",
		id,
		project: TASKS_PROJECT,
		projectPath: dir,
		worktree: dir,
		title: p.title.trim(),
		status: "implementing",
		branch: "",
		owner: agentName(isAdmin ? `admin-${id}` : `a-${id}`),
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
		history: [{ ts: now, status: "implementing", note: `開始任務（${KIND_LABEL[kind]}）`, by: p.by }],
	};
}

export function renderTaskMd(r: Requirement, kind: TaskKind): string {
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

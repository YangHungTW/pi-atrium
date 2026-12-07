/**
 * Requirement board storage: ~/.pi/board/<project>/<requirement id>.json
 * Shared by board.ts (tools), gate.ts (evidence) and metrics.ts.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BOARD_DIR, type Role } from "./common.ts";

export const STATUSES = [
	"queued",
	"planning",
	"plan_review",
	"implementing",
	"verifying",
	"in_pr",
	"delivered",
	"blocked",
	"done",
	"killed",
	"cancelled",
] as const;
export type Status = (typeof STATUSES)[number];
export const CLOSED: readonly Status[] = ["done", "killed", "cancelled"];

export const STATUS_LABEL: Record<Status, string> = {
	queued: "排隊中（等空出位置）",
	planning: "規劃中",
	plan_review: "計畫待你確認",
	implementing: "實作中",
	verifying: "驗證中（檢查 / review）",
	in_pr: "PR 階段",
	delivered: "已交付，等你確認收下",
	blocked: "卡住，需要你決定",
	done: "完成",
	killed: "已殺掉",
	cancelled: "已取消",
};

export interface PrInfo {
	url: string;
	base: string;
	opened: string;
	lines: number;
	files: number;
	commit?: string;
}

/** The contract: what done means and how to check it. Written before any code. */
export interface Spec {
	kind: "feature" | "experiment";
	goal: string;
	guardrails: string[];
	done: string[];
	checks: string[];
	/** If this had to ship tomorrow: what really stands in the way (security review, client IT...). */
	constraints: string[];
	/** experiments only */
	metric?: string;
	killBy?: string; // YYYY-MM-DD
	scope?: string; // blast radius: who sees it
}

export interface Evidence {
	at: string;
	commit: string;
	dir: string;
	gate: boolean;
	reqChecks?: { passed: number; total: number };
}

export interface Requirement {
	/** "task": no project, no PRs; done when the person accepts the delivery. */
	type?: "task";
	id: string;
	project: string;
	projectPath: string;
	title: string;
	status: Status;
	branch: string;
	worktree?: string;
	owner?: string;
	created: string;
	updated: string;
	spec?: Spec;
	evidence?: Evidence;
	prs: Record<string, PrInfo>;
	verified: Record<string, string>;
	killed?: { at: string; reason: string };
	/** The flow stage it is at (absent: before flows, or not started). */
	stage?: { id: string; name: string; type: string; who: "person" | "owner" };
	/** Flow stages done, by stage id. */
	stages?: Record<string, { at: string; by: string; note?: string }>;
	/** times work went back after a PR was opened, or after done (slop signal) */
	rework?: number;
	history: { ts: string; status: Status; note: string; by: Role }[];
}

export const ID_RE = /^[a-z0-9][a-z0-9-]{2,63}$/;

function reqFile(project: string, id: string): string {
	return join(BOARD_DIR, project, `${id}.json`);
}

export function readReq(project: string, id: string): Requirement | undefined {
	try {
		const r = JSON.parse(readFileSync(reqFile(project, id), "utf8")) as Requirement;
		r.prs ??= {};
		r.verified ??= {};
		r.history ??= [];
		return r;
	} catch {
		return undefined;
	}
}

export function writeReq(r: Requirement): void {
	mkdirSync(join(BOARD_DIR, r.project), { recursive: true, mode: 0o700 });
	writeFileSync(reqFile(r.project, r.id), JSON.stringify(r, null, 2), { mode: 0o600 });
}

export function listReqs(project?: string): Requirement[] {
	if (!existsSync(BOARD_DIR)) return [];
	const projects = project ? [project] : readdirSync(BOARD_DIR).filter((p) => statSync(join(BOARD_DIR, p)).isDirectory());
	const out: Requirement[] = [];
	for (const p of projects) {
		const dir = join(BOARD_DIR, p);
		if (!existsSync(dir)) continue;
		for (const f of readdirSync(dir).filter((f) => f.endsWith(".json"))) {
			const r = readReq(p, f.slice(0, -5));
			if (r) out.push(r);
		}
	}
	return out.sort((a, b) => b.updated.localeCompare(a.updated));
}

export const isOpen = (r: Requirement) => !CLOSED.includes(r.status);

/** A PR waiting on the person: opened, and neither verified nor (for the last env) merged/done. */
export function awaitingPerson(r: Requirement): string[] {
	if (!isOpen(r)) return [];
	return Object.keys(r.prs).filter((env) => !r.verified[env]);
}

export function daysUntil(date: string, now = new Date()): number {
	const end = Date.parse(`${date}T23:59:59`);
	return Math.ceil((end - now.getTime()) / 86_400_000);
}

export function overdueExperiment(r: Requirement, now = new Date()): number | undefined {
	if (!isOpen(r) || r.spec?.kind !== "experiment" || !r.spec.killBy) return undefined;
	const d = daysUntil(r.spec.killBy, now);
	return d < 0 ? -d : undefined;
}

export function stageText(r: Requirement): string {
	let t = STATUS_LABEL[r.status];
	if (r.status === "in_pr") {
		const parts: string[] = [];
		for (const env of Object.keys(r.prs)) parts.push(r.verified[env] ? `${env} 已驗證` : `${env} PR 已開，等你驗證`);
		t = parts.join("，") || t;
	}
	if (r.spec?.kind === "experiment" && r.spec.killBy && isOpen(r)) {
		const d = daysUntil(r.spec.killBy);
		t += d < 0 ? `　⚠ 已過殺掉日期 ${-d} 天（${r.spec.killBy}）` : `　實驗，${r.spec.killBy} 前決定留或殺`;
	}
	if (r.stage && isOpen(r) && r.type !== "task") t += `　關卡：${r.stage.name}${r.stage.who === "person" ? "（等你）" : ""}`;
	if (r.status === "killed" && r.killed) t += `：${r.killed.reason}`;
	return t;
}

export function renderBoard(reqs: Requirement[]): string {
	if (!reqs.length) return "看板上沒有需求。";
	return reqs
		.map((r) => {
			const prs =
				r.type === "task"
					? `資料夾：${r.worktree ?? r.projectPath}`
					: Object.entries(r.prs)
							.map(([env, p]) => `${env}: ${p.url}`)
							.join("　");
			const ev = r.evidence
				? `\n  證據：${r.evidence.gate ? "閘門過" : "閘門沒過"}${
						r.evidence.reqChecks ? `，需求檢查 ${r.evidence.reqChecks.passed}/${r.evidence.reqChecks.total}` : ""
					} @ ${r.evidence.commit.slice(0, 8)}`
				: "";
			return `• [${r.type === "task" ? "任務" : r.project}] ${r.id}　${r.title}\n  ${stageText(r)}　（${r.updated.slice(0, 16).replace("T", " ")}）${prs ? `\n  ${prs}` : ""}${ev}`;
		})
		.join("\n");
}

/** What the last check run proved, kept on the requirement (and shown in PRs and on the board). */
export function recordEvidence(r: Requirement, dir: string, gate: { gatePass: boolean; commit: string; reqChecks?: { passed: number; total: number } }): void {
	if (!gate.commit) return;
	r.evidence = {
		at: new Date().toISOString(),
		commit: gate.commit,
		dir,
		gate: gate.gatePass,
		...(gate.reqChecks ? { reqChecks: gate.reqChecks } : {}),
	};
	writeReq(r);
}

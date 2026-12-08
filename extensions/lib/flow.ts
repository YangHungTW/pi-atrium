/**
 * Flow: the stages a requirement goes through, per project.
 *
 * Without a `flow` in the project settings, the flow comes from `environments`
 * (the default: a PR per environment, you verify each one before the next, done once the last PR is merged):
 *
 *   staging PR → you verify staging → prod PR → prod merged
 *
 * A project can write its own, in `.pi/project.json` (or .pi-task/project.json):
 *
 *   "flow": [
 *     { "type": "approve", "label": "計畫" },          you approve (through the dispatcher)
 *     { "type": "implement" },                          the owner says the work is done; work starts once the stages before it are done
 *     { "type": "gate" },                               project gate + the requirement's checks pass
 *     { "type": "hook", "run": "bin/notify qa" },       a command, run by pi-atrium in the worktree
 *     { "type": "pr", "name": "staging", "base": "staging" },
 *     { "type": "verify", "env": "staging" },           you verify that environment
 *     { "type": "pr", "name": "prod", "base": "main", "maxLines": 800 },
 *     { "type": "wait", "for": "merged", "pr": "prod" } done once that PR is merged
 *   ]
 *
 * Stages finish strictly in order. A flow written in a repo can drop your approvals or add hook
 * commands, so a written flow runs only after you approve that exact flow (any change asks again).
 * The permission gate, PR push approval and your verify/kill decisions stay on whatever the flow says.
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { appendLedger, clock, STATE_DIR } from "./common.ts";
import type { Requirement } from "./board-store.ts";
import type { Environment } from "./project.ts";

export const STAGE_TYPES = ["approve", "implement", "gate", "hook", "pr", "verify", "wait"] as const;
export type StageType = (typeof STAGE_TYPES)[number];

export interface Stage {
	id: string;
	type: StageType;
	label?: string;
	/** pr: environment name (default: base) */
	name?: string;
	/** pr: target branch */
	base?: string;
	/** pr: size limit for this PR (default: project prLimit) */
	maxLines?: number;
	maxFiles?: number;
	/** verify: which PR's environment */
	env?: string;
	/** wait: what to wait for (only "merged" for now) */
	for?: "merged";
	/** wait: which PR */
	pr?: string;
	/** hook: shell command, run in the worktree */
	run?: string;
	timeoutSec?: number;
}

/** Who acts on a stage. */
export const WHO: Record<StageType, "person" | "owner"> = {
	approve: "person",
	verify: "person",
	implement: "owner",
	gate: "owner",
	hook: "owner",
	pr: "owner",
	wait: "owner",
};

const TYPE_LABEL: Record<StageType, string> = {
	approve: "等你核准",
	implement: "實作",
	gate: "檢查",
	hook: "執行指令",
	pr: "開 PR",
	verify: "等你驗證",
	wait: "等待",
};

const FIELDS: Record<StageType, string[]> = {
	approve: ["label"],
	implement: ["label"],
	gate: ["label"],
	hook: ["label", "run", "timeoutSec"],
	pr: ["label", "name", "base", "maxLines", "maxFiles"],
	verify: ["label", "env"],
	wait: ["label", "for", "pr"],
};

/** The flow from `environments`: what pi-atrium did before flows existed. */
export function defaultFlow(envs: Environment[]): Stage[] {
	const out: Stage[] = [];
	envs.forEach((e, i) => {
		out.push({ id: `${e.name}-pr`, type: "pr", name: e.name, base: e.base });
		if (i < envs.length - 1) out.push({ id: `${e.name}-verify`, type: "verify", env: e.name });
	});
	const last = envs.at(-1);
	if (last) out.push({ id: `${last.name}-merged`, type: "wait", for: "merged", pr: last.name });
	return out;
}

/** Validate a written flow. Returns stages with ids, or an error for the person. */
export function parseFlow(raw: unknown): { stages: Stage[] } | { error: string } {
	if (typeof raw === "string") return { error: `flow 目前要直接寫成關卡陣列（"${raw}" 這種企業預設之後才支援）。` };
	if (!Array.isArray(raw) || raw.length === 0) return { error: "flow 必須是非空的關卡陣列。" };
	const stages: Stage[] = [];
	const ids = new Set<string>();
	const prs = new Set<string>();
	for (const [i, s] of raw.entries()) {
		const at = `flow 第 ${i + 1} 個關卡`;
		if (!s || typeof s !== "object" || Array.isArray(s)) return { error: `${at}不是物件。` };
		const o = s as Record<string, unknown>;
		const type = o.type as StageType;
		if (!STAGE_TYPES.includes(type)) return { error: `${at}的 type「${String(o.type)}」不支援。可用：${STAGE_TYPES.join("、")}` };
		const extra = Object.keys(o).filter((k) => k !== "type" && k !== "id" && !FIELDS[type].includes(k));
		if (extra.length) return { error: `${at}（${type}）不認得這些欄位：${extra.join("、")}。可用：id、${FIELDS[type].join("、")}` };
		const str = (k: string) => (typeof o[k] === "string" && (o[k] as string).trim() ? (o[k] as string).trim() : undefined);
		const num = (k: string) => (o[k] === undefined ? undefined : Number.isInteger(o[k]) && (o[k] as number) > 0 ? (o[k] as number) : Number.NaN);
		const stage: Stage = { id: "", type, ...(str("label") ? { label: str("label") } : {}) };
		switch (type) {
			case "pr": {
				const base = str("base");
				if (!base) return { error: `${at}（pr）要有 base（目標分支）。` };
				const name = str("name") ?? base;
				if (prs.has(name)) return { error: `${at}：環境名稱 ${name} 重複了。` };
				prs.add(name);
				Object.assign(stage, { name, base });
				for (const k of ["maxLines", "maxFiles"] as const) {
					const n = num(k);
					if (Number.isNaN(n)) return { error: `${at}：${k} 要是正整數。` };
					if (n !== undefined) stage[k] = n;
				}
				break;
			}
			case "verify": {
				const env = str("env");
				if (!env || !prs.has(env)) return { error: `${at}（verify）的 env 要是前面某個 pr 關卡的名稱。` };
				stage.env = env;
				break;
			}
			case "wait": {
				if (o.for !== "merged") return { error: `${at}（wait）目前只支援 "for": "merged"。` };
				const pr = str("pr");
				if (!pr || !prs.has(pr)) return { error: `${at}（wait）的 pr 要是前面某個 pr 關卡的名稱。` };
				Object.assign(stage, { for: "merged", pr });
				break;
			}
			case "hook": {
				const run = str("run");
				if (!run) return { error: `${at}（hook）要有 run（指令）。` };
				stage.run = run;
				const t = num("timeoutSec");
				if (Number.isNaN(t)) return { error: `${at}：timeoutSec 要是正整數。` };
				if (t !== undefined) stage.timeoutSec = t;
				break;
			}
		}
		const id = str("id") ?? autoId(stage, i);
		if (!/^[a-z0-9][a-z0-9-]{0,40}$/.test(id)) return { error: `${at}的 id「${id}」只能用小寫英數與 -。` };
		if (ids.has(id)) return { error: `${at}的 id「${id}」重複了，請給每個關卡不同的 id。` };
		ids.add(id);
		stage.id = id;
		stages.push(stage);
	}
	return { stages };
}

function autoId(s: Stage, i: number): string {
	switch (s.type) {
		case "pr":
			return `${slugish(s.name!)}-pr`;
		case "verify":
			return `${slugish(s.env!)}-verify`;
		case "wait":
			return `${slugish(s.pr!)}-merged`;
		case "approve":
		case "hook":
			return `${s.type}-${i + 1}`;
		default:
			return s.type;
	}
}

function slugish(s: string): string {
	return s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "x";
}

/** The environments a flow opens PRs for, in order. */
export function flowEnvironments(stages: Stage[]): Environment[] {
	return stages.filter((s) => s.type === "pr").map((s) => ({ name: s.name!, base: s.base! }));
}

export function stageName(s: Stage): string {
	if (s.label) return s.label;
	switch (s.type) {
		case "pr":
			return `開 ${s.name} PR`;
		case "verify":
			return `你驗證 ${s.env}`;
		case "wait":
			return `${s.pr} PR merge`;
		case "hook":
			return `執行 ${s.run}`;
		default:
			return TYPE_LABEL[s.type];
	}
}

export function renderFlow(stages: Stage[], r?: Requirement): string {
	return stages
		.map((s, i) => {
			const mark = r ? (isStageDone(r, s) ? "✓" : r.stage?.id === s.id ? "▶" : "·") : `${i + 1}.`;
			return `${mark} ${stageName(s)}（${s.id}，${WHO[s.type] === "person" ? "你決定" : "負責人"}）`;
		})
		.join("\n");
}

export function isStageDone(r: Requirement, s: Stage): boolean {
	if (r.stages?.[s.id]) return true;
	// before flows: PRs and verifications were recorded directly
	if (s.type === "pr") return Boolean(r.prs[s.name!]);
	if (s.type === "verify") return Boolean(r.verified[s.env!]);
	return false;
}

/** First stage not done yet (undefined: all done). */
export function currentStage(r: Requirement, stages: Stage[]): Stage | undefined {
	return stages.find((s) => !isStageDone(r, s));
}

/** Mark a stage done and move the requirement's pointer to the next one. */
export function completeStage(r: Requirement, stages: Stage[], s: Stage, by: string, note?: string): Stage | undefined {
	r.stages ??= {};
	r.stages[s.id] = { at: clock().toISOString(), by, ...(note ? { note } : {}) };
	return pointTo(r, stages);
}

/** Point the requirement at its first stage not done; returns that stage. */
export function pointTo(r: Requirement, stages: Stage[]): Stage | undefined {
	const next = currentStage(r, stages);
	r.flow = stages.map((s) => ({ id: s.id, kind: s.type, name: stageName(s) }));
	r.stage = next ? { id: next.id, name: stageName(next), type: next.type, who: WHO[next.type] } : undefined;
	return next;
}

/** Why `target` cannot run yet: the first earlier stage not done, in words for the agent. */
export function blockedBy(r: Requirement, stages: Stage[], target: Stage): string | undefined {
	for (const s of stages) {
		if (s.id === target.id) return undefined;
		if (isStageDone(r, s)) continue;
		switch (s.type) {
			case "verify":
				return `${s.env} 還沒有經過使用者確認驗證通過。請回報總管，等使用者核准。`;
			case "approve":
				return `「${stageName(s)}」還沒有經過使用者核准。請用 req_update 回報（例如 plan_review），等使用者透過總管核准。`;
			case "pr":
				return `${s.name} 的 PR 還沒開。`;
			default:
				return `要先完成關卡「${stageName(s)}」（${s.id}）：用 stage_done 完成它。`;
		}
	}
	return undefined;
}

// --- approval of written flows ----------------------------------------------------

const APPROVALS = join(STATE_DIR, "flow-approvals.json");

export function flowFingerprint(stages: Stage[]): string {
	return createHash("sha256").update(JSON.stringify(stages)).digest("hex");
}

function loadApprovals(): Record<string, string> {
	try {
		return JSON.parse(readFileSync(APPROVALS, "utf8")) as Record<string, string>;
	} catch {
		return {};
	}
}

/**
 * A written flow runs only after the person approved this exact flow for this project.
 * `key` is the project (its main checkout path). The derived default flow needs no approval.
 */
export async function approveFlow(key: string, stages: Stage[], source: string, ctx: ExtensionContext | undefined): Promise<true | string> {
	const approvals = loadApprovals();
	const fp = flowFingerprint(stages);
	if (approvals[key] === fp) return true;
	if (!ctx?.hasUI) return `這個專案的流程（${source}）還沒經過使用者核准，或內容有變。請在互動模式執行，讓使用者核准。`;
	const hooks = stages.filter((s) => s.type === "hook").map((s) => `$ ${s.run}`);
	const ok = await ctx.ui.confirm(
		approvals[key] ? "這個專案的流程有變更，要允許嗎？" : "第一次使用這個專案的流程，要允許嗎？",
		`${source}\n\n${renderFlow(stages)}${hooks.length ? `\n\n會執行的指令：\n${hooks.join("\n")}` : ""}`,
		{ blockedKind: "permission" },
	);
	appendLedger({ type: "flow-approval", project: key, decision: ok ? "approved" : "denied", stages: stages.map((s) => s.id) });
	if (!ok) return `使用者沒有核准這個專案的流程（${source}）。`;
	approvals[key] = fp;
	mkdirSync(STATE_DIR, { recursive: true, mode: 0o700 });
	writeFileSync(APPROVALS, JSON.stringify(approvals, null, 2), { mode: 0o600 });
	return true;
}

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
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
	blockedBy as blockedByCore,
	completeStage as completeStageAt,
	flowFingerprint,
	isStageDone,
	parseFlow as parseFlowCore,
	pointTo as pointToCore,
	type Stage,
	stageName as stageNameCore,
	WHO,
} from "../../packages/provenflow/src/flow/stages.ts";
import type { Requirement as CoreRequirement } from "../../packages/provenflow/src/flow/requirement.ts";
import { confirmVia, NO_UI } from "./ask-bridge.ts";
import type { Requirement } from "./board-store.ts";
import { appendLedger, clock, STATE_DIR } from "./common.ts";
import { say } from "./flow-text.ts";

// The flow rules live in the shared core (packages/provenflow/src/flow/stages.ts), which answers in codes;
// the host adds the words (lib/flow-text.ts) and the clock, and keeps the approval of written flows
// (a file of fingerprints, and asking the person through provenflow: lib/ask-bridge.ts, kind approve_flow).
export {
	currentStage,
	defaultFlow,
	flowEnvironments,
	flowFingerprint,
	isStageDone,
	STAGE_TYPES,
	type Stage,
	type StageType,
	WHO,
} from "../../packages/provenflow/src/flow/stages.ts";

/** Validate a written flow. Returns stages with ids, or an error for the person. */
export function parseFlow(raw: unknown): { stages: Stage[] } | { error: string } {
	const parsed = parseFlowCore(raw);
	return "error" in parsed ? { error: say(parsed.error) } : parsed;
}

export function stageName(s: Stage): string {
	return say(stageNameCore(s));
}

export function renderFlow(stages: Stage[], r?: CoreRequirement): string {
	return stages
		.map((s, i) => {
			const mark = r ? (isStageDone(r, s) ? "✓" : r.stage?.id === s.id ? "▶" : "·") : `${i + 1}.`;
			return `${mark} ${stageName(s)}（${s.id}，${WHO[s.type] === "person" ? "你決定" : "負責人"}）`;
		})
		.join("\n");
}

/** Point the requirement at its first stage not done; returns that stage. */
export function pointTo(r: CoreRequirement, stages: Stage[]): Stage | undefined {
	return pointToCore(r, stages, say);
}

/** Why `target` cannot run yet: the first earlier stage not done, in words for the agent. */
export function blockedBy(r: CoreRequirement, stages: Stage[], target: Stage): string | undefined {
	const m = blockedByCore(r, stages, target);
	return m && say(m);
}

/** Mark a stage done now and move the requirement's pointer to the next one. */
export function completeStage(r: Requirement, stages: Stage[], s: Stage, by: string, note?: string): Stage | undefined {
	return completeStageAt(r, stages, s, by, clock().toISOString(), say, note);
}

// --- approval of written flows ----------------------------------------------------

const APPROVALS = join(STATE_DIR, "flow-approvals.json");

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
	const hooks = stages.filter((s) => s.type === "hook").map((s) => `$ ${s.run}`);
	// through provenflow (lib/ask-bridge.ts); no policy: only the person approves a flow
	const { ok, shown } = await confirmVia(
		ctx ?? NO_UI,
		approvals[key] ? "這個專案的流程有變更，要允許嗎？" : "第一次使用這個專案的流程，要允許嗎？",
		`${source}\n\n${renderFlow(stages)}${hooks.length ? `\n\n會執行的指令：\n${hooks.join("\n")}` : ""}`,
		{ kind: "approve_flow", subject: { project: basename(key) }, dialog: { blockedKind: "permission" } },
	);
	if (!shown) return `這個專案的流程（${source}）還沒經過使用者核准，或內容有變。請在互動模式執行，讓使用者核准。`;
	appendLedger({ type: "flow-approval", project: key, decision: ok ? "approved" : "denied", stages: stages.map((s) => s.id) });
	if (!ok) return `使用者沒有核准這個專案的流程（${source}）。`;
	approvals[key] = fp;
	mkdirSync(STATE_DIR, { recursive: true, mode: 0o700 });
	writeFileSync(APPROVALS, JSON.stringify(approvals, null, 2), { mode: 0o600 });
	return true;
}

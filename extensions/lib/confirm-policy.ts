/**
 * Confirm policies: where pi-atrium does not ask the person (again), and under which name.
 *
 * Three settings in atrium.json `confirm` (lib/config.ts); each at its old value behaves as before:
 *
 *   gateCmdsWithPlan  "gate-cmds-with-plan"  approving a requirement's plan also approves the project gate
 *                                            and the requirement's checks the person was shown: the plan report
 *                                            (plan_review) lists them and keeps their hashes (r.planReview);
 *                                            stage_approve approves only those hashes (r.plan). Commands changed
 *                                            since the report are listed again in a dialog; runs with approved
 *                                            commands are not asked again, a change asks again
 *                                            (lib/gate-core.ts). Old value: false.
 *   autoStagingPr     "auto-staging-pr"      once the plan is approved, a PR before the flow's last one (prod)
 *                                            opens without the dialog; the last one is always asked. Old: false.
 *   doubleConfirm     "single-confirm"       approve and verify are called on the person's word (the dispatcher);
 *                                            the dialog after it stays only on the step into prod. Old: "all".
 *
 * Every time one of them lets something through, the ledger gets the policy's name, decision
 * "auto-approved" and by "policy": never "approved", the person's own answer in a dialog.
 *
 * In provenflow (S3) these names are what the asks declare in autoPolicies (SITE_POLICIES), and a pass
 * is the core's ask.autoAnswer under one of them (lib/ask-bridge.ts confirmVia): the flow store records
 * confirm.answered by the host with the policy, next to the ledger entry above.
 */
import type { Stage } from "../../packages/provenflow/src/flow/stages.ts";
import type { ConfirmKind } from "../../packages/provenflow/src/types.ts";
import { appendLedger, type LedgerRecord } from "./common.ts";
import { config } from "./config.ts";

export const POLICY = {
	gateCmdsWithPlan: "gate-cmds-with-plan",
	autoStagingPr: "auto-staging-pr",
	singleConfirm: "single-confirm",
} as const;
export type PolicyName = (typeof POLICY)[keyof typeof POLICY];

/** The policies each kind of confirm may be answered under (ask.open autoPolicies); a kind not listed: the person only. */
export const SITE_POLICIES: Partial<Record<ConfirmKind, readonly PolicyName[]>> = {
	approve_gate_cmds: [POLICY.gateCmdsWithPlan],
	open_pr: [POLICY.autoStagingPr],
	approve_stage: [POLICY.singleConfirm],
	verify_env: [POLICY.singleConfirm],
};

/** The commands listed to the person in the plan report (plan_review): their hashes, as planHashes gives them. */
export interface PlanReview {
	at: string;
	gate?: string;
	checks?: string;
	full?: string;
}

/** The person approved a requirement's plan: when, how, and the hashes of the commands approved with it. */
export interface PlanApproval {
	at: string;
	/** "confirm": the person pressed the dialog too; a policy name: on the person's word, through the dispatcher. */
	via: "confirm" | PolicyName;
	/** Hash of the project gate (lib/gate-core.ts fingerprint), when gateCmdsWithPlan was on. */
	gate?: string;
	/** Hash of the requirement's checks, when gateCmdsWithPlan was on and it had any. */
	checks?: string;
	/** Hash of the project's full gate (gate.full), when gateCmdsWithPlan was on and it had one. */
	full?: string;
}

/** Record that a policy, not the person, let this through. */
export function autoApproved(record: LedgerRecord, policy: PolicyName): void {
	appendLedger({ ...record, decision: "auto-approved", by: "policy", policy });
}

/** Whether approving a plan is recorded (r.plan): only when a setting uses it. */
export function planWanted(): boolean {
	const c = config().confirm;
	return c.gateCmdsWithPlan || c.autoStagingPr;
}

/** The PR stage that ships to prod: the flow's last PR. */
export function isProdPr(stages: Stage[], s: Stage): boolean {
	return s.type === "pr" && stages.filter((x) => x.type === "pr").at(-1)?.id === s.id;
}

/** The step into prod: the first PR stage from `s` on (s included) is the last one, or there is none. */
export function intoProd(stages: Stage[], s: Stage): boolean {
	const next = stages.slice(stages.findIndex((x) => x.id === s.id)).find((x) => x.type === "pr");
	return !next || isProdPr(stages, next);
}

/** Whether the dialog still follows the person's word at this approve or verify step. */
export function secondConfirm(stages: Stage[], s: Stage): boolean {
	return config().confirm.doubleConfirm === "all" || intoProd(stages, s);
}

/** The plan's stage: an approve stage with no implement, gate or PR stage before it. */
export function isPlanStage(stages: Stage[], s: Stage): boolean {
	if (s.type !== "approve") return false;
	const before = stages.slice(0, stages.findIndex((x) => x.id === s.id));
	return !before.some((x) => x.type === "implement" || x.type === "gate" || x.type === "pr");
}

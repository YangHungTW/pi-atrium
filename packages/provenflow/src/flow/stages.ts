/**
 * Flow: the stages a requirement goes through, per project (moved from pi-atrium's lib/flow.ts;
 * reading project settings and asking the person to approve a written flow stay in the host).
 *
 * Without a `flow` in the project settings, the flow comes from `environments`
 * (the default: a PR per environment, you verify each one before the next, done once the last PR is merged):
 *
 *   staging PR → you verify staging → prod PR → prod merged
 *
 * A project can write its own (pi-atrium: `.pi/project.json` or .pi-task/project.json):
 *
 *   "flow": [
 *     { "type": "approve", "label": "Plan" },          you approve (through the dispatcher)
 *     { "type": "implement" },                          the owner says the work is done; work starts once the stages before it are done
 *     { "type": "gate" },                               project gate + the requirement's checks pass
 *     { "type": "hook", "run": "bin/notify qa" },       a command, run by the host in the worktree
 *     { "type": "pr", "name": "staging", "base": "staging" },
 *     { "type": "verify", "env": "staging" },           you verify that environment
 *     { "type": "pr", "name": "prod", "base": "main", "maxLines": 800 },
 *     { "type": "wait", "for": "merged", "pr": "prod" } done once that PR is merged
 *   ]
 *
 * Stages finish strictly in order. A flow written in a repo can drop your approvals or add hook
 * commands, so a written flow runs only after you approve that exact flow (flowFingerprint: any
 * change asks again).
 */
import type { BlockedMessage, FlowErrorMessage, Say, StageNameMessage } from "./messages.ts";
import type { Environment, Requirement } from "./requirement.ts";
import { sha256Hex } from "./text.ts";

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

/** Validate a written flow. Returns stages with ids, or why it is refused (the host words it for the person). */
export function parseFlow(raw: unknown): { stages: Stage[] } | { error: FlowErrorMessage } {
	if (typeof raw === "string") return { error: { code: "flow.preset", preset: raw } };
	if (!Array.isArray(raw) || raw.length === 0) return { error: { code: "flow.empty" } };
	const stages: Stage[] = [];
	const ids = new Set<string>();
	const prs = new Set<string>();
	for (const [i, s] of raw.entries()) {
		const at = i + 1;
		if (!s || typeof s !== "object" || Array.isArray(s)) return { error: { code: "flow.not_object", at } };
		const o = s as Record<string, unknown>;
		const type = o.type as StageType;
		if (!STAGE_TYPES.includes(type)) return { error: { code: "flow.bad_type", at, type: String(o.type), allowed: STAGE_TYPES } };
		const extra = Object.keys(o).filter((k) => k !== "type" && k !== "id" && !FIELDS[type].includes(k));
		if (extra.length) return { error: { code: "flow.unknown_fields", at, type, fields: extra, allowed: FIELDS[type] } };
		const str = (k: string) => (typeof o[k] === "string" && (o[k] as string).trim() ? (o[k] as string).trim() : undefined);
		const num = (k: string) => (o[k] === undefined ? undefined : Number.isInteger(o[k]) && (o[k] as number) > 0 ? (o[k] as number) : Number.NaN);
		const stage: Stage = { id: "", type, ...(str("label") ? { label: str("label") } : {}) };
		switch (type) {
			case "pr": {
				const base = str("base");
				if (!base) return { error: { code: "flow.pr_base", at } };
				const name = str("name") ?? base;
				if (prs.has(name)) return { error: { code: "flow.env_repeated", at, name } };
				prs.add(name);
				Object.assign(stage, { name, base });
				for (const k of ["maxLines", "maxFiles"] as const) {
					const n = num(k);
					if (Number.isNaN(n)) return { error: { code: "flow.not_positive", at, field: k } };
					if (n !== undefined) stage[k] = n;
				}
				break;
			}
			case "verify": {
				const env = str("env");
				if (!env || !prs.has(env)) return { error: { code: "flow.verify_env", at } };
				stage.env = env;
				break;
			}
			case "wait": {
				if (o.for !== "merged") return { error: { code: "flow.wait_for", at } };
				const pr = str("pr");
				if (!pr || !prs.has(pr)) return { error: { code: "flow.wait_pr", at } };
				Object.assign(stage, { for: "merged", pr });
				break;
			}
			case "hook": {
				const run = str("run");
				if (!run) return { error: { code: "flow.hook_run", at } };
				stage.run = run;
				const t = num("timeoutSec");
				if (Number.isNaN(t)) return { error: { code: "flow.not_positive", at, field: "timeoutSec" } };
				if (t !== undefined) stage.timeoutSec = t;
				break;
			}
		}
		const id = str("id") ?? autoId(stage, i);
		if (!/^[a-z0-9][a-z0-9-]{0,40}$/.test(id)) return { error: { code: "flow.bad_id", at, id } };
		if (ids.has(id)) return { error: { code: "flow.id_repeated", at, id } };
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

/** A stage's name, as a message for the host to word. */
export function stageName(s: Stage): StageNameMessage {
	if (s.label) return { code: "stage.label", label: s.label };
	switch (s.type) {
		case "pr":
			return { code: "stage.pr", name: s.name! };
		case "verify":
			return { code: "stage.verify", env: s.env! };
		case "wait":
			return { code: "stage.wait", pr: s.pr! };
		case "hook":
			return { code: "stage.hook", run: s.run! };
		default:
			return { code: "stage.type", type: s.type };
	}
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

/**
 * Mark a stage done at `at` (ISO time, from the host) and move the requirement's pointer to the next one.
 * `say` words the stage names the requirement records (see pointTo).
 */
export function completeStage(r: Requirement, stages: Stage[], s: Stage, by: string, at: string, say: Say, note?: string): Stage | undefined {
	r.stages ??= {};
	r.stages[s.id] = { at, by, ...(note ? { note } : {}) };
	return pointTo(r, stages, say);
}

/**
 * Point the requirement at its first stage not done; returns that stage. The requirement records the
 * stage names as `say` words them (they are shown as they were when it moved).
 */
export function pointTo(r: Requirement, stages: Stage[], say: Say): Stage | undefined {
	const next = currentStage(r, stages);
	r.flow = stages.map((s) => ({ id: s.id, kind: s.type, name: say(stageName(s)) }));
	r.stage = next ? { id: next.id, name: say(stageName(next)), type: next.type, who: WHO[next.type] } : undefined;
	return next;
}

/** Why `target` cannot run yet: the first earlier stage not done, as a message for the agent. */
export function blockedBy(r: Requirement, stages: Stage[], target: Stage): BlockedMessage | undefined {
	for (const s of stages) {
		if (s.id === target.id) return undefined;
		if (isStageDone(r, s)) continue;
		switch (s.type) {
			case "verify":
				return { code: "blocked.verify", env: s.env! };
			case "approve":
				return { code: "blocked.approve", stage: stageName(s) };
			case "pr":
				return { code: "blocked.pr", name: s.name! };
			default:
				return { code: "blocked.stage", stage: stageName(s), id: s.id };
		}
	}
	return undefined;
}

/** What the person approves: a written flow is trusted only while this stays the same. */
export function flowFingerprint(stages: Stage[]): string {
	return sha256Hex(JSON.stringify(stages));
}

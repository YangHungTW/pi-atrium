/**
 * Gate core, shared by the `run_gate` tool and `open_pr` (which re-runs the gate before pushing).
 *
 * Two layers of checks, run in order:
 *   1. the project gate: `gate.commands` from the project settings (tests, lint)
 *   2. the requirement's own checks: commands from its definition of done (req_define)
 *
 * Both are shell commands written down by someone else (a client repo, an agent), so each command
 * list runs only after you approve that exact list once. Any change asks again. This stops a repo or
 * a prompt-injected agent from running arbitrary commands through the gate.
 *
 * With confirm.gateCmdsWithPlan (lib/confirm-policy.ts), approving a requirement's plan approves both
 * lists at once: the plan keeps their hashes (planHashes), and a run of that requirement whose commands
 * still hash the same passes under the policy "gate-cmds-with-plan" (ledger) instead of asking.
 *
 * The confirm goes through provenflow (lib/ask-bridge.ts confirmVia, kind approve_gate_cmds): the ask
 * declares gate-cmds-with-plan, and a run with the plan's hash is answered under it by the core. When
 * that answer cannot be recorded, the person is asked as before.
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { Subject } from "../../packages/provenflow/src/types.ts";
import { confirmVia, NO_UI } from "./ask-bridge.ts";
import { appendLedger, QUICK_CMD_MS, STATE_DIR } from "./common.ts";
import { config } from "./config.ts";
import { autoApproved, type PlanApproval, POLICY, SITE_POLICIES } from "./confirm-policy.ts";
import { type GateConfig, type LoadedProject, loadProject } from "./project.ts";

const APPROVALS = join(STATE_DIR, "gate-approvals.json");

interface StepResult {
	command: string;
	code: number;
	killed: boolean;
	tail: string;
}

function loadApprovals(): Record<string, string> {
	try {
		return JSON.parse(readFileSync(APPROVALS, "utf8")) as Record<string, string>;
	} catch {
		return {};
	}
}

function fingerprint(cfg: GateConfig): string {
	return createHash("sha256").update(JSON.stringify({ c: cfg.commands, t: cfg.timeoutSec ?? null })).digest("hex");
}

/** The commands a plan approves with confirm.gateCmdsWithPlan, and their hashes (kept in r.plan). */
export function planHashes(project: LoadedProject, checks: string[]): { gate?: string; checks?: string; commands: string[] } {
	const cfg = project.config.gate;
	const gate = cfg && project.gateFile && cfg.commands.length ? cfg : undefined;
	return {
		...(gate ? { gate: fingerprint(gate) } : {}),
		...(checks.length ? { checks: fingerprint({ commands: checks, timeoutSec: gate?.timeoutSec ?? 900 }) } : {}),
		commands: [...(gate?.commands ?? []), ...checks],
	};
}

/** The requirement a "req:<project>/<id>" key names, as the flow store's subject. */
function reqSubject(key: string): Subject | undefined {
	const m = /^req:([^/]+)\/(.+)$/.exec(key);
	return m ? { project: m[1], req: m[2] } : undefined;
}

/**
 * `key` names where the commands came from: a gate file path, or "req:<project>/<id>".
 * `planned`: the hash approved with the requirement's plan, and that requirement.
 */
async function approved(
	key: string,
	cfg: GateConfig,
	ctx: ExtensionContext | undefined,
	what = "閘門",
	planned?: { hash: string | undefined; req: string },
	subject?: Subject,
): Promise<true | string> {
	const approvals = loadApprovals();
	const fp = fingerprint(cfg);
	if (approvals[key] === fp) return true;
	const asked = await confirmVia(
		ctx ?? NO_UI,
		approvals[key] ? `${what}指令有變更，要允許執行嗎？` : `第一次執行這組${what}指令，要允許嗎？`,
		`${key}\n\n${cfg.commands.map((c) => `$ ${c}`).join("\n")}`,
		{
			kind: "approve_gate_cmds",
			...(subject ? { subject } : {}),
			dialog: { blockedKind: "permission" },
			autoPolicies: SITE_POLICIES.approve_gate_cmds,
			// the commands hash as the ones approved with the plan (listed in its report): no dialog
			...(planned && planned.hash === fp && config().confirm.gateCmdsWithPlan ? { auto: POLICY.gateCmdsWithPlan } : {}),
		},
	);
	if (asked.policy !== undefined) {
		autoApproved({ type: "gate-approval", file: key, req: planned!.req, commands: cfg.commands }, POLICY.gateCmdsWithPlan);
		return true;
	}
	if (!asked.shown) return `${what}指令（${key}）還沒經過使用者核准，或內容有變。請在互動模式執行，讓使用者核准。`;
	const ok = asked.ok;
	appendLedger({ type: "gate-approval", file: key, decision: ok ? "approved" : "denied", commands: cfg.commands });
	if (!ok) return `使用者未核准${what}指令：${key}`;
	approvals[key] = fp;
	mkdirSync(STATE_DIR, { recursive: true, mode: 0o700 });
	writeFileSync(APPROVALS, JSON.stringify(approvals, null, 2), { mode: 0o600 });
	return true;
}

function tail(text: string, lines = 40): string {
	return text.trimEnd().split("\n").slice(-lines).join("\n");
}

export interface GateResult {
	pass: boolean;
	/** The project gate alone passed (requirement checks aside). */
	gatePass: boolean;
	report: string;
	steps: StepResult[];
	/** HEAD commit the checks ran against (empty when not a git checkout). */
	commit: string;
	/** Number of requirement checks that ran and passed / that exist. */
	reqChecks?: { passed: number; total: number };
}

/** Requirement-level checks: from the requirement's definition of done. */
export interface RequirementChecks {
	key: string; // "req:<project>/<id>"
	commands: string[];
	/** The requirement's plan approval (r.plan), with the hashes approved with it. */
	plan?: PlanApproval;
}

async function runList(
	pi: ExtensionAPI,
	dir: string,
	commands: string[],
	timeoutSec: number,
	signal: AbortSignal | undefined,
): Promise<StepResult[]> {
	const steps: StepResult[] = [];
	for (const command of commands) {
		const r = await pi.exec("sh", ["-c", command], { cwd: dir, timeout: timeoutSec * 1000, signal });
		steps.push({ command, code: r.code, killed: r.killed, tail: tail(`${r.stdout}\n${r.stderr}`) });
		if (r.code !== 0) break;
	}
	return steps;
}

function describeSteps(title: string, commands: string[], steps: StepResult[]): string[] {
	const pass = steps.length === commands.length && steps.every((s) => s.code === 0);
	const lines = [`${title}${pass ? "通過" : "未通過"}`];
	for (const s of steps) {
		lines.push(`$ ${s.command}\n→ exit ${s.code}${s.killed ? "（逾時或被中止）" : ""}`);
		if (s.code !== 0) lines.push(s.tail);
	}
	const skipped = commands.slice(steps.length);
	if (skipped.length) lines.push(`未執行：${skipped.join("、")}`);
	return lines;
}

export async function runGate(
	pi: ExtensionAPI,
	dir: string,
	ctx: ExtensionContext | undefined,
	signal?: AbortSignal,
	req?: RequirementChecks,
): Promise<GateResult> {
	const head = await pi.exec("git", ["-C", dir, "rev-parse", "HEAD"], { timeout: QUICK_CMD_MS });
	const commit = head.code === 0 ? head.stdout.trim() : "";
	const project = await loadProject(pi.exec.bind(pi), dir);
	if (project.error) return { pass: false, gatePass: false, report: project.error, steps: [], commit };
	const cfg = project.config.gate;
	if (!cfg || !project.gateFile || cfg.commands.length === 0) {
		const where = project.mainRoot ? `${project.mainRoot}/.pi-task/project.json` : `${dir}/.pi-task/project.json`;
		return {
			pass: false,
			gatePass: false,
			report: `找不到閘門設定。請在 ${where} 加上 "gate"，例如 {"gate":{"commands":["bin/rails test"]}}`,
			steps: [],
			commit,
		};
	}
	const subject = req ? reqSubject(req.key) : undefined;
	const ok = await approved(project.gateFile, cfg, ctx, "閘門", req?.plan && { hash: req.plan.gate, req: req.key }, subject);
	if (ok !== true) return { pass: false, gatePass: false, report: ok, steps: [], commit };

	const timeoutSec = cfg.timeoutSec ?? 900;
	const steps = await runList(pi, dir, cfg.commands, timeoutSec, signal);
	const gatePass = steps.length === cfg.commands.length && steps.every((s) => s.code === 0);
	const lines = [`檢查目錄：${dir}`, ...describeSteps("專案閘門", cfg.commands, steps)];

	let reqChecks: GateResult["reqChecks"];
	let reqPass = true;
	if (req && req.commands.length) {
		if (!gatePass) {
			lines.push("需求檢查：專案閘門沒過，先不跑");
			reqPass = false;
			reqChecks = { passed: 0, total: req.commands.length };
		} else {
			const okReq = await approved(req.key, { commands: req.commands, timeoutSec }, ctx, "需求檢查", req.plan && { hash: req.plan.checks, req: req.key }, subject);
			if (okReq !== true) {
				lines.push(okReq);
				reqPass = false;
				reqChecks = { passed: 0, total: req.commands.length };
			} else {
				const rsteps = await runList(pi, dir, req.commands, timeoutSec, signal);
				reqPass = rsteps.length === req.commands.length && rsteps.every((s) => s.code === 0);
				reqChecks = { passed: rsteps.filter((s) => s.code === 0).length, total: req.commands.length };
				lines.push(...describeSteps("需求檢查", req.commands, rsteps));
				steps.push(...rsteps);
			}
		}
	}
	const pass = gatePass && reqPass;
	lines[0] = `${pass ? "全部通過" : "沒有通過"}（${dir}${commit ? ` @ ${commit.slice(0, 8)}` : ""}）`;
	appendLedger({ type: "gate-run", dir, pass, commit, reqChecks: reqChecks ?? null, failed: steps.find((s) => s.code !== 0)?.command ?? null });
	return { pass, gatePass, report: lines.join("\n"), steps, commit, reqChecks };
}

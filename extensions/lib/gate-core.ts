/**
 * Gate core, shared by the `run_gate` tool, `open_pr` and the gate stage (each needs a pass at the commit it is at).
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
 *
 * A result is evidence of one commit and one set of commands. A requirement's evidence keeps both (the commit,
 * the two hashes of planHashes, and that the tree was clean before and after the run), and a later run for
 * that requirement uses it instead of running again only when nothing it is evidence of has changed
 * (reusable): the owner's, the verifier's, the reviewer's and open_pr's run at one commit are then one run.
 * Reuse writes no evidence and is in the ledger as "gate-reuse", never as "gate-run". gate.reuseMinutes
 * (atrium.json) limits its age, null turns it off; run_gate force=true runs whatever is recorded.
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { Subject } from "../../packages/provenflow/src/types.ts";
import type { Evidence } from "../../packages/provenflow/src/flow/requirement.ts";
import { confirmVia, NO_UI } from "./ask-bridge.ts";
import { readReq } from "./board-store.ts";
import { appendLedger, clock, QUICK_CMD_MS, realPath, STATE_DIR } from "./common.ts";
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
	/** What the result is of: the hashes of the gate commands and of the requirement's checks (planHashes). */
	gateHash?: string;
	checksHash?: string;
	/** The tree was clean (nothing staged, unstaged or untracked) at `commit` before and after the run. */
	clean?: boolean;
	/** Set when nothing ran: this is the requirement's recorded result of `at`, for this same commit and commands. */
	reused?: { at: string };
}

/** Requirement-level checks: from the requirement's definition of done. */
export interface RequirementChecks {
	key: string; // "req:<project>/<id>"
	commands: string[];
	/** The requirement's plan approval (r.plan), with the hashes approved with it. */
	plan?: PlanApproval;
	/** Run even when the requirement's recorded result could be used again. */
	force?: boolean;
}

/** What a result would be evidence of, now. */
export interface GateSubject {
	commit: string;
	dir: string;
	gateHash?: string;
	checksHash?: string;
	/** how many check commands the requirement has */
	checks: number;
	/** the tree is clean now */
	clean: boolean;
}

/**
 * Whether recorded evidence may stand in for a run of `now`: every one of these, else undefined (run).
 * Same commit, same folder, same gate commands and same check commands; the tree clean now and at the
 * recorded run; that run passed in full (the gate and every check); not older than `maxMinutes` (null: off).
 */
export function reusable(ev: Evidence | undefined, now: GateSubject, maxMinutes: number | null, at: Date = clock()): Evidence | undefined {
	if (!ev || maxMinutes === null || !now.commit || !now.gateHash) return undefined;
	if (ev.commit !== now.commit || realPath(ev.dir) !== realPath(now.dir)) return undefined;
	if (ev.gateHash !== now.gateHash || ev.checksHash !== now.checksHash) return undefined;
	if (!now.clean || ev.clean !== true) return undefined;
	const checksPassed = now.checks === 0 ? ev.reqChecks === undefined : ev.reqChecks?.passed === now.checks && ev.reqChecks.total === now.checks;
	if (ev.gate !== true || !checksPassed) return undefined;
	const age = at.getTime() - Date.parse(ev.at);
	return age >= 0 && age <= maxMinutes * 60_000 ? ev : undefined;
}

/** Nothing staged, unstaged or untracked (ignored files aside) in the checkout. */
async function treeClean(pi: ExtensionAPI, dir: string): Promise<boolean> {
	const st = await pi.exec("git", ["-C", dir, "status", "--porcelain", "--untracked-files=all"], { timeout: QUICK_CMD_MS });
	return st.code === 0 && st.stdout.trim() === "";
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
	const hashes = planHashes(project, req?.commands ?? []);
	const cleanBefore = commit !== "" && (await treeClean(pi, dir));
	const now: GateSubject = { commit, dir, gateHash: hashes.gate, checksHash: hashes.checks, checks: req?.commands.length ?? 0, clean: cleanBefore };
	// the requirement's recorded result, when it is of exactly this (reusable): nothing runs, nothing is recorded
	const recorded = subject?.project && subject.req && !req?.force ? reusable(readReq(subject.project, subject.req)?.evidence, now, config().gate.reuseMinutes) : undefined;
	if (recorded) {
		appendLedger({ type: "gate-reuse", dir, commit, from: recorded.at, req: req!.key, reqChecks: recorded.reqChecks ?? null });
		const report =
			`全部通過（${dir} @ ${commit.slice(0, 8)}）：沿用 ${recorded.at} 在同一個 commit ${commit.slice(0, 12)} 跑過的結果，這次沒有重跑。\n` +
			`條件都成立才沿用：commit、閘門指令、需求檢查指令都相同，工作目錄乾淨（沒有未 commit 或未追蹤的檔案），那次閘門和每一條檢查都通過，而且不超過 ${config().gate.reuseMinutes} 分鐘。\n` +
			`這是這個 commit 的真實結果。懷疑 git 以外的東西變了（相依套件、被忽略的檔案、外部服務）才需要重跑：run_gate 加 force=true。`;
		return { pass: true, gatePass: true, report, steps: [], commit, ...(recorded.reqChecks ? { reqChecks: recorded.reqChecks } : {}), gateHash: hashes.gate, checksHash: hashes.checks, clean: true, reused: { at: recorded.at } };
	}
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
	// what ran is evidence of `commit` only if the tree was that commit's, untouched, from start to end
	const after = await pi.exec("git", ["-C", dir, "rev-parse", "HEAD"], { timeout: QUICK_CMD_MS });
	const clean = cleanBefore && after.code === 0 && after.stdout.trim() === commit && (await treeClean(pi, dir));
	return { pass, gatePass, report: lines.join("\n"), steps, commit, reqChecks, gateHash: hashes.gate, checksHash: hashes.checks, clean };
}

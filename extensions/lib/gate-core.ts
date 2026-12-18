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
 *
 * Approval is of commands, not of a list (gate-approved-commands.json): each command the person approved under a
 * key is kept, as written (spaces at the ends dropped; runs of spaces made one only when the command has no quote or
 * backslash). A list whose every command is already approved for that key, or for the project's gate (for a
 * requirement's checks), runs without a dialog: reordering, removing a command, repeating one, or a new timeout
 * asks nothing. A list with a command that is not approved asks once, marking the ones that are. A command with
 * other arguments is another command: what a changed argument does cannot be read here, so it is asked.
 * Commands approved with a plan (gate-cmds-with-plan: on the person's word, through the dispatcher) are kept for
 * that requirement only ("<key>@req:<project>/<id>"), as the plan's approval always was: the next requirement's
 * plan lists them again. A list made only of them passes as the plan's own list does, under that policy and through
 * the flow store (which asks the person when it cannot record the pass). Only a dialog the person answered
 * approves a command for the project, and only those pass without the store.
 *
 * The full gate (gate.full, runFullGate): what is too slow to run every time, such as a large project's whole test
 * suite. It runs only before a PR is opened or pushed (open_pr, after the gate above passed) and on request
 * (run_gate full=true). A project without gate.full has none: nothing more runs, and its CI is what runs everything.
 * Its commands are approved like the others (key "<gate file>#full", or with the plan), and a pass is kept per
 * checkout (gate-full.json) and used again for the same commit, commands and clean tree within gate.reuseMinutes.
 *
 * Preflight (runPreflight): before a requirement's first worker starts, the project's preflight commands and its gate
 * run once in the worktree nobody has changed yet. What fails then is the environment's or the gate's own fault, not
 * the change's: expired credentials, an image that does not build, a gate that is red on the base branch. Every
 * command runs, and all failures are reported together, so the person is asked once and not once for each thing the
 * worker would run into. The requirement's own checks are not run: they are expected to fail before the work.
 *
 * What the change touches (gateScope): every command of either gate gets
 *   PI_ATRIUM_BASE          the ref the requirement's branch is compared with: origin/<branchFrom>, or <branchFrom>
 *   PI_ATRIUM_CHANGED_LIST  a file naming, one a line, the files that differ from that ref's merge base and still
 *                           exist: committed, uncommitted and untracked
 * so a project can run what the change touches (`jest --changedSince=$PI_ATRIUM_BASE`,
 * `xargs bin/test < $PI_ATRIUM_CHANGED_LIST`). pi-atrium does not choose the tests: the project's command does.
 * Not set outside a git checkout or when the base ref is unknown. A reused result is of the same commit; the base
 * may have moved since, which the age limit bounds.
 */
import { awayHint } from "./away.ts";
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
const FULL_PASSES = join(STATE_DIR, "gate-full.json");
const SCOPE_DIR = join(STATE_DIR, "gate-changed");
const FULL_TIMEOUT_SEC = 3600;

/** The full gate of a project, when it has one. */
function fullOf(project: LoadedProject): GateConfig | undefined {
	const cfg = project.config.gate;
	return cfg && project.gateFile && cfg.full?.length ? { commands: cfg.full, timeoutSec: cfg.fullTimeoutSec ?? FULL_TIMEOUT_SEC } : undefined;
}

interface StepResult {
	command: string;
	code: number;
	killed: boolean;
	tail: string;
}

const KNOWN = join(STATE_DIR, "gate-approved-commands.json");

/** A command as it is compared: see the top of this file. */
export function sameCommand(command: string): string {
	const c = command.trim();
	return /['"\\]/.test(c) ? c : c.replace(/[ \t]+/g, " ");
}

function knownCommands(): Record<string, string[]> {
	try {
		const all = JSON.parse(readFileSync(KNOWN, "utf8")) as Record<string, string[]>;
		return all && typeof all === "object" ? all : {};
	} catch {
		return {};
	}
}

/** Keep the commands of `key` as approved, and the list's hash as the one approved last. */
function remember(key: string, fp: string, commands: string[]): void {
	mkdirSync(STATE_DIR, { recursive: true, mode: 0o700 });
	const approvals = loadApprovals();
	if (approvals[key] !== fp) {
		approvals[key] = fp;
		writeFileSync(APPROVALS, JSON.stringify(approvals, null, 2), { mode: 0o600 });
	}
	rememberCommands(key, commands);
}

/** Keep the commands as approved under `key` (a gate file, a requirement, or one of them for one requirement). */
function rememberCommands(key: string, commands: string[]): void {
	mkdirSync(STATE_DIR, { recursive: true, mode: 0o700 });
	const known = knownCommands();
	const have = new Set(Array.isArray(known[key]) ? known[key] : []);
	const before = have.size;
	for (const c of commands) have.add(sameCommand(c));
	if (have.size !== before) {
		known[key] = [...have];
		writeFileSync(KNOWN, JSON.stringify(known, null, 2), { mode: 0o600 });
	}
}

function loadApprovals(): Record<string, string> {
	try {
		return JSON.parse(readFileSync(APPROVALS, "utf8")) as Record<string, string>;
	} catch {
		return {};
	}
}

function fingerprint(cfg: Pick<GateConfig, "commands" | "timeoutSec">): string {
	return createHash("sha256").update(JSON.stringify({ c: cfg.commands, t: cfg.timeoutSec ?? null })).digest("hex");
}

/** The commands a plan approves with confirm.gateCmdsWithPlan, and their hashes (kept in r.plan). */
export function planHashes(project: LoadedProject, checks: string[]): { gate?: string; checks?: string; full?: string; commands: string[] } {
	const cfg = project.config.gate;
	const gate = cfg && project.gateFile && cfg.commands.length ? cfg : undefined;
	const full = fullOf(project);
	return {
		...(gate ? { gate: fingerprint(gate) } : {}),
		...(checks.length ? { checks: fingerprint({ commands: checks, timeoutSec: gate?.timeoutSec ?? 900 }) } : {}),
		...(full ? { full: fingerprint(full) } : {}),
		commands: [...(gate?.commands ?? []), ...checks, ...(full?.commands ?? [])],
	};
}

/**
 * The plan of `reqKey` was approved with these command lists (`seen`: the ones the person was shown): keep each of
 * their commands as approved for that requirement, so the same commands in another order are not asked about.
 */
export function rememberPlanCommands(project: LoadedProject, reqKey: string, checks: string[], seen: { gate?: boolean; checks?: boolean; full?: boolean }): void {
	const cfg = project.config.gate;
	if (seen.gate && cfg && project.gateFile && cfg.commands.length) rememberCommands(`${project.gateFile}@${reqKey}`, cfg.commands);
	if (seen.checks && checks.length) rememberCommands(`${reqKey}@${reqKey}`, checks);
	const full = fullOf(project);
	if (seen.full && full) rememberCommands(`${project.gateFile}#full@${reqKey}`, full.commands);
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
	cfg: Pick<GateConfig, "commands" | "timeoutSec">,
	ctx: ExtensionContext | undefined,
	what = "閘門",
	planned?: { hash: string | undefined; req: string },
	subject?: Subject,
	/** Other keys whose approved commands count here: the project's gate, for a requirement's checks. */
	also: string[] = [],
): Promise<true | string> {
	const approvals = loadApprovals();
	const fp = fingerprint(cfg);
	if (approvals[key] === fp) {
		remember(key, fp, cfg.commands); // a list approved before commands were kept one by one
		return true;
	}
	const known = knownCommands();
	const of = (keys: string[]) => new Set(keys.flatMap((k) => (Array.isArray(known[k]) ? known[k] : [])));
	// approved by the person in a dialog, and those that passed with this requirement's plan
	const scoped = (k: string) => (planned ? `${k}@${planned.req}` : k);
	const durable = of([key, ...also]);
	const have = new Set([...durable, ...of([key, ...also].map(scoped))]);
	const isKnown = (c: string) => have.has(sameCommand(c));
	if (cfg.commands.length && cfg.commands.every((c) => durable.has(sameCommand(c)))) {
		// every command was approved by the person already: the same ones in another order, fewer, or another timeout
		appendLedger({ type: "gate-approval", file: key, decision: "already-approved", by: "record", commands: cfg.commands });
		remember(key, fp, cfg.commands);
		return true;
	}
	// approved with the plan: the list as the plan has it, or only commands the plan (or a dialog) approved, in
	// another order or fewer. It passes as the plan's policy does: through the flow store, or the person is asked.
	const withPlan = !!planned && config().confirm.gateCmdsWithPlan && (planned.hash === fp || (cfg.commands.length > 0 && cfg.commands.every(isKnown)));
	const some = cfg.commands.some(isKnown);
	const asked = await confirmVia(
		ctx ?? NO_UI,
		approvals[key] ? `${what}指令有變更，要允許執行嗎？` : `第一次執行這組${what}指令，要允許嗎？`,
		`${key}\n\n${cfg.commands.map((c) => `$ ${c}${some && isKnown(c) ? "　（已核准過）" : ""}`).join("\n")}`,
		{
			kind: "approve_gate_cmds",
			...(subject ? { subject } : {}),
			dialog: { blockedKind: "permission" },
			autoPolicies: SITE_POLICIES.approve_gate_cmds,
			// the commands hash as the ones approved with the plan (listed in its report): no dialog
			...(withPlan ? { auto: POLICY.gateCmdsWithPlan } : {}),
		},
	);
	if (asked.policy !== undefined) {
		autoApproved({ type: "gate-approval", file: key, req: planned!.req, commands: cfg.commands }, POLICY.gateCmdsWithPlan);
		rememberCommands(scoped(key), cfg.commands); // for this requirement, as its plan approved them
		return true;
	}
	if (!asked.shown) return `${what}指令（${key}）還沒經過使用者核准，或內容有變。請在互動模式執行，讓使用者核准。${awayHint()}`;
	const ok = asked.ok;
	appendLedger({ type: "gate-approval", file: key, decision: ok ? "approved" : "denied", commands: cfg.commands });
	if (!ok) return `使用者未核准${what}指令：${key}`;
	remember(key, fp, cfg.commands);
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

/** What the change touches, for the commands (see the top of this file). */
export interface GateScope {
	base: string;
	list: string;
	files: number;
}

/** undefined outside a git checkout, or when neither origin/<branchFrom> nor <branchFrom> is a ref. */
export async function gateScope(pi: ExtensionAPI, dir: string, branchFrom: string): Promise<GateScope | undefined> {
	const git = (args: string[]) => pi.exec("git", ["-C", dir, ...args], { timeout: QUICK_CMD_MS });
	let base: string | undefined;
	for (const ref of [`origin/${branchFrom}`, branchFrom]) {
		if ((await git(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`])).code === 0) {
			base = ref;
			break;
		}
	}
	if (!base) return undefined;
	const names = new Set<string>();
	// -z: names as they are, whatever characters they have
	for (const args of [
		["diff", "--name-only", "-z", "--diff-filter=d", `${base}...HEAD`],
		["diff", "--name-only", "-z", "--diff-filter=d", "HEAD"],
		["ls-files", "-z", "--others", "--exclude-standard"],
	]) {
		const r = await git(args);
		if (r.code !== 0) return undefined;
		for (const n of r.stdout.split("\0")) if (n && !n.includes("\n")) names.add(n);
	}
	const files = [...names].sort();
	mkdirSync(SCOPE_DIR, { recursive: true, mode: 0o700 });
	const list = join(SCOPE_DIR, `${createHash("sha256").update(realPath(dir)).digest("hex").slice(0, 16)}.txt`);
	writeFileSync(list, files.length ? `${files.join("\n")}\n` : "", { mode: 0o600 });
	return { base, list, files: files.length };
}

async function runList(
	pi: ExtensionAPI,
	dir: string,
	commands: string[],
	timeoutSec: number,
	signal: AbortSignal | undefined,
	scope?: GateScope,
	/** Run every command though one failed: to report all that is wrong at once. */
	keepGoing = false,
): Promise<StepResult[]> {
	const steps: StepResult[] = [];
	for (const command of commands) {
		const opts = { cwd: dir, timeout: timeoutSec * 1000, signal };
		const r = scope
			? await pi.exec("env", [`PI_ATRIUM_BASE=${scope.base}`, `PI_ATRIUM_CHANGED_LIST=${scope.list}`, "sh", "-c", command], opts)
			: await pi.exec("sh", ["-c", command], opts);
		steps.push({ command, code: r.code, killed: r.killed, tail: tail(`${r.stdout}\n${r.stderr}`) });
		if (r.code !== 0 && !keepGoing) break;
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
	const scope = commit ? await gateScope(pi, dir, project.config.branchFrom) : undefined;
	const steps = await runList(pi, dir, cfg.commands, timeoutSec, signal, scope);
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
			const okReq = await approved(req.key, { commands: req.commands, timeoutSec }, ctx, "需求檢查", req.plan && { hash: req.plan.checks, req: req.key }, subject, [project.gateFile, `${project.gateFile}#full`]);
			if (okReq !== true) {
				lines.push(okReq);
				reqPass = false;
				reqChecks = { passed: 0, total: req.commands.length };
			} else {
				const rsteps = await runList(pi, dir, req.commands, timeoutSec, signal, scope);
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

export interface FullGateResult {
	pass: boolean;
	/** false: the project has no full gate, so nothing ran and nothing is claimed. */
	configured: boolean;
	report: string;
	commit: string;
	reused?: { at: string };
}

type FullPass = { commit: string; hash: string; at: string };

function fullPasses(): Record<string, FullPass> {
	try {
		return JSON.parse(readFileSync(FULL_PASSES, "utf8")) as Record<string, FullPass>;
	} catch {
		return {};
	}
}

/**
 * The project's full gate (gate.full) in `dir`: see the top of this file. `req`: the requirement it is run for, for
 * the plan's approval and the flow record.
 */
export async function runFullGate(
	pi: ExtensionAPI,
	dir: string,
	ctx: ExtensionContext | undefined,
	signal?: AbortSignal,
	req?: { key: string; plan?: PlanApproval; force?: boolean },
): Promise<FullGateResult> {
	const head = await pi.exec("git", ["-C", dir, "rev-parse", "HEAD"], { timeout: QUICK_CMD_MS });
	const commit = head.code === 0 ? head.stdout.trim() : "";
	const project = await loadProject(pi.exec.bind(pi), dir);
	if (project.error) return { pass: false, configured: true, report: project.error, commit };
	const cfg = fullOf(project);
	if (!cfg) return { pass: true, configured: false, report: "這個專案沒有設完整閘門（gate.full），沒有東西要跑。", commit };
	const hash = fingerprint(cfg);
	const where = realPath(dir);
	const cleanBefore = commit !== "" && (await treeClean(pi, dir));
	const max = config().gate.reuseMinutes;
	const kept = fullPasses()[where];
	if (!req?.force && max !== null && kept && cleanBefore && kept.commit === commit && kept.hash === hash) {
		const age = clock().getTime() - Date.parse(kept.at);
		if (age >= 0 && age <= max * 60_000) {
			appendLedger({ type: "gate-full-reuse", dir, commit, from: kept.at, req: req?.key || null });
			return { pass: true, configured: true, commit, reused: { at: kept.at }, report: `完整閘門通過（${dir} @ ${commit.slice(0, 8)}）：沿用 ${kept.at} 在同一個 commit、同一組指令、乾淨的工作目錄跑過的結果，這次沒有重跑。` };
		}
	}
	const ok = await approved(`${project.gateFile}#full`, cfg, ctx, "完整閘門", req?.plan && { hash: req.plan.full, req: req.key }, req ? reqSubject(req.key) : undefined, [project.gateFile!]);
	if (ok !== true) return { pass: false, configured: true, report: ok, commit };
	const scope = commit ? await gateScope(pi, dir, project.config.branchFrom) : undefined;
	const steps = await runList(pi, dir, cfg.commands, cfg.timeoutSec ?? FULL_TIMEOUT_SEC, signal, scope);
	const pass = steps.length === cfg.commands.length && steps.every((s) => s.code === 0);
	const lines = describeSteps("完整閘門", cfg.commands, steps);
	lines[0] = `完整閘門${pass ? "通過" : "沒有通過"}（${dir}${commit ? ` @ ${commit.slice(0, 8)}` : ""}）`;
	appendLedger({ type: "gate-full-run", dir, pass, commit, req: req?.key || null, failed: steps.find((s) => s.code !== 0)?.command ?? null });
	const after = await pi.exec("git", ["-C", dir, "rev-parse", "HEAD"], { timeout: QUICK_CMD_MS });
	const sameCommit = after.code === 0 && after.stdout.trim() === commit;
	if (pass && !sameCommit) return { pass: false, configured: true, commit, report: `${lines.join("\n")}\n但是跑的時候 HEAD 換了，這個結果不算數。` };
	if (pass && cleanBefore && (await treeClean(pi, dir))) {
		const all = fullPasses();
		all[where] = { commit, hash, at: clock().toISOString() };
		mkdirSync(STATE_DIR, { recursive: true, mode: 0o700 });
		writeFileSync(FULL_PASSES, JSON.stringify(all, null, 2), { mode: 0o600 });
	}
	return { pass, configured: true, report: lines.join("\n"), commit };
}

export interface PreflightResult {
	pass: boolean;
	/** How many commands ran (0: the project has neither preflight commands nor a gate, or they were not approved). */
	ran: number;
	commit: string;
	/** The commands that failed. */
	failed: string[];
	report: string;
}

/** The project's preflight commands and its gate, all of them, in `dir` (see the top of this file). */
export async function runPreflight(pi: ExtensionAPI, dir: string, ctx: ExtensionContext | undefined, signal: AbortSignal | undefined, req: { key: string; plan?: PlanApproval }): Promise<PreflightResult> {
	const head = await pi.exec("git", ["-C", dir, "rev-parse", "HEAD"], { timeout: QUICK_CMD_MS });
	const commit = head.code === 0 ? head.stdout.trim() : "";
	const project = await loadProject(pi.exec.bind(pi), dir);
	if (project.error) return { pass: false, ran: 0, commit, failed: [], report: project.error };
	const pre = project.config.preflight ?? [];
	const cfg = project.config.gate;
	const gate = cfg && project.gateFile && cfg.commands.length ? cfg : undefined;
	if (!pre.length && !gate) return { pass: true, ran: 0, commit, failed: [], report: "" };
	const subject = reqSubject(req.key);
	const preTimeout = project.config.preflightTimeoutSec ?? 900;
	if (pre.length) {
		const ok = await approved(`${project.file}#preflight`, { commands: pre, timeoutSec: preTimeout }, ctx, "開工前檢查", undefined, subject);
		if (ok !== true) return { pass: false, ran: 0, commit, failed: [], report: ok };
	}
	if (gate) {
		const ok = await approved(project.gateFile!, gate, ctx, "閘門", req.plan && { hash: req.plan.gate, req: req.key }, subject);
		if (ok !== true) return { pass: false, ran: 0, commit, failed: [], report: ok };
	}
	const scope = commit ? await gateScope(pi, dir, project.config.branchFrom) : undefined;
	const preSteps = await runList(pi, dir, pre, preTimeout, signal, scope, true);
	const gateSteps = gate ? await runList(pi, dir, gate.commands, gate.timeoutSec ?? 900, signal, scope, true) : [];
	const steps = [...preSteps, ...gateSteps];
	const failed = steps.filter((s) => s.code !== 0);
	const pass = failed.length === 0;
	const lines = [`開工前檢查${pass ? "通過" : `沒過：${steps.length} 條指令有 ${failed.length} 條失敗`}（${dir}${commit ? ` @ ${commit.slice(0, 8)}` : ""}，還沒有任何修改）`];
	if (pre.length) lines.push(...describeSteps("環境（專案的 preflight）", pre, preSteps));
	if (gate) lines.push(...describeSteps("專案閘門（在還沒修改的程式上）", gate.commands, gateSteps));
	appendLedger({ type: "preflight", dir, pass, commit, req: req.key, ran: steps.length, failed: failed.map((s) => s.command) });
	return { pass, ran: steps.length, commit, failed: failed.map((s) => s.command), report: lines.join("\n") };
}

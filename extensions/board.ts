/**
 * board: multi-project requirements.
 *
 *   ~/.pi/board/<project>/<requirement id>.json   one file per requirement
 *
 * Tools
 *   projects_list  (dispatcher)  git repos under PI_ATRIUM_PROJECTS_ROOT, with a short description
 *   board          (everyone)    list requirements across projects
 *   req_update     (owner)       create a requirement / change its status (blocked: with the reason, lib/blocked.ts);
 *                                reports to the dispatcher
 *   owner_reply    (owner)       answer a question about the project the dispatcher passed on; no requirement
 *   req_define     (owner)       the contract: goal, guardrails, definition of done, checks, real constraints
 *   req_worktree   (owner)       the requirement's worktree, in herdr's worktree folder
 *   req_realign    (owner)       move a requirement onto the project's flow after the flow changed
 *   open_pr        (owner)       backpressure (only if you set a limit) + size check + gate & checks + your approval
 *                                (not asked for a PR before the last, prod, one once the plan is approved: confirm.autoStagingPr),
 *                                then push and open the PR; tells you how many PRs now wait for you. On a PR open already:
 *                                same checks, pushes the new commits (a rewrite asks again, lib/pr-update.ts)
 *   req_verify     (dispatcher)  you confirm an environment was verified; unlocks the next environment's PR
 *   req_kill       (dispatcher)  you decide to kill a requirement or experiment
 * Command
 *   /status                      what needs you first (open permission asks at the top), then the rest of the board
 *
 * Verification, deciding and killing are the bottlenecks once building is cheap, so the board is
 * built around them: every requirement has a written definition of done and checks, PRs carry
 * evidence, and you are always told how many PRs wait for you (new ones stop only past a limit you set).
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import {
	absPath,
	appendLedger,
	BOARD_DIR,
	clock,
	getRole,
	herdrBranchSlug,
	herdrWorktreesRoot,
	ownerOf,
	projectRoots,
	QUICK_CMD_MS,
	realPath,
	type Role,
	STATE_DIR,
} from "./lib/common.ts";
import {
	awaitingPerson,
	awaitingReminder,
	ID_RE,
	isOpen,
	listReqs,
	readReq,
	renderBoard,
	type Requirement,
	STATUS_LABEL,
	STATUSES,
	claimOwner,
	recordEvidence,
	type Status,
	statusText,
	worktreeNote,
	writeReq,
} from "./lib/board-store.ts";
import { awayState, noAskWhy } from "./lib/away.ts";
import { reapDead } from "./lib/procs.ts";
import { blockFor, REASON_HELP, releaseWaiters } from "./lib/blocked.ts";
import { config, engineMode } from "./lib/config.ts";
import { checkoutOf, discoverProjects, installMainGuard, projectKeyOf } from "./lib/main-checkout.ts";
import type { ConfirmKind } from "../packages/provenflow/src/types.ts";
import { confirmVia, markSourcesSince, withdrawOrphanAsks } from "./lib/ask-bridge.ts";
import { permissionNotice } from "./lib/ask-view.ts";
import { autoApproved, isPlanStage, isProdPr, POLICY, type PolicyName, planWanted, SITE_POLICIES, secondConfirm } from "./lib/confirm-policy.ts";
import { engineStatus, renderAttention as renderEngineAttention } from "./lib/engine.ts";
import { hostGit } from "./lib/engine-git.ts";
import { defaultBranch, newBranchProblem, renameProblem } from "./lib/branch-name.ts";
import { planHashes, rememberPlanCommands, runFullGate, runGate } from "./lib/gate-core.ts";
import { DISPATCHER_FILE, hcSend, reportToDispatcher } from "./lib/herdr.ts";
import { progressOnly } from "./lib/progress.ts";
import { keepOutbox, type OutboxEntry, outboxMessage, redeliverToOwners, takeOutbox } from "./lib/outbox.ts";
import { endIdleOfClosed, sweepFinished } from "./lib/sweep.ts";
import { asksOf, budgetNote, interruptBudget, readFlow } from "./lib/friction.ts";
import { watchOnce } from "./lib/watchdog.ts";
import { watchMerges } from "./lib/merge-watch.ts";
import { applyKill, killConfirm, recordKillDecision } from "./lib/kill.ts";
import { acceptanceRequired, DEFAULT_VERIFY, footerSection, notAccepted } from "./lib/acceptance.ts";
import { isTestPath, testChangesIn, testFooter, testNote, testsWeakened } from "./lib/test-changes.ts";
import { approveFlow, blockedBy, completeStage, flowApproved, isStageDone, pointTo, renderFlow, type Stage, stageName, WHO } from "./lib/flow.ts";
import { flowMismatch, realign } from "./lib/flow.ts";
import { type LoadedProject, loadProject, mainCheckout, matchesGlob } from "./lib/project.ts";
import { callProvider, type ProviderSetting, resolveProvider } from "./lib/providers.ts";
import { droppedText, pushArgs, pushTargetProblem, type RemoteState, remoteState } from "./lib/pr-update.ts";
import { BASH_RULES, ODD_BLANK } from "./lib/rules.ts";
import { describeShared, shareIgnoredFiles } from "./lib/worktree-files.ts";

/**
 * How often the dispatcher takes kept reports and runs the watch (lib/outbox.ts, lib/watchdog.ts), the first
 * time one interval after it starts (it reads the board at start anyway). PI_ATRIUM_WATCH_EVERY_MS=0 turns
 * it off: test/run.sh does, its scripted sessions take no turns they did not script.
 */
function watchEveryMs(): number {
	const v = process.env.PI_ATRIUM_WATCH_EVERY_MS;
	if (v === undefined || v === "") return 60_000;
	return /^\d+$/.test(v) ? Number(v) : 60_000;
}

// --- tools -----------------------------------------------------------------------

/** Statuses in which a requirement takes the owner's attention and agents (owner.maxActive counts these). */
const ACTIVE: ReadonlySet<string> = new Set(["planning", "plan_review", "implementing", "verifying"]);

export default function board(pi: ExtensionAPI) {
	const role = getRole();
	const exec = pi.exec.bind(pi);

	/** Keep .pi-task/ out of git in every checkout of this repo (shared info/exclude). */
	async function excludeTaskDir(repo: string): Promise<void> {
		const common = (await exec("git", ["-C", repo, "rev-parse", "--path-format=absolute", "--git-common-dir"])).stdout.trim();
		if (!common) return;
		const exclude = join(common, "info", "exclude");
		const current = existsSync(exclude) ? readFileSync(exclude, "utf8") : "";
		if (current.split("\n").includes(".pi-task/")) return;
		mkdirSync(dirname(exclude), { recursive: true });
		writeFileSync(exclude, `${current}${current && !current.endsWith("\n") ? "\n" : ""}.pi-task/\n`);
	}

	/** The project's flow; a flow written in the settings runs only once the person approved it. */
	async function flowFor(dir: string, ctx: ExtensionContext): Promise<{ project: LoadedProject; stages: Stage[] } | { error: string }> {
		const project = await loadProject(exec, dir);
		if (project.error) return { error: project.error };
		if (project.config.flowWritten) {
			const ok = await approveFlow(project.mainRoot ?? dir, project.config.flow, project.file ?? dir, ctx);
			if (ok !== true) return { error: ok };
		}
		return { project, stages: project.config.flow };
	}

	/** The branches a requirement's branch may never be: the project's branchFrom and every environment's base. */
	async function baseBranches(dir: string): Promise<string[]> {
		const project = await loadProject(exec, dir);
		if (project.error) return [];
		return [project.config.branchFrom, ...project.config.flow.flatMap((s) => (s.base ? [s.base] : []))];
	}

	/** Open requirements whose recorded flow is no longer their project's, as lines under the board. */
	async function staleFlows(reqs: Requirement[]): Promise<string> {
		const out: string[] = [];
		for (const r of reqs) {
			if (!isOpen(r) || r.type === "task" || !(r.flow || r.stage)) continue;
			const dir = r.worktree && existsSync(r.worktree) ? r.worktree : r.projectPath;
			const project = existsSync(dir) ? await loadProject(exec, dir) : undefined;
			const off = project && !project.error ? flowMismatch(r, project.config.flow) : undefined;
			if (off) out.push(off);
		}
		return out.length ? `\n\n${out.join("\n\n")}` : "";
	}

	/** A requirement's flow for the merge watch: never asks (a written flow must already be approved). */
	async function mergeFlowOf(r: Requirement): Promise<{ stages: Stage[]; dir: string; provider?: unknown } | { error: string }> {
		const dir = r.worktree && existsSync(r.worktree) ? r.worktree : r.projectPath;
		if (!dir || !existsSync(dir)) return { error: "no checkout" };
		const project = await loadProject(exec, dir);
		if (project.error) return { error: project.error };
		if (project.config.flowWritten && !flowApproved(project.mainRoot ?? dir, project.config.flow)) return { error: "flow not approved" };
		return { stages: project.config.flow, dir, provider: project.config.provider };
	}

	/** The PR's state (OPEN, MERGED, CLOSED); undefined when it cannot be checked. */
	async function prState(dir: string, setting: ProviderSetting | undefined, url: string, ctx: ExtensionContext | undefined): Promise<{ state: string } | { error: string }> {
		const p = await resolveProvider(exec, dir, setting);
		if ("error" in p) return p;
		const res = await callProvider<{ state?: unknown }>(p, "pr_status", { dir, url }, ctx, 60_000);
		if (!res.ok) return { error: res.error };
		return { state: String(res.data.state ?? "").toUpperCase() };
	}

	/**
	 * Push the new commits of an open PR (open_pr's checks and confirm done): a plain push when origin's branch is
	 * an ancestor; a rewrite only after a dialog of its own (no policy answers it, staging asks too) that lists the
	 * commits leaving origin, then with --force-with-lease at the commit seen before asking. Returns the reply.
	 */
	async function pushUpdate(ctx: ExtensionContext, r: Requirement, env: string, pr: Requirement["prs"][string], remote: RemoteState, commit: string, size: { lines: number; files: number }, shared: SharedPr[]): Promise<string> {
		if (remote.kind !== "ahead" && remote.kind !== "rewrite") return "不推。";
		const c12 = commit.slice(0, 12);
		const force = remote.kind === "rewrite" ? remote : undefined;
		const forceLog = force && { type: "pr-force-push", project: r.project, id: r.id, env, url: pr.url, from: force.remote, to: commit, dropped: force.dropped, droppedTotal: force.total };
		if (force && forceLog) {
			const asked = await confirmVia(
				ctx,
				`會改寫已推的歷史：${r.project} ${r.branch}（${env} PR）`,
				`${pr.url}${sharedText(shared)}\n遠端 ${force.remote.slice(0, 12)} 不是 HEAD ${c12} 的祖先（rebase 過）。同意後用 --force-with-lease=${r.branch}:${force.remote.slice(0, 12)} 推送，這些 commit 會從遠端消失（${force.total} 個）：\n${droppedText(force)}\n\n能用 merge 更新的話，請拒絕、改用 merge。`,
				{ kind: "open_pr", subject: { project: r.project, req: r.id }, dialog: { blockedKind: "permission" } },
			);
			const decision = asked.ok ? "approved" : asked.shown ? "denied" : "not-asked";
			if (!asked.ok) {
				appendLedger({ ...forceLog, decision });
				if (asked.shown) return "使用者沒有同意改寫已推的歷史，沒有推。可以改用 merge 更新分支。";
				return asked.ended ? "改寫歷史的確認被撤回或取消，沒有推。" : `${noAskWhy()}，無法請使用者同意改寫已推的歷史，沒有推。`;
			}
		}
		const moved = await movedSince(r.worktree!, commit);
		if (moved) return (forceLog && appendLedger({ ...forceLog, decision: "approved", pushed: false, moved: true }), moved);
		// the host's push: in engine mode the agents' git cannot push (lib/engine-git.ts), this one can
		const cmd = hostGit(pushArgs(r.worktree!, r.branch, commit, force?.remote));
		const push = await exec(cmd.command, cmd.args, { timeout: 120_000 });
		if (forceLog) appendLedger({ ...forceLog, decision: "approved", pushed: push.code === 0 });
		if (push.code !== 0) return `${force ? "push 被拒：遠端在確認後被改過（lease 不符），沒有覆蓋。重新看過遠端再說。\n" : "push 失敗："}${push.stderr || push.stdout}`;
		const now = clock().toISOString();
		Object.assign(pr, { commit, lines: size.lines, files: size.files });
		const also = moveShared(r, shared, commit, now);
		r.updated = now;
		r.history.push({ ts: now, status: r.status, note: `${env} PR 更新到 ${c12}${force ? "（改寫已推的歷史，使用者同意）" : ""}${also}`, by: role });
		claimOwner(r, false);
		writeReq(r);
		appendLedger({ type: "pr-update", project: r.project, id: r.id, env, url: pr.url, from: remote.remote, to: commit, force: !!force, alsoMoved: shared.map((s) => s.env) });
		const sent = reportToDispatcher(pi, `[${r.project}] ${r.id}「${r.title}」：已更新 ${env} PR ${pr.url} 到 ${c12}${force ? "（改寫了已推的歷史，使用者已同意）" : ""}${also}。`);
		return `已更新 ${env} PR ${pr.url} 到 ${c12}${also}。${sent}`;
	}

	/** The other PRs of this requirement that are (or may be) open: they share its branch, a push moves them too. */
	async function sharedPrs(r: Requirement, env: string, dir: string, setting: ProviderSetting | undefined, ctx: ExtensionContext): Promise<SharedPr[]> {
		const out: SharedPr[] = [];
		for (const [e, pr] of Object.entries(r.prs)) {
			if (e === env || pr.merged) continue;
			const st = await prState(dir, setting, pr.url, ctx);
			if ("error" in st || st.state === "OPEN") out.push({ env: e, pr }); // unknown counts as open: the stricter
		}
		return out;
	}

	/** The shared PRs now show `commit` (the board); the words for the record and the reports. */
	function moveShared(r: Requirement, shared: SharedPr[], commit: string, now: string): string {
		if (!shared.length) return "";
		for (const s of shared) s.pr.commit = commit;
		appendLedger({ type: "pr-shared-moved", project: r.project, id: r.id, envs: shared.map((s) => s.env), to: commit, at: now });
		return `（同一個分支，${shared.map((s) => `${s.env} PR ${s.pr.url}`).join("、")} 也跟著變成 ${commit.slice(0, 12)}）`;
	}

	/** Why the push must not go: the worktree moved off `commit`, or has uncommitted changes, since the checks. */
	async function movedSince(wt: string, commit: string): Promise<string | undefined> {
		const head = (await exec("git", ["-C", wt, "rev-parse", "HEAD"], { timeout: 10_000 })).stdout.trim();
		if (head !== commit) return `檢查和確認之後 worktree 的 HEAD 變了（現在 ${head.slice(0, 12)}，確認的是 ${commit.slice(0, 12)}），不推。請重新驗收後再呼叫 open_pr。`;
		const dirty = await exec("git", ["-C", wt, "status", "--porcelain", "--untracked-files=no"], { timeout: 10_000 });
		if (dirty.code !== 0 || dirty.stdout.trim()) return `檢查和確認之後 worktree 有未 commit 的變更，不推。`;
		return undefined;
	}

	/** Tell the dispatcher when the next stage is the person's. */
	function announceNext(r: Requirement, next: Stage | undefined): string {
		if (!next || WHO[next.type] !== "person") return "";
		const what = next.type === "verify" ? `${next.env} PR 等你驗證：${r.prs[next.env!]?.url ?? ""}` : `等你核准「${stageName(next)}」`;
		return reportToDispatcher(pi, `[${r.project}] ${r.id}「${r.title}」：${what}。`);
	}

	/** The commands approved with the plan (confirm.gateCmdsWithPlan), as lines for the person; empty when off. */
	function planCommandsText(project: LoadedProject, r: Requirement): string {
		if (!config().confirm.gateCmdsWithPlan) return "";
		const { commands } = planHashes(project, r.spec?.checks ?? []);
		return commands.length ? `\n\n核准計畫也會核准這些閘門與檢查指令（之後內容沒變就不再問，變了會再問）：\n${commands.map((c) => `$ ${c}`).join("\n")}` : "";
	}

	/**
	 * The gate and check commands that are not the ones the person was shown in the plan report
	 * (r.planReview): "gate", "checks". Empty when they match, or when there was no report to compare with.
	 */
	function changedSinceReview(r: Requirement, project: LoadedProject): ("gate" | "checks" | "full")[] {
		if (!config().confirm.gateCmdsWithPlan || !r.planReview) return [];
		const now = planHashes(project, r.spec?.checks ?? []);
		return (["gate", "checks", "full"] as const).filter((k) => now[k] !== undefined && now[k] !== r.planReview![k]);
	}

	/**
	 * Keep the plan's approval on the requirement, with the hashes of the commands it approves: only commands
	 * the person saw. `shown`: the dialog listed the commands as they are now; otherwise only those that still
	 * match the plan report count (none without a report: they are asked on their first run, as before).
	 */
	function approvePlan(r: Requirement, project: LoadedProject, via: "confirm" | typeof POLICY.singleConfirm, at: string, shown: boolean): void {
		const now = config().confirm.gateCmdsWithPlan ? planHashes(project, r.spec?.checks ?? []) : undefined;
		const seen = (k: "gate" | "checks" | "full") => (now?.[k] !== undefined && (shown || now[k] === r.planReview?.[k]) ? { [k]: now[k] } : {});
		r.plan = { at, via, ...seen("gate"), ...seen("checks"), ...seen("full") };
		// the commands themselves, for this requirement: the same ones in another order are approved too
		rememberPlanCommands(project, `req:${r.project}/${r.id}`, r.spec?.checks ?? [], { gate: !!r.plan.gate, checks: !!r.plan.checks, full: !!r.plan.full });
		appendLedger({ type: "plan-approval", project: r.project, id: r.id, via, gate: r.plan.gate ?? null, checks: r.plan.checks ?? null });
	}

	/**
	 * How often this requirement asked the person, against the budget of a small change (lib/friction.ts): counted
	 * when its PR opens, kept in the ledger, and said to the owner when it is over. Never stops the PR.
	 */
	function interruptCheck(r: Requirement, env: string, lines: number): string {
		try {
			const b = interruptBudget(asksOf(readFlow(), r.project, r.id), lines, config().owner.interruptBudget, config().owner.simpleChangeLines);
			appendLedger({ type: "interrupt-budget", project: r.project, id: r.id, env, count: b.count, budget: config().owner.interruptBudget, lines, simple: b.simple, over: b.over, byCategory: b.byCategory });
			return budgetNote(b);
		} catch {
			return ""; // the record cannot be read: nothing to say
		}
	}

	async function currentProject(cwd: string): Promise<{ name: string; path: string }> {
		const main = (await mainCheckout(exec, cwd)) ?? cwd;
		return { name: projectKeyOf(main), path: main };
	}

	/** The dispatcher's round: open permission asks, kept reports and the watch's findings, each as a message to its own session. */
	let watchTimer: ReturnType<typeof setInterval> | undefined;
	let watching = false;
	/** The permission asks this dispatcher was told of (lib/ask-view.ts permissionNotice): each once. */
	const toldAsks = new Set<string>();
	async function watchRound(): Promise<void> {
		if (watching) return;
		watching = true;
		try {
			// an agent waiting on a permission dialog in its own terminal: say who, where and what (asks of dead agents go first)
			await withdrawOrphanAsks().catch((e) => appendLedger({ type: "flow-ask-error", command: "orphans", error: (e as Error).message }));
			const asking = permissionNotice(toldAsks);
			if (asking) pi.sendMessage({ customType: "atrium-permission", content: asking, display: true }, { triggerTurn: true, deliverAs: "followUp" });
			// the dispatcher's own reports now (taken, they are nowhere else); those meant for a project's owner go to
			// owner-<project> again first, kept in a file meanwhile (lib/outbox.ts), and what still fails comes here
			const ownerOnes = (e: OutboxEntry) => !!(e.project && e.req);
			// away mode (lib/away.ts): what is for the person waits in the outbox until /away off; owners still get theirs
			const all = takeOutbox();
			const held = awayState() ? all.filter((e) => !ownerOnes(e)) : [];
			keepOutbox(held);
			const taken = all.filter((e) => !held.includes(e));
			const giveKept = (kept: string) => kept && pi.sendMessage({ customType: "atrium-outbox", content: kept, display: true }, { triggerTurn: true, deliverAs: "followUp" });
			giveKept(outboxMessage(taken.filter((e) => !ownerOnes(e))));
			giveKept(outboxMessage(await redeliverToOwners(taken.filter(ownerOnes), exec)));
			// PRs merged on the platform finish their merge wait (lib/merge-watch.ts) before the board is looked at
			// what an agent that is no longer running left behind (a dev server, a watcher) is ended (lib/procs.ts)
			if (process.env.PI_ATRIUM_REAP !== "0") reapDead();
			const merged = await watchMerges(listReqs(), { exec, flowOf: mergeFlowOf, prState: (dir, provider, url) => prState(dir, provider as ProviderSetting | undefined, url, undefined) });
			if (merged) pi.sendMessage({ customType: "atrium-merge", content: merged, display: true }, { triggerTurn: true, deliverAs: "followUp" });
			const found = await watchOnce(listReqs(), exec, config().watchdog);
			if (found) pi.sendMessage({ customType: "atrium-watchdog", content: found, display: true }, { triggerTurn: true, deliverAs: "followUp" });
			// finished agents' terminals nothing needs any more (lib/sweep.ts): their work is in sessions, .pi-task and the ledger
			if (process.env.HC_TERMINAL_ID) {
				const hc = (args: string[], timeout?: number) => exec("hc", args, { timeout: timeout ?? 30_000 });
				// and those still waiting though their requirement is closed: ended now, removed by a later round
				const ended = await endIdleOfClosed(hc, listReqs(), clock().getTime());
				if (ended.length) appendLedger({ type: "agent-ended", why: "requirement-closed", ended });
				const removed = await sweepFinished((args, timeout) => exec("hc", args, { timeout: timeout ?? 30_000 }), listReqs(), clock().getTime());
				if (removed.length) appendLedger({ type: "terminal-sweep", removed });
			}
		} catch (e) {
			appendLedger({ type: "watchdog-error", error: (e as Error).message });
		} finally {
			watching = false;
		}
	}
	function startWatch(): void {
		const every = watchEveryMs();
		if (watchTimer || every === 0) return;
		watchTimer = setInterval(() => void watchRound(), every);
		watchTimer.unref?.();
	}
	pi.on("session_shutdown", () => {
		if (watchTimer) clearInterval(watchTimer);
		watchTimer = undefined;
	});

	// worker_start, reviewer_start and verifier_start (dispatch.ts) work on a requirement too: once one went
	// through, its caller owns the requirement, as with the tools here (claimOwner). The project as they find it.
	pi.on("tool_result", async (event, ctx) => {
		if (role !== "owner" || event.isError || !["worker_start", "reviewer_start", "verifier_start"].includes(event.toolName)) return undefined;
		const id = (event.input as { id?: unknown }).id;
		const here = checkoutOf(ctx.cwd);
		const r = typeof id === "string" ? readReq(projectKeyOf(here?.mainTop ?? here?.top ?? ctx.cwd), id) : undefined;
		if (r) claimOwner(r);
		return undefined;
	});

	pi.on("session_start", async (_event, ctx) => {
		// asks a pi that ended while it waited left open: nobody will take their answer (lib/ask-bridge.ts)
		markSourcesSince(); // from now on every answer by the person has a source (lib/ask-view.ts)
		await withdrawOrphanAsks().catch((e) => appendLedger({ type: "flow-ask-error", command: "orphans", error: (e as Error).message }));
		if (role !== "dispatcher") return;
		if (process.env.HC_TERMINAL_ID) {
			mkdirSync(STATE_DIR, { recursive: true, mode: 0o700 });
			writeFileSync(
				DISPATCHER_FILE,
				JSON.stringify({ address: process.env.HC_TERMINAL_ID, cwd: ctx.cwd, since: clock().toISOString() }),
				{ mode: 0o600 },
			);
		}
		// Every result reaches the person's window: reports that could not be sent are taken once a minute
		// (lib/outbox.ts), and the watch reports work that stopped with nobody reporting (lib/watchdog.ts).
		startWatch();
		// Verification is the bottleneck: say how many PRs wait for the person, once per session.
		const reminder = awaitingReminder(listReqs(), config().backpressure.remindAt);
		if (reminder && ctx.hasUI) ctx.ui.notify(reminder, "info");
		// Optional: show the Herdr App layout the person chose. Only the window changes, never the work:
		// agents run in herdr-core terminals, so a failure here is reported and nothing else.
		const layout = config().herdr.layout;
		if (layout && process.env.HC_TERMINAL_ID) {
			const res = await exec("herdr-app", ["do", "layout.switch", "--name", layout], { timeout: 15_000 }).catch(() => undefined);
			appendLedger({ type: "layout", layout, ok: res?.code === 0 });
			if (res?.code !== 0 && ctx.hasUI) ctx.ui.notify(`沒辦法切換 Herdr App 的 layout「${layout}」（Herdr App 沒開，或沒有這個 layout）。不影響工作。`, "warning");
		}
	});

	// projects_list ----------------------------------------------------------------
	pi.registerTool({
		name: "projects_list",
		label: "Projects",
		description:
			"List the projects (git repos in the projects root folders, up to 3 folders down; a deeper one is named by its path from the root) with a short description from README / AGENTS.md, the herdr owner name and open requirement count. Use it to decide which project a request belongs to.",
		parameters: Type.Object({}),
		async execute() {
			const rows: string[] = [];
			for (const root of projectRoots()) if (!existsSync(root)) rows.push(`（找不到專案根目錄 ${root}）`);
			const found = discoverProjects();
			for (const p of found) {
				const same = found.filter((x) => x.key === p.key);
				if (same.length > 1) {
					if (same[0] === p) rows.push(`- ${p.key}　（撞名：${same.map((x) => x.path).join("、")}，派工前請使用者確認是哪一個）`);
					continue;
				}
				const remote = (await exec("git", ["-C", p.path, "remote", "get-url", "origin"], { timeout: QUICK_CMD_MS })).stdout.trim();
				const desc = describe(p.path);
				const open = listReqs(p.key).filter(isOpen).length;
				rows.push(`- ${p.key}　${p.path}${remote ? `　(${remote})` : ""}\n  負責人：${ownerOf(p.key)}　進行中需求：${open}\n  ${desc}`);
			}
			return { content: [{ type: "text", text: rows.join("\n") || "沒有找到任何專案。" }], details: {} };
		},
	});

	// board ------------------------------------------------------------------------
	pi.registerTool({
		name: "board",
		label: "Board",
		description:
			"List requirements across projects with their stage, PR links and verification evidence. view=attention lists only what waits for the person (plans to approve, blocked work, PRs to verify, experiments past their kill date) — start with that. Its last group, requirements that only wait for another requirement, needs nothing from the person.",
		parameters: Type.Object({
			project: Type.Optional(Type.String({ description: "Project name (as in projects_list)" })),
			view: Type.Optional(Type.String({ description: "attention (what waits for the person), open (default) or all" })),
		}),
		async execute(_id, params) {
			const all = listReqs(params.project);
			if (params.view === "attention") return text(renderAttention(all));
			const reqs = params.view === "all" ? all : all.filter(isOpen);
			return { content: [{ type: "text", text: renderBoard(reqs) + (await staleFlows(reqs)) }], details: { count: reqs.length } };
		},
	});

	// req_update -------------------------------------------------------------------
	pi.registerTool({
		name: "req_update",
		label: "Requirement update",
		description:
			"Create a requirement in this project or move it to a new status, with a one-line note. Call it at every stage change, when blocked, and when you need a decision: the board and the person's view follow it. Only what needs the person reaches them at once (plan_review, blocked with reason decision or permission, done, cancelled); queued, planning, implementing, verifying and a block that waits for another requirement are progress, recorded without interrupting them, so never put a question for the person in the note of those: use status=blocked, reason=decision. Statuses: queued (accepted, waiting for a free slot), planning, plan_review (needs req_define first; wait for the person's approval), implementing, verifying, in_pr (open_pr sets this), blocked (always with reason: decision, permission or dependency, see reason), done (only after the last environment's PR is merged), cancelled (duplicate / no longer needed). Killing is the person's decision: ask for it with status=blocked, reason=decision; the dispatcher records it with req_kill.",
		parameters: Type.Object({
			id: Type.String({ description: "Requirement id, lowercase, e.g. 20261204-coupon-expiry" }),
			status: Type.String({ description: `One of: ${STATUSES.join(", ")}` }),
			note: Type.String({ description: "One or two lines for the person: what happened, what is needed" }),
			title: Type.Optional(Type.String({ description: "Required when creating the requirement" })),
			worktree: Type.Optional(Type.String({ description: "The requirement's worktree path, once created" })),
			reason: Type.Optional(Type.String({ description: `With status=blocked, why. ${REASON_HELP}` })),
			terminal: Type.Optional(Type.String({ description: "reason=permission: the terminal (agent name, e.g. w-<id>) waiting at the permission dialog" })),
			waitsOn: Type.Optional(Type.String({ description: "reason=dependency: the id of the requirement of this project it waits for" })),
			ticket: Type.Optional(Type.String({ description: "When creating: the ticket number the person gave (e.g. PROJ-123), for the branch feat/<ticket>-<id>" })),
			branch: Type.Optional(Type.String({ description: "When creating: the branch name the person asked for, exactly as given (default feat/<ticket->id). To change it later use req_branch" })),
		}),
		async execute(_id, params, _signal, _onUpdate, ctx) {
			if (role !== "owner" && role !== "solo") return text("只有專案負責人能更新需求。");
			if (!ID_RE.test(params.id)) return text(`需求 id 格式不對：${params.id}（小寫英數與 -，3 到 64 字）`);
			if (!(STATUSES as readonly string[]).includes(params.status)) return text(`狀態不對：${params.status}。可用：${STATUSES.join(", ")}`);
			const status = params.status as Status;
			if (status === "killed") return text("殺掉是使用者的決定。請用 status=blocked 回報殺掉的理由，由總管請使用者決定。");
			const proj = await currentProject(ctx.cwd);
			const now = clock().toISOString();
			let r = readReq(proj.name, params.id);
			if (r && (params.branch?.trim() || params.ticket?.trim()) && (params.branch?.trim() || defaultBranch(r.id, params.ticket)) !== r.branch)
				return text(`需求 ${r.id} 已經建立，分支是 ${r.branch}。要改分支請用 req_branch。`);
			let branch = defaultBranch(params.id, params.ticket);
			if (!r) {
				if (!params.title) return text("建立新需求時要給 title。");
				branch = params.branch?.trim() || branch;
				const badBranch = newBranchProblem(branch, await baseBranches(proj.path), listReqs(proj.name).map((x) => x.branch));
				if (badBranch) return text(`需求沒有建立：${badBranch}`);
				r = {
					id: params.id,
					project: proj.name,
					projectPath: proj.path,
					title: params.title,
					status,
					branch,
					owner: process.env.HC_TERMINAL_ID,
					created: now,
					updated: now,
					prs: {},
					verified: {},
					history: [],
				};
			}
			if (r.type === "task") return text("這是無專案任務，請用 task_update。");
			// owner.maxActive: a requirement that is new or queued does not start while the project works on that many
			const limit = config().owner.maxActive;
			if (limit !== null && ACTIVE.has(status) && (!r.history.length || r.status === "queued")) {
				const busy = listReqs(proj.name).filter((x) => x.id !== r!.id && x.type !== "task" && ACTIVE.has(x.status));
				if (busy.length >= limit) {
					return text(
						`這個專案已經有 ${busy.length} 個需求在進行（${busy.map((x) => x.id).join("、")}），上限是 ${limit} 個（owner.maxActive）。沒有${r.history.length ? "更新" : "建立"}。先用 status=queued ${r.history.length ? "留在排隊" : "接下來排隊"}，等其中一個開了 PR、完成或卡住再開始。使用者要你現在就做的話，請他調高或拿掉上限。`,
					);
				}
			}
			let flowNote = "";
			if (!r.stage && !r.stages && isOpen(r)) {
				const f = await flowFor(r.worktree ?? proj.path, ctx);
				if ("error" in f) return text(f.error);
				pointTo(r, f.stages);
				flowNote = `\n這個需求的流程：\n${renderFlow(f.stages, r)}`;
				// a new requirement in a project with no settings file: the flow above is an assumption, say so
				if (!r.history.length && !f.project.file) {
					flowNote += `\n⚠ 這個專案還沒有設定檔（${join(proj.path, ".pi-task", "project.json")}），上面是假設的預設流程（staging → prod）。請先跟使用者確定專案設定（environments 或 flow、gate、branchFrom）再繼續；之後才改設定，要用 req_realign 把需求移到新流程。`;
				}
			} else if (status !== "done") {
				// the status is still recorded (blocked, a report...), but never without saying the flow moved
				const dir = r.worktree && existsSync(r.worktree) ? r.worktree : proj.path;
				const now = await loadProject(exec, dir);
				const off = now.error ? undefined : flowMismatch(r, now.config.flow);
				if (off) flowNote = `\n${off}`;
			}
			if ((status === "plan_review" || status === "implementing") && !r.spec) {
				return text("還沒有完成定義。請先用 req_define 寫下目標、護欄、驗收條件和檢查方式。");
			}
			if (!isOpen(r) && r.status !== "done") return text(`這個需求已經${STATUS_LABEL[r.status]}，不能再更新。`);
			if (status === "done") {
				const f = await flowFor(r.worktree ?? proj.path, ctx);
				if ("error" in f) return text(f.error);
				const off = flowMismatch(r, f.stages);
				if (off) return text(`還不能標記完成。${off}`);
				// acceptance (lib/acceptance.ts): open_pr asks for it; a flow with no PR asks here
				if (r.spec && !f.stages.some((s) => s.type === "pr")) {
					const required = acceptanceRequired((await loadProject(exec, r.projectPath ?? proj.path)).config.verify);
					const why = notAccepted(r, undefined, required);
					if (why) return text(`還不能標記完成：${why}`);
				}
				// a merge wait that is already satisfied finishes here
				for (const s of f.stages) {
					if (isStageDone(r, s)) continue;
					if (s.type !== "wait") break;
					const pr = r.prs[s.pr!];
					if (!pr) break;
					const st = await prState(r.worktree ?? proj.path, f.project.config.provider, pr.url, ctx);
					if ("error" in st) return text(`還不能標記完成：查不到 ${pr.url} 的狀態。${st.error}`);
					const state = st.state;
					if (state !== "MERGED") return text(`還不能標記完成：${pr.url} 的狀態是 ${state}，要 merge 之後才算完成。`);
					pr.merged = clock().toISOString();
					completeStage(r, f.stages, s, role, "PR 已 merge");
				}
				const left = f.stages.filter((s) => !isStageDone(r, s));
				if (left.length) {
					writeReq(r);
					return text(`還不能標記完成，還有這些關卡：\n${left.map((s) => `- ${s.type === "pr" ? `${s.name} 的 PR 還沒開` : stageName(s)}`).join("\n")}`);
				}
			}
			// why it is blocked (lib/blocked.ts); writeReq drops it once the requirement moves on
			const why = status === "blocked" ? blockFor(r, params) : undefined;
			if (why && "error" in why) return text(why.error);
			if (why) r.blocked = why.blocked;
			if (params.title) r.title = params.title;
			if (params.worktree) r.worktree = absPath(ctx.cwd, params.worktree);
			// work going back after a PR was opened, or after done, is the slop signal
			const back: Status[] = ["planning", "implementing", "verifying"];
			if ((r.status === "in_pr" || r.status === "done") && back.includes(status)) r.rework = (r.rework ?? 0) + 1;
			r.status = status;
			// whoever works on it now is its owner (a new owner took over): reports for the owner go to it
			claimOwner(r, false);
			r.updated = now;
			r.history.push({ ts: now, status, note: params.note, by: role });
			// the commands the person is shown now are the ones the plan can approve (r.planReview)
			let cmds = "";
			if (status === "plan_review" && config().confirm.gateCmdsWithPlan) {
				const project = await loadProject(exec, r.worktree ?? proj.path);
				if (!project.error) {
					cmds = planCommandsText(project, r);
					const h = planHashes(project, r.spec?.checks ?? []);
					r.planReview = { at: now, ...(h.gate ? { gate: h.gate } : {}), ...(h.checks ? { checks: h.checks } : {}), ...(h.full ? { full: h.full } : {}) };
				}
			}
			writeReq(r);
			appendLedger({ type: "req", project: r.project, id: r.id, status: r.status });
			// only progress (planning, implementing, verifying, waiting for another requirement): the dispatcher is not
			// woken for it (lib/progress.ts)
			const quiet = progressOnly(r.status, r.blocked?.reason);
			const sent = reportToDispatcher(pi, `[${r.project}] ${r.id}「${r.title}」：${statusText(r)}。${params.note}${cmds}${worktreeNote(r)}`, { quiet });
			// requirements that waited on this one (lib/blocked.ts): their owner is this one
			const freed = releaseWaiters(r, role, exec, true);
			return text(`已更新 ${r.project}/${r.id} → ${statusText(r)}。${sent}${flowNote}${freed ? `\n${freed}` : ""}`);
		},
	});

	// owner_reply ------------------------------------------------------------------------
	// A question about the project (what it needs, how something works, what a change would take) is answered
	// by its owner, who knows it, not looked into by the dispatcher: no requirement, nothing on the board.
	pi.registerTool({
		name: "owner_reply",
		label: "Answer the dispatcher",
		description:
			"Answer a question the dispatcher passed on about this project (what it needs, how something works, what a change would take), after looking into it yourself. No requirement is created and nothing changes on the board. If the answer is that work is needed, say so and propose it; open a requirement with req_update only when the person asks for the work.",
		parameters: Type.Object({
			text: Type.String({ description: "The answer, complete: what you found, where (files), and what you suggest" }),
		}),
		async execute(_id, params, _signal, _onUpdate, ctx) {
			if (role !== "owner" && role !== "solo") return text("只有專案負責人用 owner_reply 回答總管。");
			const answer = params.text.trim();
			if (!answer) return text("回答是空的。");
			const proj = await currentProject(ctx.cwd);
			appendLedger({ type: "answer", project: proj.name });
			const sent = reportToDispatcher(pi, `[${proj.name}] 負責人的回答：\n${answer}`);
			return text(`已把回答交給總管。${sent}`);
		},
	});

	// req_define ---------------------------------------------------------------------
	pi.registerTool({
		name: "req_define",
		label: "Requirement contract",
		description:
			"Write the requirement's contract before any code: goal, guardrails, definition of done, checks (shell commands that prove it, run by run_gate and open_pr after the person approves them), and the real constraints if it had to ship tomorrow. For an uncertain idea use kind=experiment with a metric, a kill date and a blast radius. Also writes .pi-task/req/<id>/REQ.md for the worker. Call again to change it; changes are reported.",
		parameters: Type.Object({
			id: Type.String({ description: "Requirement id" }),
			kind: Type.Optional(Type.String({ description: "feature (default) or experiment" })),
			goal: Type.String({ description: "The outcome, in one or two sentences. Not the steps." }),
			guardrails: Type.Array(Type.String(), { description: "What must not change or break: files out of scope, APIs to keep, data never to touch" }),
			done: Type.Array(Type.String(), { description: "Definition of done: concrete, checkable statements" }),
			checks: Type.Array(Type.String(), {
				description: "Shell commands, run in the worktree, that prove the definition of done (e.g. a specific test file). Empty only if nothing can be automated; say why in constraints.",
			}),
			constraints: Type.Array(Type.String(), {
				description: "If this had to ship tomorrow: real constraints (security review, client sign-off, data migration window), each marked real / assumed / missing-verification",
			}),
			metric: Type.Optional(Type.String({ description: "experiment: the number that decides keep or kill" })),
			killBy: Type.Optional(Type.String({ description: "experiment: decide by this date, YYYY-MM-DD" })),
			scope: Type.Optional(Type.String({ description: "experiment: blast radius, who can see it (flag, % of users, internal only)" })),
		}),
		async execute(_id, params, _signal, _onUpdate, ctx) {
			if (role !== "owner" && role !== "solo") return text("只有專案負責人能定義需求。");
			const proj = await currentProject(ctx.cwd);
			const r = readReq(proj.name, params.id);
			if (!r) return text(`找不到需求 ${proj.name}/${params.id}，請先用 req_update 建立。`);
			if (!isOpen(r)) return text(`這個需求已經${STATUS_LABEL[r.status]}。`);
			const kind = params.kind === "experiment" ? "experiment" : "feature";
			const clean = (a: string[]) => a.map((x) => x.trim()).filter(Boolean);
			const done = clean(params.done);
			if (!done.length) return text("完成定義至少要有一條可以檢查的條件。");
			if (kind === "experiment") {
				if (!params.metric?.trim()) return text("實驗要寫清楚用哪個指標決定留或殺（metric）。");
				if (!params.scope?.trim()) return text("實驗要限制影響範圍（scope），例如 feature flag、內部使用者、5% 流量。");
				if (!params.killBy || !/^\d{4}-\d{2}-\d{2}$/.test(params.killBy) || Number.isNaN(Date.parse(params.killBy))) {
					return text("實驗要有殺掉日期（killBy，YYYY-MM-DD）。");
				}
				if (Date.parse(`${params.killBy}T23:59:59`) < clock().getTime()) return text("殺掉日期不能在過去。");
			}
			const before = r.spec;
			r.spec = {
				kind,
				goal: params.goal.trim(),
				guardrails: clean(params.guardrails),
				done,
				checks: clean(params.checks),
				constraints: clean(params.constraints),
				...(kind === "experiment" ? { metric: params.metric!.trim(), killBy: params.killBy!, scope: params.scope!.trim() } : {}),
			};
			const now = clock().toISOString();
			r.updated = now;
			const changed = before ? "修改了完成定義" : "寫下完成定義";
			r.history.push({ ts: now, status: r.status, note: changed, by: role });
			claimOwner(r, false);
			writeReq(r);
			await excludeTaskDir(proj.path);
			const reqMd = join(proj.path, ".pi-task", "req", r.id, "REQ.md");
			mkdirSync(dirname(reqMd), { recursive: true });
			writeFileSync(reqMd, renderReqMd(r));
			appendLedger({ type: "req-define", project: r.project, id: r.id, kind, checks: r.spec.checks.length });
			let sent = "";
			if (before && ["implementing", "verifying", "in_pr"].includes(r.status)) {
				sent = reportToDispatcher(pi, `[${r.project}] ${r.id}「${r.title}」：實作開始後${changed}。新的驗收條件：${done.join("；")}`);
			}
			const n = r.spec.checks.length;
			const approval = !config().confirm.gateCmdsWithPlan
				? `${n} 個檢查指令第一次執行時會請使用者核准。`
				: r.plan
					? `${n} 個檢查指令：計畫已經核准，跟當時不同的指令第一次執行時會再請使用者核准。`
					: r.planReview && r.status === "plan_review"
						? `${n} 個檢查指令：計畫回報之後才改的指令，使用者還沒看過。請再用 req_update（status=plan_review）回報；不然核准計畫時會跳確認視窗重新問。`
						: `${n} 個檢查指令會在 req_update（status=plan_review）回報時列給使用者看，核准計畫時一起核准（沒有列出來、或之後改過的，會再問）。`;
			return text(`已${changed}：${reqMd}${n ? `\n${approval}` : "\n沒有自動檢查：驗證只能靠 review 與人工確認。"}${sent ? `\n${sent}` : ""}`);
		},
	});

	// req_worktree -------------------------------------------------------------------
	pi.registerTool({
		name: "req_worktree",
		label: "Requirement worktree",
		description:
			"Create the requirement's git worktree (on the requirement's branch, by default feat/<id>, from the project's branchFrom) in herdr's worktree folder, so it also shows in Herdr App under the repo. Records it on the board. Returns the path; start the worker there. Safe to call again: returns the existing worktree.",
		parameters: Type.Object({ id: Type.String({ description: "Requirement id (create it with req_update first)" }) }),
		async execute(_id, params, signal, _onUpdate, ctx) {
			if (role !== "owner" && role !== "solo") return text("只有專案負責人能建立需求的 worktree。");
			const proj = await currentProject(ctx.cwd);
			const r = readReq(proj.name, params.id);
			if (!r) return text(`找不到需求 ${proj.name}/${params.id}，請先用 req_update 建立。`);
			if (r.worktree && existsSync(r.worktree)) return text(`worktree 已經存在：${r.worktree}（分支 ${r.branch}）`);

			const f = await flowFor(proj.path, ctx);
			if ("error" in f) return text(f.error);
			const off = flowMismatch(r, f.stages);
			if (off) return text(off);
			const project = f.project;
			const impl = f.stages.find((s) => s.type === "implement");
			const wait = impl && blockedBy(r, f.stages, impl);
			if (wait) return text(`還不能開始實作：${wait}`);
			const from = project.config.branchFrom;
			const path = join(herdrWorktreesRoot(), basename(proj.path), herdrBranchSlug(r.branch));
			// Engine mode: pi runs in the sandbox, where `git worktree add` cannot write .git/worktrees/<name>
			// (commondir, gitdir) nor the worktrees folder, and the hook cannot go in .git/hooks: the worktree is
			// made outside first (atrium, or the person), and taken here once it is there on the right branch.
			const there = engineMode() && existsSync(path) ? checkoutOf(path) : undefined;
			if (there && !there.main && there.branch === r.branch && realPath(there.mainTop ?? "") === realPath(proj.path)) {
				const now = clock().toISOString();
				r.worktree = path;
				r.updated = now;
				r.history.push({ ts: now, status: r.status, note: `worktree：${path}（${r.branch}，沙箱外建好）`, by: role });
				claimOwner(r, false);
				writeReq(r);
				appendLedger({ type: "worktree", project: r.project, id: r.id, path, from: "outside" });
				return text(`已記下沙箱外建好的 worktree：${path}\n分支：${r.branch}`);
			}
			if (existsSync(path)) return text(`${path} 已經存在但不是這個需求記錄的 worktree，請使用者確認後再處理。`);

			const fetched = await exec("git", ["-C", proj.path, "fetch", "origin", from], { timeout: 120_000 });
			const start = fetched.code === 0 ? `origin/${from}` : from;
			const hasBranch = (await exec("git", ["-C", proj.path, "show-ref", "--verify", "--quiet", `refs/heads/${r.branch}`])).code === 0;
			mkdirSync(dirname(path), { recursive: true });
			const add = hasBranch
				? ["-C", proj.path, "worktree", "add", path, r.branch]
				: ["-C", proj.path, "worktree", "add", "--no-track", "-b", r.branch, path, start];
			const res = await exec("git", add, { timeout: 600_000 });
			if (res.code !== 0) {
				if (engineMode()) {
					return text(
						`引擎模式：沙箱裡建不了 worktree（git 要寫 .git/worktrees/ 和沙箱外的 worktree 資料夾）。請 atrium 或使用者在沙箱外先建好：\n` +
							`git -C ${proj.path} worktree add --no-track -b ${r.branch} ${path} ${start}\n建好後再呼叫 req_worktree，會記到看板。\n（git 的訊息：${(res.stderr || res.stdout).trim()}）`,
					);
				}
				return text(`git worktree add 失敗：${res.stdout}`);
			}

			await excludeTaskDir(proj.path);
			// the second line behind permission-gate: no commits on the main checkout's default branch
			const hook = installMainGuard(proj.path, [from]);
			appendLedger({ type: "main-guard", project: r.project, ok: hook.ok, message: hook.message });
			// gitignored files the project's tests need (.env…): put in place here, so no agent copies them by hand
			const files = project.config.worktreeFiles;
			const shared = files ? shareIgnoredFiles(proj.path, path, files) : undefined;
			if (shared) appendLedger({ type: "worktree-files", project: r.project, id: r.id, ...shared });
			const sharedLine = shared ? describeShared(shared) : "";

			const now = clock().toISOString();
			r.worktree = path;
			r.updated = now;
			r.history.push({ ts: now, status: r.status, note: `worktree：${path}（${r.branch}，從 ${start}）`, by: role });
			claimOwner(r, false);
			writeReq(r);
			appendLedger({ type: "worktree", project: r.project, id: r.id, path, from: start });

			// herdr.worktreeSpace "auto": show it in Herdr App: an unnamed space nests under its repo (best effort).
			// Waited for until herdr-app ends (or the call is aborted), not a fixed time: on a busy Mac its start alone
			// can take longer than any fixed limit, and a space made after we stopped waiting would go unreported. The
			// worktree is on the board already, whatever happens here. "click" (the default): no space until the
			// person clicks the requirement in the atrium layout's Agents tree, or opens one in Herdr App.
			let space = `\n沒有自動開 Herdr App 的 space：要看時在 Agents 樹點這個需求，或在 Herdr App 開（herdr-app do space.new --folder ${path}）`;
			if (config().herdr.worktreeSpace === "auto" && process.env.HC_TERMINAL_ID) {
				const s = await exec("herdr-app", ["do", "space.new", "--folder", path], signal ? { signal } : {}).catch(() => undefined);
				space = s && s.code === 0 && !s.killed ? "，已在 Herdr App 開好 space" : "";
			}
			return text(`已建立 worktree：${path}\n分支：${r.branch}（從 ${start}）${space}\n${hook.message}${sharedLine ? `\n${sharedLine}` : ""}`);
		},
	});

	// req_branch ---------------------------------------------------------------------
	pi.registerTool({
		name: "req_branch",
		label: "Requirement branch",
		description:
			"Change a requirement's branch name when the person asks: branch is used exactly as they gave it; with only ticket it becomes feat/<ticket>-<id>. Renames the local branch too (its worktree follows). Refused once a PR was opened from the branch (the PR is tied to it), or when the name is an environment's base, another requirement's, or not a valid git branch name.",
		parameters: Type.Object({
			id: Type.String({ description: "Requirement id" }),
			branch: Type.Optional(Type.String({ description: "The new branch name, exactly as the person said it" })),
			ticket: Type.Optional(Type.String({ description: "Or only the ticket number: the branch becomes feat/<ticket>-<id>" })),
		}),
		async execute(_id, params, _signal, _onUpdate, ctx) {
			if (role !== "owner" && role !== "solo") return text("只有專案負責人能改需求的分支。");
			const proj = await currentProject(ctx.cwd);
			const r = readReq(proj.name, params.id);
			if (!r) return text(`找不到需求 ${proj.name}/${params.id}。`);
			if (!isOpen(r)) return text(`需求 ${r.id} 已經結束（${r.status}），不改分支。`);
			const wanted = params.branch?.trim() || (params.ticket?.trim() ? defaultBranch(r.id, params.ticket) : "");
			if (!wanted) return text("要給 branch（使用者要的名字）或 ticket。");
			const others = listReqs(proj.name).filter((x) => x.id !== r.id).map((x) => x.branch);
			const problem = renameProblem(r, wanted, await baseBranches(proj.path), others);
			if (problem) return text(`沒有改：${problem}`);
			const old = r.branch;
			const has = async (ref: string) => (await exec("git", ["-C", proj.path, "show-ref", "--verify", "--quiet", ref])).code === 0;
			if (await has(`refs/heads/${wanted}`)) return text(`沒有改：repo 裡已經有 ${wanted} 這條分支，請使用者確認那是什麼。`);
			let renamed = false;
			if (await has(`refs/heads/${old}`)) {
				// the worktree on it follows: git moves its HEAD with the branch
				const res = await exec("git", ["-C", proj.path, "branch", "-m", old, wanted]);
				if (res.code !== 0) {
					const outside = engineMode() ? `\n引擎模式：沙箱裡改不了 .git。請 atrium 或使用者在沙箱外執行：git -C ${proj.path} branch -m ${old} ${wanted}，再呼叫一次 req_branch。` : "";
					return text(`git branch -m 失敗，看板沒有改：${(res.stderr || res.stdout).trim()}${outside}`);
				}
				renamed = true;
			}
			const pushed = await has(`refs/remotes/origin/${old}`);
			const now = clock().toISOString();
			r.branch = wanted;
			r.updated = now;
			r.history.push({ ts: now, status: r.status, note: `分支：${old} → ${wanted}`, by: role });
			writeReq(r);
			appendLedger({ type: "req-branch", project: r.project, id: r.id, from: old, to: wanted, renamed });
			return text(
				`需求 ${r.id} 的分支：${old} → ${wanted}${renamed ? "（本機分支已改名，worktree 跟著改）" : "（本機還沒有這條分支，建 worktree 時會用新名字）"}` +
					(pushed ? `\n舊分支 ${old} 已經推到遠端：遠端那條不會自動刪，請告訴使用者。` : ""),
			);
		},
	});

	// open_pr ----------------------------------------------------------------------
	pi.registerTool({
		name: "open_pr",
		label: "Open PR",
		description:
			"Open the pull request of a requirement for one environment (e.g. staging, then prod). Checks: a definition of done exists, environments in order (the previous one must be verified by the person), not too many PRs already waiting for the person, no uncommitted changes, PR size within the project limit, the project gate and the requirement's checks pass (recorded as evidence). Then the person approves (once the plan is approved, a PR before the flow's last one opens without asking; the last, prod, one always asks), and it pushes the branch and opens the PR on the project's platform (GitHub, GitLab, Bitbucket, or the project's own provider). If the PR is too large, split the requirement instead. When the PR is open already and the branch has new commits (accepted again at this commit), call it again to update the PR: same checks and approval, then it pushes the checked commit to the requirement's branch only (other open PRs on that branch move too, so the strictest approval of them applies); not when the PR is merged or closed, or already up to date. Prefer updating the branch with a merge: after a rebase it asks the person again in a dialog of its own that lists the commits it rewrites, and pushes with --force-with-lease only if they agree.",
		parameters: Type.Object({
			id: Type.String({ description: "Requirement id" }),
			env: Type.String({ description: "Environment name from the project settings, e.g. staging or prod" }),
			title: Type.String({ description: "PR title (the environment tag is added for you)" }),
			body: Type.String({ description: "PR body: what changed, how it was verified, risks" }),
		}),
		async execute(_id, params, signal, _onUpdate, ctx) {
			if (role !== "owner" && role !== "solo") return text("只有專案負責人能開 PR。");
			const proj = await currentProject(ctx.cwd);
			const r = readReq(proj.name, params.id);
			if (!r) return text(`找不到需求 ${proj.name}/${params.id}，請先用 req_update 建立。`);
			if (!r.worktree || !existsSync(r.worktree)) return text("這個需求還沒有 worktree，請先用 req_worktree 建立。");
			if (!r.spec) return text("這個需求沒有完成定義，不能開 PR。請先用 req_define。");
			const wt = r.worktree;
			const f = await flowFor(wt, ctx);
			if ("error" in f) return text(f.error);
			const off = flowMismatch(r, f.stages);
			if (off) return text(off);
			const project = f.project;
			const envs = project.config.environments;
			const stage = f.stages.find((s) => s.type === "pr" && s.name === params.env);
			if (!stage) return text(`這個專案的流程沒有 ${params.env} 這個環境的 PR。可用：${envs.map((e) => e.name).join("、") || "（流程裡沒有 PR）"}`);
			const env = { name: stage.name!, base: stage.base! };
			// the PR is open already: an update (lib/pr-update.ts), same checks, no queue limit (it is no new PR)
			const existing = r.prs[env.name];
			const others = listReqs(r.project).filter((x) => x.id !== r.id).map((x) => x.branch);
			const badTarget = pushTargetProblem(r.branch, [project.config.branchFrom, ...f.stages.flatMap((s) => (s.base ? [s.base] : []))], others);
			if (badTarget) return text(badTarget);
			const wait = existing ? undefined : blockedBy(r, f.stages, stage);
			if (wait) return text(`還不能開 ${env.name} PR：${wait}`);

			// Backpressure: verification is the bottleneck. No limit by default (the person is reminded of the
			// count instead); a limit the person set (atrium.json or PI_ATRIUM_MAX_AWAITING) still stops new PRs.
			const limitWaiting = config().backpressure.maxAwaiting;
			const waiting = listReqs().filter((x) => !(x.project === r.project && x.id === r.id) && awaitingPerson(x).length > 0);
			if (!existing && limitWaiting !== null && waiting.length >= limitWaiting) {
				const list = waiting.map((x) => `${x.project}/${x.id}（${awaitingPerson(x).join("、")}）`).join("、");
				reportToDispatcher(
					pi,
					`[${r.project}] ${r.id}「${r.title}」準備好開 ${env.name} PR，但已經有 ${waiting.length} 個 PR 在等你驗證（上限 ${limitWaiting}）：${list}。請先驗證、要求修改或殺掉其中幾個。`,
				);
				return text(
					`驗證佇列已滿：已有 ${waiting.length} 個 PR 在等使用者驗證（上限 ${limitWaiting}），先不開新的。已通知總管。等有空位再呼叫 open_pr；這段期間可以處理其他需求的規劃或實作。`,
				);
			}

			const dirty = await exec("git", ["-C", wt, "status", "--porcelain", "--untracked-files=no"], { timeout: 10_000 });
			if (dirty.stdout.trim()) return text(`worktree 有未 commit 的變更，請先讓 worker commit：\n${dirty.stdout.trim()}`);
			// acceptance: the verifier's pass at this commit. The setting comes from the main checkout, so a branch
			// cannot turn its own acceptance off.
			const verifySetting = (await loadProject(exec, r.projectPath ?? proj.path)).config.verify ?? DEFAULT_VERIFY;
			const headNow = (await exec("git", ["-C", wt, "rev-parse", "HEAD"], { timeout: 10_000 })).stdout.trim();
			const unaccepted = notAccepted(r, headNow, acceptanceRequired(verifySetting));
			if (unaccepted) return text(`還不能開 ${env.name} PR：${unaccepted}`);
			const provider = await resolveProvider(exec, wt, project.config.provider);
			if ("error" in provider) return text(provider.error);
			// an update: the other open PRs on this branch move with the push, the strictest rule of them all applies
			const shared = existing ? await sharedPrs(r, env.name, wt, project.config.provider, ctx) : [];
			const prodShared = shared.some((s) => !f.stages.some((x) => x.type === "pr" && x.name === s.env && !isProdPr(f.stages, x)));
			let remote: RemoteState | undefined;
			if (existing) {
				const st = await prState(wt, project.config.provider, existing.url, ctx);
				if ("error" in st) return text(`查不到 ${env.name} PR 的狀態，不推：${st.error}`);
				if (st.state !== "OPEN") return text(`${env.name} PR 已經${st.state === "MERGED" ? " merge" : `不是開著的（${st.state || "不明"}）`}：${existing.url}，不推。`);
				remote = await remoteState(exec, wt, r.branch, headNow);
				if (remote.kind === "error") return text(`不推：${remote.message}`);
				if (remote.kind === "same") return text(`${env.name} PR 已是最新（${headNow.slice(0, 12)}），不用推。`);
			}

			const fetch = await exec("git", ["-C", wt, "fetch", "origin", env.base], { timeout: 120_000 });
			if (fetch.code !== 0) return text(`git fetch origin ${env.base} 失敗：${fetch.stdout}`);
			const numstat = await exec("git", ["-C", wt, "diff", "--numstat", `origin/${env.base}...HEAD`], { timeout: 30_000 });
			if (numstat.code !== 0) return text(`算不出 diff：${numstat.stdout}`);
			const size = measure(numstat.stdout, project.config.prLimit.exclude, project.config.prLimit.countTests);
			const limit = {
				...project.config.prLimit,
				...(stage.maxLines ? { maxLines: stage.maxLines } : {}),
				...(stage.maxFiles ? { maxFiles: stage.maxFiles } : {}),
			};
			if (size.files + size.tests === 0) return text(`跟 origin/${env.base} 比沒有任何變更，不需要開 PR。`);
			if (size.lines > limit.maxLines || size.files > limit.maxFiles) {
				appendLedger({ type: "pr-too-large", project: r.project, id: r.id, env: env.name, ...size });
				return text(
					`PR 太大，不開：${size.lines} 行 / ${size.files} 個檔案（上限 ${limit.maxLines} 行 / ${limit.maxFiles} 個檔案，不計 ${size.excluded} 個排除檔${limit.countTests ? "" : `和 ${size.tests} 個測試檔`}）。\n請把需求拆成幾個可以獨立上線的小需求（各自的 req 分支與 worktree），用 req_update 回報拆分提案（status=blocked），等使用者決定。`,
				);
			}

			const gate = await runGate(pi, wt, ctx, signal, { key: `req:${r.project}/${r.id}`, commands: r.spec.checks, plan: r.plan });
			recordEvidence(r, wt, gate);
			if (!gate.pass) return text(`檢查沒過，不${existing ? "推" : "開 PR"}：\n${gate.report}`);
			if (gate.commit !== headNow) return text(`閘門跑的 commit（${gate.commit.slice(0, 12)}）不是驗收的 ${headNow.slice(0, 12)}，worktree 在檢查中被改過，不推。`);
			// the project's full gate (gate.full), when it has one: only here, once the quick gate has passed
			const full = await runFullGate(pi, wt, ctx, signal, { key: `req:${r.project}/${r.id}`, plan: r.plan });
			if (!full.pass) return text(`完整閘門沒過，不${existing ? "推" : "開 PR"}：\n${full.report}`);
			if (full.configured && full.commit !== headNow) return text(`完整閘門跑的 commit（${full.commit.slice(0, 12)}）不是驗收的 ${headNow.slice(0, 12)}，worktree 在檢查中被改過，不推。`);

			const title = `[${env.name}] ${params.title}`;
			// What the branch did to the tests (lib/test-changes.ts): shown in the dialog and the PR, and a branch
			// that may have weakened them is always asked about, even where a staging PR opens without asking.
			const tests = testChangesIn(wt, `origin/${env.base}`);
			const weakened = !!tests && testsWeakened(tests);
			// confirm.autoStagingPr: the plan is approved and this is not the last (prod) PR: no dialog
			const c12 = gate.commit.slice(0, 12);
			const asked = await confirmReq(
				ctx,
				"open_pr",
				r,
				`${existing ? "更新" : "開"} ${env.name} PR：${r.project} ${r.branch} → ${env.base}（${provider.name}）`,
				`${existing && remote && remote.kind !== "error" ? `${existing.url}\n遠端 ${remote.remote.slice(0, 12)} → ${c12}${remote.kind === "rewrite" ? "（會改寫已推的歷史，之後另外確認）" : ""}\n` : ""}${shared.length ? `${sharedText(shared).slice(1)}\n` : ""}${title}\n+${size.added} / -${size.deleted}，${size.files} 個檔案（上限 ${limit.maxLines} 行 / ${limit.maxFiles} 檔）\n閘門：通過${
					gate.reqChecks ? `　需求檢查：${gate.reqChecks.passed}/${gate.reqChecks.total}` : "　（沒有自動化的需求檢查）"
				}${r.acceptance?.verdict === "pass" ? `\n驗收：通過（${r.acceptance.items.length} 條，第 ${r.acceptance.round} 輪）` : ""}${testNote(tests) ? `\n${testNote(tests)}` : ""}\n\n完成定義：\n${r.spec.done.map((d) => `- ${d}`).join("\n")}\n\n${params.body.split("\n").slice(0, 15).join("\n")}`,
				config().confirm.autoStagingPr && !!r.plan && !isProdPr(f.stages, stage) && !prodShared && !weakened ? POLICY.autoStagingPr : undefined,
			);
			const auto = asked.policy !== undefined;
			const upd = existing ? { update: true } : {};
			if (auto) autoApproved({ type: "pr-approval", project: r.project, id: r.id, env: env.name, plan: r.plan!.at, ...upd }, POLICY.autoStagingPr);
			else {
				if (!asked.shown) return text(`${noAskWhy()}，無法請使用者核准 push ${existing ? "更新" : "與開"} PR。`);
				appendLedger({ type: "pr-approval", project: r.project, id: r.id, env: env.name, decision: asked.ok ? "approved" : "denied", ...upd });
				if (!asked.ok) return text(`使用者沒有核准${existing ? "更新" : "開"} PR。`);
			}
			if (existing && remote) return text(await pushUpdate(ctx, r, env.name, existing, remote, gate.commit, size, shared));

			const moved = await movedSince(wt, gate.commit);
			if (moved) return text(moved);
			// the host's push: in engine mode the agents' git cannot push (lib/engine-git.ts), this one can
			const pushCmd = hostGit(pushArgs(wt, r.branch, gate.commit));
			const push = await exec(pushCmd.command, pushCmd.args, { timeout: 120_000 });
			if (push.code !== 0) return text(`push 失敗：${push.stdout}`);
			const created = await callProvider<{ url?: unknown }>(
				provider,
				"create_pr",
				{ dir: wt, base: env.base, head: r.branch, title, body: `${params.body}\n\n${prFooter(r, env.name, gate.commit, gate.reqChecks, footerSection(r, verifySetting.required) + testFooter(tests))}` },
				ctx,
			);
			const url = created.ok && typeof created.data.url === "string" ? created.data.url : "";
			if (!/^https?:\/\//.test(url)) return text(`分支已 push，但開 PR 失敗：${created.ok ? `沒有拿到網址：${JSON.stringify(created.data)}` : created.error}`);

			const now = clock().toISOString();
			r.prs[env.name] = { url, base: env.base, opened: now, lines: size.lines, files: size.files, commit: gate.commit };
			r.status = "in_pr";
			r.updated = now;
			const also = moveShared(r, shared, gate.commit, now);
			r.history.push({ ts: now, status: "in_pr", note: `${env.name} PR：${url}${also}`, by: role });
			const next = completeStage(r, f.stages, stage, role, url);
			claimOwner(r, false);
			writeReq(r);
			const overBudget = interruptCheck(r, env.name, size.lines);
			const reminder = awaitingReminder(listReqs(), config().backpressure.remindAt);
			const sent = reportToDispatcher(
				pi,
				`[${r.project}] ${r.id}「${r.title}」：${auto ? `已自動開 ${env.name} PR（計畫已核准，沒有再問你）` : `${env.name} PR 已開`} ${url}（+${size.added}/-${size.deleted}，${size.files} 檔）${also}。${nextStep(f.stages, next)}${reminder ? `${reminder}。` : ""}${worktreeNote(r)}`,
			);
			return text(`${auto ? `已自動開 ${env.name} PR（計畫已核准，政策 ${POLICY.autoStagingPr}）` : `已開 ${env.name} PR`}：${url}${also}。${sent}${next ? `\n下一個關卡：${stageName(next)}` : ""}${reminder ? `\n${reminder}` : ""}${overBudget}`);
		},
	});

	// req_verify -------------------------------------------------------------------
	pi.registerTool({
		name: "req_verify",
		label: "Verify environment",
		description:
			"Record that the person verified a requirement in an environment (e.g. staging); this unlocks the next environment's PR. When the next PR is the last (prod) one, it also asks the person to confirm in a dialog. Never call it on an agent's word, only when the person says so.",
		parameters: Type.Object({
			project: Type.String({ description: "Project name" }),
			id: Type.String({ description: "Requirement id" }),
			env: Type.String({ description: "Environment that was verified, e.g. staging" }),
		}),
		async execute(_id, params, _signal, _onUpdate, ctx) {
			if (role !== "dispatcher" && role !== "solo") return text("只有總管能記錄驗證結果。");
			const r = readReq(params.project, params.id);
			if (!r) return text(`找不到需求 ${params.project}/${params.id}`);
			if (!r.prs[params.env]) return text(`${params.env} 的 PR 還沒開，不能標記驗證通過。`);
			const f = await flowFor(r.worktree ?? r.projectPath, ctx);
			if ("error" in f) return text(f.error);
			const off = flowMismatch(r, f.stages);
			if (off) return text(off);
			const stage = f.stages.find((s) => s.type === "verify" && s.env === params.env);
			if (!stage) return text(`這個專案的流程裡沒有「驗證 ${params.env}」這個關卡，不需要記錄。`);
			if (isStageDone(r, stage)) return text(`${params.env} 已經記錄過驗證通過。`);
			const wait = blockedBy(r, f.stages, stage);
			if (wait) return text(`還不能記錄 ${params.env} 驗證：${wait}`);
			// confirm.doubleConfirm: the person's word is enough, except on the step into prod
			const asked = await confirmReq(
				ctx,
				"verify_env",
				r,
				`確認 ${params.env} 驗證通過？`,
				`${r.project} / ${r.id}\n${r.title}\n${r.prs[params.env]!.url}`,
				secondConfirm(f.stages, stage) ? undefined : POLICY.singleConfirm,
			);
			const twice = asked.policy === undefined;
			if (twice) {
				if (!asked.shown) return text(`${noAskWhy()}，無法請使用者確認。`);
				appendLedger({ type: "verify", project: r.project, id: r.id, env: params.env, decision: asked.ok ? "approved" : "denied" });
				if (!asked.ok) return text("使用者沒有確認。");
			} else autoApproved({ type: "verify", project: r.project, id: r.id, env: params.env }, POLICY.singleConfirm);
			const now = clock().toISOString();
			r.verified[params.env] = now;
			r.updated = now;
			r.history.push({
				ts: now,
				status: r.status,
				note: twice ? `使用者確認 ${params.env} 驗證通過` : `總管轉達使用者確認 ${params.env} 驗證通過（政策 ${POLICY.singleConfirm}，沒有再跳確認視窗）`,
				by: role,
			});
			const next = completeStage(r, f.stages, stage, role);
			writeReq(r);
			const sent = hcSend(
				pi,
				ownerOf(r.project),
				`使用者已確認 ${r.id} 在 ${params.env} 驗證通過。${next ? `下一個關卡：${stageName(next)}。` : "所有關卡都完成了，請用 req_update 標記完成。"}`,
			);
			return text(`已記錄 ${r.project}/${r.id} 的 ${params.env} 驗證通過。${sent}`);
		},
	});

	// req_kill ---------------------------------------------------------------------
	pi.registerTool({
		name: "req_kill",
		label: "Kill requirement",
		description:
			"Kill a requirement or an experiment, with the reason. Killing on time is healthy: it is how cheap building stays cheap to maintain. Asks the person to confirm; never call it on an agent's word. The owner is told to close its PRs and clean up.",
		parameters: Type.Object({
			project: Type.String({ description: "Project name" }),
			id: Type.String({ description: "Requirement id" }),
			reason: Type.String({ description: "Why, in one line (e.g. metric missed, superseded, too costly to maintain)" }),
		}),
		async execute(_id, params, _signal, _onUpdate, ctx) {
			if (role !== "dispatcher" && role !== "solo") return text("只有總管能殺掉需求（由使用者決定）。");
			const r = readReq(params.project, params.id);
			if (!r) return text(`找不到需求 ${params.project}/${params.id}`);
			if (!isOpen(r)) return text(`這個需求已經${STATUS_LABEL[r.status]}。`);
			const { title, detail } = killConfirm(r, params.reason);
			const { ok, shown, ended } = await confirmReq(ctx, "kill", r, title, detail);
			if (!shown && !ended) return text(`${noAskWhy()}，無法請使用者確認。`);
			if (ended) return text(ended === "cancelled" ? "已取消，沒有殺掉。" : "這個確認已經撤回或回答來源不明，沒有殺掉。");
			recordKillDecision(r, params.reason, ok);
			if (!ok) return text("使用者沒有確認殺掉。");
			const sent = applyKill(r, params.reason, role, (to, msg) => hcSend(pi, to, msg));
			const freed = releaseWaiters(r, role, exec);
			return text(`已殺掉 ${r.project}/${r.id}。${sent}${freed ? `\n${freed}` : ""}`);
		},
	});

	// stage_done -------------------------------------------------------------------
	pi.registerTool({
		name: "stage_done",
		label: "Finish stage",
		description:
			"Finish the requirement's current flow stage when it is yours: implement (the work is done and committed), gate (runs the project gate and the requirement's checks; passes only if they pass), hook (pi-atrium runs the project's command in the worktree), wait (checks the condition, e.g. the PR is merged). PR stages use open_pr; approve and verify stages are the person's, through the dispatcher. The board shows the flow; ask for it with board.",
		parameters: Type.Object({
			id: Type.String({ description: "Requirement id" }),
			note: Type.Optional(Type.String({ description: "One line for the record, e.g. what was implemented" })),
		}),
		async execute(_id, params, signal, _onUpdate, ctx) {
			if (role !== "owner" && role !== "solo") return text("只有專案負責人能完成關卡。");
			const proj = await currentProject(ctx.cwd);
			const r = readReq(proj.name, params.id);
			if (!r) return text(`找不到需求 ${proj.name}/${params.id}，請先用 req_update 建立。`);
			if (!isOpen(r)) return text(`這個需求已經${STATUS_LABEL[r.status]}。`);
			const f = await flowFor(r.worktree ?? proj.path, ctx);
			if ("error" in f) return text(f.error);
			const off = flowMismatch(r, f.stages);
			if (off) return text(off);
			const stage = f.stages.find((s) => !isStageDone(r, s));
			if (!stage) return text("所有關卡都完成了，請用 req_update 標記完成。");
			const flow = `\n流程：\n${renderFlow(f.stages, r)}`;
			if (WHO[stage.type] === "person") {
				return text(`目前的關卡「${stageName(stage)}」要由使用者決定。請用 req_update 回報，等使用者透過總管核准。${flow}`);
			}
			if (stage.type === "pr") return text(`目前的關卡是開 ${stage.name} PR，請用 open_pr（env=${stage.name}）。${flow}`);
			const dir = r.worktree && existsSync(r.worktree) ? r.worktree : undefined;
			let note = params.note?.trim() ?? "";

			if (stage.type === "implement") {
				if (!dir) return text("還沒有 worktree，請先用 req_worktree 建立並讓 worker 實作。");
				const dirty = await exec("git", ["-C", dir, "status", "--porcelain", "--untracked-files=no"], { timeout: 10_000 });
				if (dirty.stdout.trim()) return text(`worktree 有未 commit 的變更，請先讓 worker commit：\n${dirty.stdout.trim()}`);
				if (!note) return text("請在 note 寫一行做了什麼。");
			} else if (stage.type === "gate") {
				if (!dir) return text("還沒有 worktree，沒有東西可以檢查。");
				const gate = await runGate(pi, dir, ctx, signal, r.spec ? { key: `req:${r.project}/${r.id}`, commands: r.spec.checks, plan: r.plan } : undefined);
				recordEvidence(r, dir, gate);
				if (!gate.pass) return text(`檢查沒過，關卡沒有完成：\n${gate.report}`);
				note = `檢查通過 @ ${gate.commit.slice(0, 8)}${note ? `；${note}` : ""}`;
			} else if (stage.type === "wait") {
				const pr = r.prs[stage.pr!];
				if (!pr) return text(`${stage.pr} 的 PR 還沒開。`);
				const st = await prState(dir ?? r.projectPath, f.project.config.provider, pr.url, ctx);
				if ("error" in st) return text(`查不到 ${pr.url} 的狀態。${st.error}`);
				const state = st.state;
				if (state !== "MERGED") return text(`${pr.url} 的狀態是 ${state}，還沒 merge。merge 之後再呼叫一次。`);
				pr.merged = clock().toISOString();
				note = "PR 已 merge";
			} else if (stage.type === "hook") {
				const run = stage.run!;
				// as before (the rules' reading overflowed on these): not run, now with the reason
				if (ODD_BLANK.test(run)) return text("關卡指令裡有 \\r、NBSP 這類 bash 不當空白的字元，不執行。請使用者改掉流程設定裡的指令。");
				const risky = BASH_RULES.filter((rule) => rule.pattern.test(run)).map((rule) => rule.label);
				if (risky.length) {
					const { ok, shown } = await confirmReq(ctx, "run_hook", r, `流程要執行有風險的指令`, `${r.project} / ${r.id}\n$ ${run}\n\n${risky.map((x) => `⚠ ${x}`).join("\n")}`);
					if (!shown) return text(`關卡指令有風險（${risky.join("、")}），需要使用者核准，但${noAskWhy()}。`);
					appendLedger({ type: "hook-approval", project: r.project, id: r.id, stage: stage.id, decision: ok ? "approved" : "denied" });
					if (!ok) return text("使用者沒有核准這個指令。請問使用者要怎麼處理，不要換個方式再試。");
				}
				const vars = [
					`PI_ATRIUM_PROJECT=${r.project}`,
					`PI_ATRIUM_REQ=${r.id}`,
					`PI_ATRIUM_TITLE=${r.title}`,
					`PI_ATRIUM_BRANCH=${r.branch}`,
					`PI_ATRIUM_STAGE=${stage.id}`,
					`PI_ATRIUM_PRS=${JSON.stringify(Object.fromEntries(Object.entries(r.prs).map(([k, v]) => [k, v.url])))}`,
				];
				const res = await exec("env", [...vars, "sh", "-c", run], { cwd: dir ?? r.projectPath, timeout: (stage.timeoutSec ?? 300) * 1000, signal });
				appendLedger({ type: "hook", project: r.project, id: r.id, stage: stage.id, code: res.code });
				const out = `${res.stdout}${res.stderr ?? ""}`.trimEnd().split("\n").slice(-30).join("\n");
				if (res.code !== 0) return text(`指令失敗（exit ${res.code}），關卡沒有完成：\n$ ${run}\n${out}`);
				note = `$ ${run}${out ? `\n${out.split("\n").slice(-3).join("\n")}` : ""}`;
			}

			const now = clock().toISOString();
			const next = completeStage(r, f.stages, stage, role, note.split("\n")[0]);
			r.updated = now;
			r.history.push({ ts: now, status: r.status, note: `完成關卡「${stageName(stage)}」${note ? `：${note.split("\n")[0]}` : ""}`, by: role });
			claimOwner(r, false);
			writeReq(r);
			appendLedger({ type: "stage", project: r.project, id: r.id, stage: stage.id });
			const sent = announceNext(r, next);
			return text(
				`已完成關卡「${stageName(stage)}」。${next ? `下一個關卡：${stageName(next)}${WHO[next.type] === "person" ? "（要等使用者）" : ""}` : "所有關卡都完成了，請用 req_update 標記完成。"}${sent ? `\n${sent}` : ""}${
					stage.type === "hook" && note ? `\n${note}` : ""
				}`,
			);
		},
	});

	// req_realign ------------------------------------------------------------------
	pi.registerTool({
		name: "req_realign",
		label: "Realign flow",
		description:
			"Move an open requirement onto the project's flow as it is now, after the project settings (environments or flow) changed under it; the other tools say so when that happened. Stages already completed that the new flow also has (same id and type) stay completed, and the requirement is pointed at the first stage of the new flow that is not done; nothing of the person's (approve, verify) is completed by it. Refused when an environment the new flow drops has an open PR or a recorded verification. Reported to the dispatcher. Does nothing when the requirement already matches.",
		parameters: Type.Object({
			id: Type.String({ description: "Requirement id" }),
			note: Type.Optional(Type.String({ description: "One line for the person: why the project's flow changed" })),
		}),
		async execute(_id, params, _signal, _onUpdate, ctx) {
			if (role !== "owner" && role !== "solo") return text("只有專案負責人能把需求移到新流程。");
			const proj = await currentProject(ctx.cwd);
			const r = readReq(proj.name, params.id);
			if (!r) return text(`找不到需求 ${proj.name}/${params.id}，請先用 req_update 建立。`);
			if (r.type === "task") return text("無專案任務沒有流程。");
			if (!isOpen(r)) return text(`這個需求已經${STATUS_LABEL[r.status]}。`);
			// a written flow is used only once the person approved it (flowFor), here as everywhere
			const f = await flowFor(r.worktree && existsSync(r.worktree) ? r.worktree : proj.path, ctx);
			if ("error" in f) return text(f.error);
			if (!flowMismatch(r, f.stages)) return text(`${r.project}/${r.id} 已經在專案現在的流程上，沒有變動。\n${renderFlow(f.stages, r)}`);
			// a PR for an environment the new flow drops: only one that is merged or closed may be left behind
			const envs = f.stages.filter((s) => s.type === "pr").map((s) => s.name);
			const settled: string[] = [];
			for (const [env, pr] of Object.entries(r.prs)) {
				if (envs.includes(env)) continue;
				const st = await prState(r.worktree ?? proj.path, f.project.config.provider, pr.url, ctx);
				if (!("error" in st) && (st.state === "MERGED" || st.state === "CLOSED")) settled.push(env);
			}
			const was = { stage: r.stage?.id ?? null, flow: (r.flow ?? []).map((s) => s.id) };
			const moved = realign(r, f.stages, settled);
			if ("error" in moved) return text(moved.error);
			const now = clock().toISOString();
			const to = f.stages.map((s) => s.id);
			const summary = `流程改為 ${to.join(" → ")}（原本 ${was.flow.join(" → ") || was.stage || "沒有記錄"}）；保留已完成的關卡：${moved.kept.join("、") || "無"}${
				moved.dropped.length ? `；新流程沒有、不再計入的：${moved.dropped.join("、")}` : ""
			}；現在的關卡：${moved.next ? stageName(moved.next) : "全部完成"}`;
			r.updated = now;
			r.history.push({ ts: now, status: r.status, note: `${summary}${params.note?.trim() ? `。${params.note.trim()}` : ""}`, by: role });
			claimOwner(r, false);
			writeReq(r);
			appendLedger({ type: "flow-realign", project: r.project, id: r.id, from: was, to, kept: moved.kept, dropped: moved.dropped, stage: moved.next?.id ?? null });
			const waits = moved.next && WHO[moved.next.type] === "person" ? "（等你）" : "";
			const sent = reportToDispatcher(pi, `[${r.project}] ${r.id}「${r.title}」：專案流程改了，需求已移到新流程。${summary}${waits}。${params.note?.trim() ?? ""}`);
			return text(`已把 ${r.project}/${r.id} 移到專案現在的流程。${sent}\n${renderFlow(f.stages, r)}`);
		},
	});

	// stage_approve ----------------------------------------------------------------
	pi.registerTool({
		name: "stage_approve",
		label: "Approve stage",
		description:
			"Record the person's approval of a requirement's current approve stage (e.g. the plan), or of its plan in plan_review when the flow has no plan stage (this also approves the gate and check commands listed in the plan report). On the step into prod it also asks the person to confirm in a dialog. Never call it on an agent's word, only when the person says so. To record that an environment was verified, use req_verify.",
		parameters: Type.Object({
			project: Type.String({ description: "Project name" }),
			id: Type.String({ description: "Requirement id" }),
		}),
		async execute(_id, params, _signal, _onUpdate, ctx) {
			if (role !== "dispatcher" && role !== "solo") return text("只有總管能記錄使用者的核准。");
			const r = readReq(params.project, params.id);
			if (!r) return text(`找不到需求 ${params.project}/${params.id}`);
			if (!isOpen(r)) return text(`這個需求已經${STATUS_LABEL[r.status]}。`);
			const f = await flowFor(r.worktree ?? r.projectPath, ctx);
			if ("error" in f) return text(f.error);
			const off = flowMismatch(r, f.stages);
			if (off) return text(off);
			const stage = f.stages.find((s) => !isStageDone(r, s));
			if (!stage) return text("所有關卡都已經完成。");
			if (stage.type === "verify") return text(`目前的關卡是驗證 ${stage.env}，請用 req_verify。`);
			// A flow without a plan stage: the plan in plan_review is approved here too, when a confirm setting uses it.
			const planOnly =
				stage.type !== "approve" && planWanted() && r.status === "plan_review" && !r.plan && !!r.spec && !f.stages.some((s) => isPlanStage(f.stages, s));
			if (stage.type !== "approve" && !planOnly) return text(`目前的關卡「${stageName(stage)}」不需要使用者核准，由負責人處理。`);
			const plan = planOnly || (planWanted() && isPlanStage(f.stages, stage));
			const name = planOnly ? "計畫" : stageName(stage);
			const stageId = planOnly ? "plan" : stage.id;
			// Commands changed since the plan report were never shown to the person: no approval on their word,
			// the dialog lists the commands as they are now.
			const changed = plan ? changedSinceReview(r, f.project) : [];
			const what = changed.map((k) => (k === "gate" ? "閘門指令" : k === "full" ? "完整閘門指令" : "檢查指令")).join("和");
			// confirm.doubleConfirm: the person's word is enough, except on the step into prod
			const asked = await confirmReq(
				ctx,
				"approve_stage",
				r,
				changed.length ? `核准「${name}」？${what}跟計畫回報時不同` : `核准「${name}」？`,
				`${r.project} / ${r.id}\n${r.title}${r.spec ? `\n\n目標：${r.spec.goal}\n完成定義：\n${r.spec.done.map((d) => `- ${d}`).join("\n")}` : "\n（還沒有完成定義）"}${
					changed.length ? `\n\n⚠ 計畫回報之後，${what}改過了。下面是現在的指令，同意才會核准。` : ""
				}${plan ? planCommandsText(f.project, r) : ""}`,
				secondConfirm(f.stages, stage) || changed.length > 0 ? undefined : POLICY.singleConfirm,
			);
			// twice: the person pressed the dialog (also when the policy could not be recorded and they were asked)
			const twice = asked.policy === undefined;
			if (twice) {
				if (!asked.shown) return text(`${noAskWhy()}，無法請使用者確認。${what ? `${what}跟計畫回報時不同，要使用者重新看過。` : ""}`);
				appendLedger({ type: "stage-approval", project: r.project, id: r.id, stage: stageId, decision: asked.ok ? "approved" : "denied", ...(changed.length ? { changedSinceReview: changed } : {}) });
				if (!asked.ok) return text("使用者沒有核准。");
			} else autoApproved({ type: "stage-approval", project: r.project, id: r.id, stage: stageId }, POLICY.singleConfirm);
			const now = clock().toISOString();
			if (plan) approvePlan(r, f.project, twice ? "confirm" : POLICY.singleConfirm, now, twice);
			const next = planOnly ? undefined : completeStage(r, f.stages, stage, role, twice ? "使用者核准" : `總管轉達使用者核准（政策 ${POLICY.singleConfirm}）`);
			r.updated = now;
			r.history.push({
				ts: now,
				status: r.status,
				note: twice ? `使用者核准「${name}」` : `總管轉達使用者核准「${name}」（政策 ${POLICY.singleConfirm}，沒有再跳確認視窗）`,
				by: role,
			});
			writeReq(r);
			const withCmds = !plan ? "" : r.plan?.gate !== undefined ? "，連同閘門與檢查指令" : r.plan?.checks !== undefined ? "，連同檢查指令" : "";
			const sent = hcSend(
				pi,
				ownerOf(r.project),
				planOnly
					? `使用者已核准 ${r.id} 的計畫${withCmds}。可以開始實作。`
					: `使用者已核准 ${r.id} 的「${name}」${withCmds}。${next ? `下一個關卡：${stageName(next)}。` : "所有關卡都完成了，請用 req_update 標記完成。"}`,
			);
			return text(`已記錄 ${r.project}/${r.id}「${name}」核准${withCmds}${twice ? "" : `（政策 ${POLICY.singleConfirm}：依你轉達的話，沒有跳確認視窗）`}。${sent}`);
		},
	});

	// /flow ------------------------------------------------------------------------
	pi.registerCommand("flow", {
		description: "Show a project's flow (stages): /flow <project>, or the current folder's project",
		handler: async (args, ctx: ExtensionContext) => {
			const name = args.trim();
			const dir = name ? projectRoots().map((root) => join(root, name)).find((p) => existsSync(join(p, ".git"))) : ctx.cwd;
			if (!dir) return ctx.ui.notify(`找不到專案 ${name}`, "error");
			const project = await loadProject(exec, dir);
			if (project.error) return ctx.ui.notify(project.error, "error");
			const source = project.config.flowWritten ? `寫在 ${project.file}` : "預設（由 environments 推出來）";
			ctx.ui.notify(`${basename(project.mainRoot ?? dir)} 的流程，${source}：\n${renderFlow(project.config.flow)}`, "info");
		},
	});

	// /status ----------------------------------------------------------------------
	pi.registerCommand("status", {
		description: "What waits for you, then the board (add 'all' to include closed ones)",
		handler: async (args, ctx: ExtensionContext) => {
			const all = listReqs();
			const includeClosed = args.trim() === "all";
			const status = engineStatus(all, { all: includeClosed });
			ctx.ui.notify(`${renderEngineAttention(status)}\n\n── 看板 ──\n${renderBoard(includeClosed ? all : all.filter(isOpen))}`, "info");
		},
	});
}

/** What happens after a PR, for the person. */
function nextStep(stages: Stage[], next: Stage | undefined): string {
	if (!next) return "所有關卡都完成了。";
	if (next.type === "verify") {
		const after = stages.slice(stages.indexOf(next) + 1).find((s) => s.type === "pr");
		return `${next.env} 驗證沒問題後，請告訴總管${after ? `，才會開 ${after.name} PR` : ""}。`;
	}
	if (next.type === "wait") return "merge 之後就完成。";
	return `下一個關卡：${stageName(next)}。`;
}

/**
 * The person's confirm about a requirement, through provenflow (lib/ask-bridge.ts): recorded in the flow
 * store and shown as a permission dialog. auto: the policy whose condition holds here, answered under it
 * by the core instead of the dialog; result.policy says it was. The kind's policies are SITE_POLICIES.
 */
function confirmReq(ctx: ExtensionContext, kind: ConfirmKind, r: Requirement, title: string, detail: string, auto?: PolicyName) {
	return confirmVia(ctx, title, detail, {
		kind,
		subject: { project: r.project, req: r.id },
		dialog: { blockedKind: "permission" },
		...(SITE_POLICIES[kind] ? { autoPolicies: SITE_POLICIES[kind] } : {}),
		...(auto ? { auto } : {}),
	});
}

/** Another PR of the requirement on the same branch, open or of unknown state; the warning about them. */
type SharedPr = { env: string; pr: Requirement["prs"][string] };
const sharedText = (shared: SharedPr[]) => (shared.length ? `\n⚠ 同一個分支上還開著的 PR 也會跟著變：${shared.map((s) => `${s.env} ${s.pr.url}`).join("、")}` : "");

function text(t: string) {
	return { content: [{ type: "text" as const, text: t }], details: {} };
}

function describe(path: string): string {
	for (const f of ["AGENTS.md", "README.md", "readme.md", "CLAUDE.md"]) {
		const file = join(path, f);
		if (!existsSync(file)) continue;
		const lines = readFileSync(file, "utf8")
			.split("\n")
			.map((l) => l.trim())
			.filter((l) => l && !l.startsWith("![") && !l.startsWith("[!") && !l.startsWith("<"));
		const title = lines.find((l) => l.startsWith("# "))?.slice(2) ?? "";
		const para = lines.find((l) => !l.startsWith("#")) ?? "";
		return `${f}：${[title, para].filter(Boolean).join("｜").slice(0, 240)}`;
	}
	return "（沒有 README 或 AGENTS.md）";
}

/** A diff's size for the PR limit: excluded files never count; test files only with countTests. */
export function measure(numstat: string, exclude: string[], countTests = true) {
	let added = 0;
	let deleted = 0;
	let files = 0;
	let excluded = 0;
	let tests = 0;
	for (const line of numstat.split("\n")) {
		const [a, d, ...rest] = line.split("\t");
		if (!rest.length) continue;
		const raw = rest.join("\t");
		const path = raw.includes("{")
			? raw.replace(/\{[^}]* => ([^}]*)\}/, "$1").replace(/\/{2,}/g, "/")
			: raw.replace(/^.* => /, "");
		if (exclude.some((g) => matchesGlob(path, g))) {
			excluded++;
			continue;
		}
		if (!countTests && isTestPath(path)) {
			tests++;
			continue;
		}
		files++;
		added += a === "-" ? 0 : Number(a);
		deleted += d === "-" ? 0 : Number(d);
	}
	return { added, deleted, lines: added + deleted, files, excluded, tests };
}

/** What waits for the person, as text: the engine's attention (lib/engine.ts), same as `pi-atrium status`. */
export function renderAttention(reqs: Requirement[]): string {
	return renderEngineAttention(engineStatus(reqs));
}

function renderReqMd(r: Requirement): string {
	const s = r.spec!;
	const list = (xs: string[], empty = "（無）") => (xs.length ? xs.map((x) => `- ${x}`).join("\n") : empty);
	return `# ${r.title}

需求：${r.project}/${r.id}　分支：${r.branch}　類型：${s.kind === "experiment" ? "實驗" : "功能"}

## 目標
${s.goal}

## 護欄（不能改變或破壞的）
${list(s.guardrails)}

## 完成定義
${s.done.map((d) => `- [ ] ${d}`).join("\n")}

## 檢查方式
${s.checks.length ? s.checks.map((c) => `- \`${c}\``).join("\n") : "（沒有自動檢查，靠 review 與人工確認）"}
跑 \`run_gate\`（帶 req=${r.id}）會依序執行專案閘門和上面的檢查。

## 如果明天就要上線，真正的約束
${list(s.constraints)}
${
	s.kind === "experiment"
		? `
## 實驗
- 指標：${s.metric}
- 影響範圍：${s.scope}
- 殺掉日期：${s.killBy}（到期沒達標就殺掉）
`
		: ""
}
---
這份由 req_define 產生。要改內容請負責人重新呼叫 req_define。做法由你決定；只要守住護欄、達成完成定義、檢查全過。
`;
}

function prFooter(r: Requirement, env: string, commit: string, reqChecks?: { passed: number; total: number }, acceptance = ""): string {
	const s = r.spec!;
	return `---
### 完成定義
${s.done.map((d) => `- ${d}`).join("\n")}

### 驗證證據
- 專案閘門：通過
- 需求檢查：${reqChecks ? `${reqChecks.passed}/${reqChecks.total} 通過` : "無自動檢查"}${s.checks.length ? `\n${s.checks.map((c) => `  - \`${c}\``).join("\n")}` : ""}
- commit：${commit.slice(0, 12)}
${acceptance}${s.kind === "experiment" ? `\n### 實驗\n- 指標：${s.metric}\n- 影響範圍：${s.scope}\n- 殺掉日期：${s.killBy}\n` : ""}
需求：${r.project}/${r.id}　環境：${env}
`;
}

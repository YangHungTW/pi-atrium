/**
 * dispatch: how the dispatcher hands work on, now that it has no bash (extensions/roles.ts).
 *
 *   owner_dispatch(project, request)  tell the project's owner (hc send), or start it in the project (hc run … pi-owner)
 *   agent_send(name, text)            a message to an owner, an assistant or the admin (hc send)
 *   terminals()                       the agents in herdr (hc ls)
 *   worker_start(id, brief?, tier?)   (owner) the requirement's worker, in its worktree as the board has it, on the
 *                                      standard or the fast model (lib/worker-tier.ts)
 *   reviewer_start(id, brief?)        (owner) its reviewer, there too
 *   verifier_start(id, brief?)        (owner) its verifier (acceptance, lib/acceptance.ts), there too
 *   research_start(id, question)      (owner) a researcher (lib/research.ts) in the project's main checkout: a question
 *                                      that needs commands run, with no requirement and no worktree
 *
 * Every hc call is waited for, so a failure comes back as an error naming its cause (not in herdr / hc not
 * running, no such project, the name taken by something else, the start failed), never as a reason for the
 * dispatcher to do the work itself. Each dispatch is written to the ledger.
 * Requests that belong to no project go to an assistant with task_start (extensions/tasks.ts); a project that is not
 * found is never one of them: the dispatcher checks the name with projects_list and asks the person.
 */
import { loadNote, waitForLoad } from "./lib/load.ts";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { mkdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { agentName, appendLedger, clock, getRole, officePrefix, ownerOf, realPath, slug, TASK_DIR } from "./lib/common.ts";
import { readReq, writeReq } from "./lib/board-store.ts";
import { loadProject } from "./lib/project.ts";
import { projectPath } from "./lib/dispatch.ts";
import { checkoutOf, HOOK_READY, installMainGuard, ProjectKeyConflict, projectKeyOf } from "./lib/main-checkout.ts";
import { testChangesIn, testNote, testsWeakened } from "./lib/test-changes.ts";
import { changeSizeIn, reviewReason } from "./lib/review-policy.ts";
import { config } from "./lib/config.ts";
import { runPreflight } from "./lib/gate-core.ts";
import { reportToDispatcher } from "./lib/herdr.ts";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { type Agent, endedText, finished, hcError, look, ownerHandoff, researchHandoff, sendOrStart, StartError, unreachable, worktreeHandoff } from "./lib/restart.ts";
import { researchDir } from "./lib/research.ts";
import { chooseTier, FAST_MAX_FAILS, type TierChoice, type WorkerTier, workerLauncher } from "./lib/worker-tier.ts";

/** Why a dispatch did not happen. */
export type DispatchFailure = "not_in_herdr" | "unknown_project" | "name_conflict" | "start_failed";

/** Who each role may message: the dispatcher owners, task assistants and the admin; the owner its workers, reviewers, verifiers and researchers. */
const SEND_TO: Record<string, RegExp> = { dispatcher: /^(owner|a|admin)-/, owner: /^(w|r|v|q)-/ };

class Failed extends Error {
	constructor(kind: DispatchFailure, message: string) {
		super(`${message}\n（${kind}：不要自己做，把原因告訴使用者。）`);
	}
}

const text = (t: string) => ({ content: [{ type: "text" as const, text: t }], details: {} });

export default function dispatchTools(pi: ExtensionAPI) {
	const hc = (args: string[], timeout = 60_000) => pi.exec("hc", args, { timeout });
	const notInHerdr = (detail: string) => new Failed("not_in_herdr", `herdr 沒有在跑，或總管不在 herdr 裡（${detail}）。請使用者在 Herdr App 開分頁執行 pi-dispatcher。`);

	/** sendOrStart (lib/restart.ts), its failures as this file's: the dispatcher is told not to do the work itself. */
	const reach = (a: Agent) =>
		sendOrStart(hc, a).catch((e) => {
			if (!(e instanceof StartError)) throw e;
			throw e.kind === "not_in_herdr" ? notInHerdr(e.message) : new Failed(e.kind, e.message);
		});
	/**
	 * The pre-commit hook in the project's repo, once its owner has been told or started (best effort: the
	 * dispatch stands whatever happens; req_worktree installs it too). A line for the result when it is news.
	 */
	const guard = (project: string, path: string): string => {
		try {
			const hook = installMainGuard(path);
			appendLedger({ type: "main-guard", project, ok: hook.ok, message: hook.message, by: "owner_dispatch" });
			return hook.ok && hook.message === HOOK_READY ? "" : `\n${hook.message}`;
		} catch (e) {
			appendLedger({ type: "main-guard", project, ok: false, message: (e as Error).message, by: "owner_dispatch" });
			return `\n沒有裝 pre-commit hook：${(e as Error).message}`;
		}
	};

	pi.registerTool({
		name: "owner_dispatch",
		label: "Owner dispatch",
		description:
			"Hand a project's request to its owner (owner-<project>): sent to it when it runs, else it is started in the project's checkout. The only way to get project work done: you do not change files or run commands. request: the person's words in full, with the background and limits you know. A ticket number or a branch name the person gives goes in ticket / branch, as given. Fails with the reason (not in herdr, no such project, the name taken, the start failed); then tell the person, do not do the work.",
		parameters: Type.Object({
			project: Type.String({ description: "The project key, as projects_list shows it" }),
			request: Type.String({ description: "The request, in full" }),
			ticket: Type.Optional(Type.String({ description: "The ticket number the person gave (e.g. PROJ-123): it goes in the branch name, feat/<ticket>-<id>" })),
			branch: Type.Optional(Type.String({ description: "The branch name the person asked for, exactly as they said it: used instead of the default" })),
		}),
		async execute(_id, p) {
			const project = slug(p.project);
			const asked = [p.ticket?.trim() && `ticket：${p.ticket.trim()}（分支名稱用 feat/${p.ticket.trim()}-<id>）`, p.branch?.trim() && `分支名稱：${p.branch.trim()}（使用者指定，照用，不要改）`].filter(Boolean);
			const request = p.request.trim() && `${p.request.trim()}${asked.length ? `\n\n建立需求時（req_update 的 ticket、branch）：\n${asked.join("\n")}` : ""}`;
			const record = (ok: boolean, extra: Record<string, unknown>) => appendLedger({ type: "dispatch", by: getRole(), project, ok, ...extra });
			try {
				if (!request) throw new Failed("start_failed", "需求內容是空的。");
				let path: string | undefined;
				try {
					path = projectPath(project);
				} catch (e) {
					if (e instanceof ProjectKeyConflict) throw new Failed("unknown_project", e.message);
					throw e;
				}
				if (!path) throw new Failed("unknown_project", `找不到專案 ${p.project}（專案根目錄底下的 git repo）。用 projects_list 確認名稱，並向使用者確認這屬於哪個專案（不要改用 task_start）。`);
				if (!process.env.HC_TERMINAL_ID) throw notInHerdr("沒有 HC_TERMINAL_ID");
				const name = ownerOf(project);
				const got = await reach({
					name,
					cwd: path,
					message: request,
					send: request,
					run: (m) => ["run", "--bg", "--outlive-parent", "--name", name, "--cwd", path, "pi-owner", m],
					taken: true,
					elsewhere: "請使用者確認那是什麼，再決定要不要關掉它。",
					handoff: (prev) => ownerHandoff(hc, project, path, prev),
				});
				record(true, { to: name, action: got.action });
				if (got.action === "sent") return text(`已把需求送給 ${project} 的負責人 ${name}（它已經在跑）。${guard(project, path)}`);
				if (got.action === "restarted") return text(`${project} 的負責人 ${name} 之前已經結束（${endedText(got.prev!)}）：已清掉舊的，在 ${path} 重新啟動，需求和交接摘要已交給它。它會經由 <hc from="…"> 回報。${guard(project, path)}`);
				return text(`已在 ${path} 啟動 ${project} 的負責人 ${name}，需求已交給它。它會經由 <hc from="…"> 回報。${guard(project, path)}`);
			} catch (e) {
				if (e instanceof Failed) record(false, { error: e.message.split("\n")[0] });
				throw e;
			}
		},
	});

	pi.registerTool({
		name: "agent_send",
		label: "Agent send",
		description:
			"Send a message to an agent of this office. Dispatcher: a project owner (owner-<project>), a task's assistant (a-<id>) or the admin (admin-<id>), to pass on what the person said. Owner: a requirement's worker (w-<id>), reviewer (r-<id>) or verifier (v-<id>). Not for starting work: owner_dispatch, task_start, worker_start, reviewer_start and verifier_start do that.",
		parameters: Type.Object({
			name: Type.String({ description: "The agent's herdr name, e.g. owner-shop or a-20261207-nas-report" }),
			text: Type.String({ description: "The message" }),
		}),
		async execute(_id, p) {
			const name = p.name.trim();
			const bare = name.startsWith(officePrefix()) ? name.slice(officePrefix().length) : name;
			if (!(SEND_TO[getRole()] ?? SEND_TO.dispatcher!).test(bare)) {
				throw new Error(getRole() === "owner" ? `負責人只傳訊息給 worker（w-*）、reviewer（r-*）和驗收員（v-*），不能傳給 ${name}。` : `總管只傳訊息給負責人（owner-*）、助理（a-*）和管理員（admin-*），不能傳給 ${name}。`);
			}
			if (!p.text.trim()) throw new Error("訊息是空的。");
			const target = name === bare ? agentName(bare) : name;
			// not restarted here: the start tools do that, with a handoff
			const t = await look(hc, target).catch(() => undefined);
			if (finished(t)) {
				appendLedger({ type: "report", to: target, ok: false, text: p.text.slice(0, 200), error: "finished" });
				throw new Error(
					`${target} 已經結束（${endedText(t!)}），訊息沒有送出。agent_send 不會重開它：負責人用 owner_dispatch、助理或管理員用 task_start（同一個任務 id）、worker / reviewer / 驗收員用 worker_start / reviewer_start / verifier_start，會清掉已結束的 terminal、重新啟動並交接。`,
				);
			}
			const r = await hc(["send", target, p.text]);
			appendLedger({ type: "report", to: target, ok: r.code === 0, text: p.text.slice(0, 200) });
			if (r.code !== 0) {
				const e = hcError(r);
				if (unreachable(r)) throw notInHerdr(e.message);
				if (e.kind === "not_found") throw new Error(`herdr 裡沒有 ${target}。負責人沒在跑時用 owner_dispatch 開它。`);
				throw new Error(`送不到 ${target}：${e.message}`);
			}
			return text(`已傳給 ${target}`);
		},
	});

	/** Start (or, when it runs there already, message) the requirement's worker, reviewer or verifier in its worktree. */
	/**
	 * Before a requirement's first worker: the project's preflight and its gate in the untouched worktree
	 * (lib/gate-core.ts runPreflight). Returns what to answer when no worker may start, undefined to go on. Once passed
	 * or waived it is not run again; a requirement whose gate already ran (evidence) is past it.
	 */
	async function preflightStop(r: NonNullable<ReturnType<typeof readReq>>, ctx: ExtensionContext | undefined, signal: AbortSignal | undefined, waive: string | undefined): Promise<string | undefined> {
		if (!config().owner.preflight || r.preflight?.pass || r.preflight?.waived || r.evidence || !r.worktree) return undefined;
		const now = clock().toISOString();
		if (waive?.trim()) {
			const why = waive.trim();
			writeReq({ ...readReq(r.project, r.id)!, preflight: { at: now, commit: r.preflight?.commit ?? "", pass: false, failed: r.preflight?.failed ?? [], waived: why } });
			appendLedger({ type: "preflight-waived", project: r.project, id: r.id, why, failed: r.preflight?.failed ?? [] });
			// the person sees what was skipped in their name
			reportToDispatcher(pi, `[${r.project}] ${r.id}「${r.title}」：開工前檢查沒過，負責人說明你同意照樣開工：「${why}」。沒過的項目：${(r.preflight?.failed ?? []).join("、") || "（還沒跑）"}。不是你的決定的話，請告訴總管。`);
			return undefined;
		}
		const res = await runPreflight(pi, r.worktree, ctx, signal, { key: `req:${r.project}/${r.id}`, plan: r.plan });
		if (res.pass && res.ran === 0 && !res.report) return undefined; // the project has nothing to check
		if (res.ran > 0) writeReq({ ...readReq(r.project, r.id)!, preflight: { at: now, commit: res.commit, pass: res.pass, failed: res.failed } });
		if (res.pass) return undefined;
		return (
			`沒有啟動 worker。${res.report}\n\n` +
			"這些是在還沒改任何程式的 worktree 上跑的，所以失敗的原因是環境（憑證、映像、服務）或閘門本身，不是這個需求。不要派 worker 去邊做邊繞。\n" +
			"是憑證或授權的問題時：agent 的指令拿不到環境變數裡的 token（名稱含 TOKEN、KEY、SECRET、PASSWORD、CREDENTIAL、AUTH 的和 AWS_* 都會被拿掉），所以不要請使用者改 shell 設定檔或重啟 worker，請他們用寫進設定檔的方式登入（gh auth login、docker login <registry>、bundle config）。\n" +
			"用 req_update（status=blocked，reason=decision）**一次列出上面全部失敗的項目**，每一項寫使用者需要做什麼（重新登入、補權限、決定閘門怎麼辦）。使用者處理好之後，再呼叫一次 worker_start，它會重跑這個檢查。\n" +
			"使用者明確決定「沒過也照樣開工」時，worker_start 加 skipPreflight=<使用者的原話>：會記錄下來並告訴使用者。"
		);
	}

	async function startInWorktree(kind: "worker" | "reviewer" | "verifier", cwd: string, id: string, brief: string | undefined, asked?: WorkerTier, force?: boolean, run?: { ctx?: ExtensionContext; signal?: AbortSignal; skipPreflight?: string }) {
		const here = checkoutOf(cwd);
		const main = here?.mainTop ?? here?.top ?? cwd;
		const project = projectKeyOf(main);
		const r = readReq(project, id);
		if (!r) throw new Error(`找不到需求 ${project}/${id}。`);
		const wt = r.worktree ? checkoutOf(r.worktree) : undefined;
		if (!r.worktree || !wt) throw new Error(`需求 ${project}/${id} 還沒有 worktree：先用 req_worktree 建立。worker、reviewer 和驗收員只在需求的 worktree 裡工作。`);
		if (wt.main || wt.branch !== r.branch) {
			throw new Error(`${r.worktree} 不是需求 ${project}/${id} 的 worktree（${wt.main ? "是主 checkout" : `分支是 ${wt.branch || "（detached）"}，不是 ${r.branch}`}）。請使用者確認。`);
		}
		// a small change with nothing sensitive in it goes without a reviewer, when the person set a size (lib/review-policy.ts)
		const limit = config().review.smallChangeLines;
		if (kind === "reviewer" && limit !== null && !force) {
			const size = changeSizeIn(r.worktree, "origin/main");
			const changed = testChangesIn(r.worktree, "origin/main");
			if (!reviewReason(size, limit, !changed || testsWeakened(changed))) {
				appendLedger({ type: "review-skipped", project, id, lines: size!.lines, files: size!.files.length, limit });
				return text(
					`沒有啟動 reviewer：這個分支只改了 ${size!.lines} 行（${size!.files.length} 個檔案），沒有敏感路徑，測試也沒有被放寬，照設定（review.smallChangeLines=${limit}）由閘門和驗收員把關。你判斷還是需要 review 的話，用 force=true 再呼叫一次。`,
				);
			}
		}
		if (kind === "worker") {
			const stop = await preflightStop(r, run?.ctx, run?.signal, run?.skipPreflight);
			if (stop) return text(stop);
		}
		const reqMd = join(main, TASK_DIR, "req", id, "REQ.md");
		const extra = brief?.trim() ? `\n\n${brief.trim()}` : "";
		let task: string;
		// What the branch did to the tests (lib/test-changes.ts), for whoever checks it: a deleted or skipped test also passes.
		const tests = kind === "worker" ? "" : testNote(testChangesIn(r.worktree, "origin/main"));
		const testsLine = tests ? `\n\n${tests}` : "";
		if (kind === "worker") task = `合約在 ${reqMd}。做法你決定；守住護欄、達成完成定義、run_gate（req=${id}）全過、commit。不要為了通過而刪掉、跳過或放寬測試。${extra}`;
		else if (kind === "reviewer") task = `review ${r.branch}，base 是 origin/main，合約在 ${reqMd}。${testsLine}${extra}`;
		else {
			if (!r.spec?.done.length) throw new Error(`需求 ${project}/${id} 沒有完成定義，沒有東西可以驗收。先用 req_define 寫下。`);
			const app = (await loadProject((c, a, o) => pi.exec(c, a, o), main)).config.verify?.app;
			const how = app ? `服務用 \`${app.start}\` 啟動，網址 ${app.url}（專案設定 verify.app）。` : "專案沒有設定怎麼啟動服務（verify.app）：需要看畫面的條目，照 README 或專案的慣例啟動；啟動不了就標 fail 並寫明原因。";
			task = `驗收需求 ${id}（${r.branch}），合約在 ${reqMd}。完成定義共 ${r.spec.done.length} 條，逐條實際操作驗證，最後用 verify_report 回報。${how}${testsLine}${extra}`;
		}
		const name = agentName(`${kind[0]}-${id}`);
		const choice: TierChoice | undefined = kind === "worker" ? chooseTier(asked, r) : undefined;
		const record = (ok: boolean, extra: Record<string, unknown>) => appendLedger({ type: "dispatch", by: getRole(), project, id, to: name, ok, ...(choice ? { tier: choice.tier } : {}), ...extra });
		try {
			if (!process.env.HC_TERMINAL_ID) throw notInHerdr("沒有 HC_TERMINAL_ID");
			const at = r.worktree;
			const who = { worker: "worker", reviewer: "reviewer", verifier: "驗收員" }[kind];
			// another tier than the running worker's: end that one, so reach restarts it on the new model with the handoff
			const replaced = choice?.changed ? await endWorker(name, at, r.workerTier!, choice.tier) : false;
			const launcher = choice ? workerLauncher(choice.tier) : [`pi-${kind}`];
			// the machine is busy (other agents' tests and builds): wait a while before adding to it (lib/load.ts)
			const held = await waitForLoad(config().load, { signal: run?.signal });
			if (held.waitedMs) appendLedger({ type: "load-wait", project, id, to: name, waitedMs: held.waitedMs, load: held.load ?? null, stillBusy: held.stillBusy });
			const busy = loadNote(held);
			const got = await reach({ name, cwd: at, message: task, send: brief?.trim() || task, run: (m) => ["run", "--bg", "--name", name, "--cwd", at, ...launcher, m], handoff: worktreeHandoff(name, who, reqMd, at) });
			record(true, { action: got.action, cwd: r.worktree });
			if (kind === "verifier") markVerifyStarted(project, id);
			if (choice && got.action !== "sent") markWorkerTier(project, id, choice.tier);
			const model = choice ? `（${choice.tier === "fast" ? "fast 模型" : "一般模型"}）` : "";
			const why = choice?.escalated ? `驗收已經連續 ${r.acceptanceFails} 輪沒過（${FAST_MAX_FAILS} 輪以上），不再用 fast，改用一般模型。` : "";
			const swap = replaced ? `原本的 ${name} 用的是${r.workerTier === "fast" ? " fast 模型" : "一般模型"}，已經結束它、換模型重開；worktree 裡的檔案和 commit 都還在。` : "";
			if (got.action === "sent") return text(`${name} 已經在 ${r.worktree} 跑，已把訊息送給它。${busy}`);
			if (got.action === "restarted") return text(`${why}${swap}${replaced ? "" : `${name} 之前已經結束（${endedText(got.prev!)}）：已清掉舊的，`}在 ${r.worktree}（${r.branch}）重新啟動${model}，交接已附在任務前面。它會經由 <hc from="…"> 回報。${busy}`);
			return text(`${why}已在需求的 worktree ${r.worktree}（${r.branch}）啟動 ${name}${model}。它會經由 <hc from="…"> 回報。${busy}`);
		} catch (e) {
			if (e instanceof Failed) record(false, { error: e.message.split("\n")[0] });
			throw e;
		}
	}

	pi.registerTool({
		name: "research_start",
		label: "Research start",
		description:
			"Start a researcher (q-<id>, on a cheaper model than yours) in this project's main checkout for a question that takes reading many files, finding where something is, or running commands (counting, running a script, git history, trying the tests): you read its ANSWER.md instead of the sources. Also before a contract: id <requirement id>-scope asks for an impact report (files and lines to change, tests, what else is affected, risks, size). No requirement, no worktree: it changes nothing in the project, writes only its notes under .pi-task/research/<id>/, and answers you with research_report. When it already runs, the question is sent to it. Not for changing code: that is a requirement (req_worktree, worker_start).",
		parameters: Type.Object({
			id: Type.String({ description: "YYYYMMDD-short-english, e.g. 20261216-ask-counts" }),
			question: Type.String({ description: "The question in full: what to find out, the background, where the data is, what the answer should contain" }),
		}),
		async execute(_id, p, _signal, _onUpdate, ctx) {
			const id = slug(p.id);
			const question = p.question.trim();
			if (!id) throw new Error("id 是空的：用 YYYYMMDD-簡短英文。");
			if (!question) throw new Error("問題是空的。");
			const here = checkoutOf(ctx.cwd);
			const main = here?.mainTop ?? here?.top;
			if (!main) throw new Error(`${ctx.cwd} 不是 git repo：研究員只在專案的主 checkout 裡啟動。`);
			const project = projectKeyOf(main);
			const dir = researchDir(main, id);
			const name = agentName(`q-${id}`);
			const task = `研究 ${project}/${id}，負責人的問題：\n\n${question}\n\n筆記和要跑的腳本用 write 寫進 ${dir}/；研究完把答案寫成 ${dir}/ANSWER.md，用 research_report（id=${id}，kind=done）回報負責人。`;
			const record = (ok: boolean, extra: Record<string, unknown>) => appendLedger({ type: "dispatch", by: getRole(), project, research: id, to: name, ok, ...extra });
			try {
				if (!process.env.HC_TERMINAL_ID) throw notInHerdr("沒有 HC_TERMINAL_ID");
				// the question the researcher shows above its input box (role-views.ts): the latest one asked
				mkdirSync(dir, { recursive: true });
				writeFileSync(join(dir, "QUESTION.md"), `${question}\n`);
				const got = await reach({ name, cwd: main, message: task, send: question, run: (m) => ["run", "--bg", "--name", name, "--cwd", main, "env", `PI_ATRIUM_RESEARCH_ID=${id}`, "pi-researcher", m], handoff: researchHandoff(name, dir) });
				record(true, { action: got.action, cwd: main });
				if (got.action === "sent") return text(`${name} 已經在 ${main} 跑，已把問題送給它。`);
				if (got.action === "restarted") return text(`${name} 之前已經結束（${endedText(got.prev!)}）：已清掉舊的，在主 checkout ${main} 重新啟動，交接已附在任務前面。它會用 research_report 回報。`);
				return text(`已在主 checkout ${main} 啟動研究員 ${name}（沒有需求、沒有 worktree）。它會用 research_report 回報，答案在 ${dir}/ANSWER.md。`);
			} catch (e) {
				if (e instanceof Failed) record(false, { error: e.message.split("\n")[0] });
				throw e;
			}
		},
	});

	/**
	 * End the running worker so it can start again on another tier. Only one in the requirement's worktree; none
	 * running: nothing to do. Waits (briefly) until herdr says it finished, or says why it could not.
	 */
	async function endWorker(name: string, at: string, from: WorkerTier, to: WorkerTier): Promise<boolean> {
		const t = await look(hc, name).catch(() => undefined);
		if (!t || finished(t)) return false;
		if (t.cwd && realPath(t.cwd) !== realPath(at)) return false; // someone else's: reach reports the conflict
		const k = await hc(["kill", name]);
		appendLedger({ type: "worker-tier-switch", name, cwd: at, from, to, ok: k.code === 0, ...(k.code ? { error: hcError(k).message } : {}) });
		if (k.code !== 0) throw new Failed("start_failed", `要把 ${name} 從 ${from} 換成 ${to}，但結束不了它（hc kill）：${hcError(k).message}`);
		for (let i = 0; i < 20; i++) {
			if (finished(await look(hc, name).catch(() => undefined))) return true;
			await new Promise((res) => setTimeout(res, 250));
		}
		throw new Failed("start_failed", `已經請 ${name} 結束（要換成 ${to}），但 herdr 還沒回報它結束。稍後再呼叫一次 worker_start。`);
	}

	/** The tier the worker now runs on: a later worker_start keeps it, or sees the change. */
	function markWorkerTier(project: string, id: string, tier: WorkerTier) {
		const r = readReq(project, id);
		if (!r || r.workerTier === tier) return;
		r.workerTier = tier;
		writeReq(r);
	}

	/** When the verifier was last given the requirement: the watch (lib/watchdog.ts) looks for a report after it. */
	function markVerifyStarted(project: string, id: string) {
		const r = readReq(project, id);
		if (!r) return;
		r.verifyStarted = clock().toISOString();
		writeReq(r);
	}

	pi.registerTool({
		name: "worker_start",
		label: "Worker start",
		description:
			"Start the requirement's worker in its worktree (the one req_worktree made and the board records; you do not give a folder), with the contract (REQ.md) as its task. Before the first start it runs the preflight in the untouched worktree (the project's preflight commands and its gate): when any fails no worker is started and every failure is listed, for you to report at once. When it already runs there, the brief is sent to it instead (to send it back to fix something). Create the worktree with req_worktree first. tier: fast (the cheap model) for mechanical work with a clear contract: docs, adding tests, small local changes; standard for the rest. Left out: the tier it last ran on (standard the first time). A fast worker goes back to standard after " +
			`${FAST_MAX_FAILS} failed acceptance rounds in a row. A different tier than the running worker's ends it and starts it again on the other model (the worktree keeps its files and commits).`,
		parameters: Type.Object({
			id: Type.String({ description: "Requirement id" }),
			brief: Type.Optional(Type.String({ description: "Anything to add to the contract, or what to fix when it runs already" })),
			tier: Type.Optional(Type.Union([Type.Literal("fast"), Type.Literal("standard")], { description: "fast: the cheap model, for mechanical work; standard: the worker model" })),
			skipPreflight: Type.Optional(Type.String({ description: "Only when the preflight failed and the person decided to start anyway: their words. Recorded and reported to them" })),
		}),
		async execute(_id, p, signal, _onUpdate, ctx) {
			return startInWorktree("worker", ctx.cwd, p.id, p.brief, p.tier, undefined, { ctx, signal, skipPreflight: p.skipPreflight });
		},
	});

	pi.registerTool({
		name: "reviewer_start",
		label: "Reviewer start",
		description:
			"Start the requirement's reviewer in its worktree (as the board records it; you do not give a folder). When it already runs there, the brief is sent to it instead. " +
			"When the person set review.smallChangeLines and the branch changes at most that many lines, in no sensitive path and without weakened tests, no reviewer is started and the result says so: go on with the verifier's result. force=true starts one anyway.",
		parameters: Type.Object({
			id: Type.String({ description: "Requirement id" }),
			brief: Type.Optional(Type.String({ description: "What to look at in particular" })),
			force: Type.Optional(Type.Boolean({ description: "Start a reviewer even for a change small enough to go without one" })),
		}),
		async execute(_id, p, _signal, _onUpdate, ctx) {
			return startInWorktree("reviewer", ctx.cwd, p.id, p.brief, undefined, p.force);
		},
	});

	pi.registerTool({
		name: "verifier_start",
		label: "Verifier start",
		description:
			"Start the requirement's verifier (acceptance) in its worktree, as the board records it. It did not write the code: it runs the tests, starts the service when the project says how, exercises every item of the definition of done (in a browser with the webwright skill where an item is about a page), and records the result with verify_report, which tells you. open_pr needs its pass at the commit being opened, so after the worker changes anything, verify again. When it already runs there, the brief is sent to it instead.",
		parameters: Type.Object({
			id: Type.String({ description: "Requirement id" }),
			brief: Type.Optional(Type.String({ description: "What changed since the last round, or what to look at in particular" })),
		}),
		async execute(_id, p, _signal, _onUpdate, ctx) {
			return startInWorktree("verifier", ctx.cwd, p.id, p.brief);
		},
	});

	pi.registerTool({
		name: "terminals",
		label: "Terminals",
		description: "List the agents in herdr: name, address, status (working, blocked, done…) and folder. Use it to tell the person which pane waits for a permission.",
		parameters: Type.Object({}),
		async execute() {
			const r = await hc(["ls"], 30_000);
			if (r.code !== 0) throw unreachable(r) ? notInHerdr(hcError(r).message) : new Error(`hc ls 失敗：${hcError(r).message}`);
			let list: { name?: string; address?: string; status?: string; state?: string; cwd?: string }[] = [];
			try {
				list = (JSON.parse(r.stdout) as { terminals?: typeof list }).terminals ?? [];
			} catch {
				return text(r.stdout.trim() || "（hc ls 沒有輸出）");
			}
			if (!list.length) return text("herdr 裡沒有 agent。");
			return text(list.map((t) => `- ${t.name ?? "?"}（${t.address ?? "?"}）${t.status ?? t.state ?? ""}　${t.cwd ?? ""}`).join("\n"));
		},
	});
}

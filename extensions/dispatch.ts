/**
 * dispatch: how the dispatcher hands work on, now that it has no bash (extensions/roles.ts).
 *
 *   owner_dispatch(project, request)  tell the project's owner (hc send), or start it in the project (hc run … pi-owner)
 *   agent_send(name, text)            a message to an owner, an assistant or the admin (hc send)
 *   terminals()                       the agents in herdr (hc ls)
 *   worker_start(id, brief?)          (owner) the requirement's worker, in its worktree as the board has it
 *   reviewer_start(id, brief?)        (owner) its reviewer, there too
 *   verifier_start(id, brief?)        (owner) its verifier (acceptance, lib/acceptance.ts), there too
 *
 * Every hc call is waited for, so a failure comes back as an error naming its cause (not in herdr / hc not
 * running, no such project, the name taken by something else, the start failed), never as a reason for the
 * dispatcher to do the work itself. Each dispatch is written to the ledger.
 * Requests that belong to no project go to an assistant with task_start (extensions/tasks.ts).
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { basename, join } from "node:path";
import { agentName, appendLedger, clock, getRole, officePrefix, ownerOf, realPath, slug, TASK_DIR } from "./lib/common.ts";
import { readReq, writeReq } from "./lib/board-store.ts";
import { loadProject } from "./lib/project.ts";
import { projectPath } from "./lib/dispatch.ts";
import { checkoutOf } from "./lib/main-checkout.ts";
import { testChangesIn, testNote } from "./lib/test-changes.ts";

/** Why a dispatch did not happen. */
export type DispatchFailure = "not_in_herdr" | "unknown_project" | "name_conflict" | "start_failed";

/** Who each role may message: the dispatcher owners, task assistants and the admin; the owner its workers, reviewers and verifiers. */
const SEND_TO: Record<string, RegExp> = { dispatcher: /^(owner|a|admin)-/, owner: /^(w|r|v)-/ };

class Failed extends Error {
	constructor(kind: DispatchFailure, message: string) {
		super(`${message}\n（${kind}：不要自己做，把原因告訴使用者。）`);
	}
}

const text = (t: string) => ({ content: [{ type: "text" as const, text: t }], details: {} });

/** hc's own error ({"error":{"kind","message"}} on stderr), or what it printed. */
function hcError(r: { stdout: string; stderr: string }): { kind?: string; message: string } {
	const out = r.stderr.trim() || r.stdout.trim();
	try {
		const e = (JSON.parse(out.split("\n").at(-1) ?? "") as { error?: { kind?: string; message?: string } }).error;
		if (e) return { kind: e.kind, message: e.message ?? out };
	} catch {}
	return { message: out };
}

export default function dispatchTools(pi: ExtensionAPI) {
	const hc = (args: string[], timeout = 60_000) => pi.exec("hc", args, { timeout });
	/** hc missing or its server not answering: herdr is not running here. */
	const unreachable = (r: { code: number; stderr: string; killed: boolean }) => r.killed || /ENOENT/.test(r.stderr) || r.code === 127;
	const notInHerdr = (detail: string) => new Failed("not_in_herdr", `herdr 沒有在跑，或總管不在 herdr 裡（${detail}）。請使用者在 Herdr App 開分頁執行 pi-dispatcher。`);

	pi.registerTool({
		name: "owner_dispatch",
		label: "Owner dispatch",
		description:
			"Hand a project's request to its owner (owner-<project>): sent to it when it runs, else it is started in the project's checkout. The only way to get project work done: you do not change files or run commands. request: the person's words in full, with the background and limits you know. Fails with the reason (not in herdr, no such project, the name taken, the start failed); then tell the person, do not do the work.",
		parameters: Type.Object({
			project: Type.String({ description: "The project key, as projects_list shows it" }),
			request: Type.String({ description: "The request, in full" }),
		}),
		async execute(_id, p) {
			const project = slug(p.project);
			const request = p.request.trim();
			const record = (ok: boolean, extra: Record<string, unknown>) => appendLedger({ type: "dispatch", by: getRole(), project, ok, ...extra });
			try {
				if (!request) throw new Failed("start_failed", "需求內容是空的。");
				const path = projectPath(project);
				if (!path) throw new Failed("unknown_project", `找不到專案 ${p.project}（專案根目錄底下的 git repo）。用 projects_list 看有哪些專案；不屬於任何專案的事用 task_start。`);
				if (!process.env.HC_TERMINAL_ID) throw notInHerdr("沒有 HC_TERMINAL_ID");
				const name = ownerOf(project);
				const got = await hc(["get", name], 30_000);
				if (got.code === 0) {
					let cwd: string | undefined;
					try {
						cwd = (JSON.parse(got.stdout) as { cwd?: string }).cwd;
					} catch {}
					if (!cwd || realPath(cwd) !== realPath(path)) {
						throw new Failed("name_conflict", `herdr 裡已經有 ${name}，但它在 ${cwd ?? "（不明）"}，不是 ${path}。請使用者確認那是什麼，再決定要不要關掉它。`);
					}
					const sent = await hc(["send", name, request]);
					if (sent.code !== 0) {
						if (unreachable(sent)) throw notInHerdr(hcError(sent).message);
						throw new Failed("start_failed", `送不到 ${name}：${hcError(sent).message}`);
					}
					record(true, { to: name, action: "sent" });
					return text(`已把需求送給 ${project} 的負責人 ${name}（它已經在跑）。`);
				}
				const err = hcError(got);
				if (unreachable(got) || err.kind !== "not_found") throw notInHerdr(err.message);
				const run = await hc(["run", "--bg", "--outlive-parent", "--name", name, "--cwd", path, "pi-owner", request]);
				if (run.code !== 0) {
					const e = hcError(run);
					if (unreachable(run)) throw notInHerdr(e.message);
					if (/conflict|exists|taken|duplicate/i.test(`${e.kind ?? ""} ${e.message}`)) throw new Failed("name_conflict", `${name} 這個名稱已經被用了：${e.message}`);
					throw new Failed("start_failed", `啟動 ${name} 失敗：${e.message}`);
				}
				record(true, { to: name, action: "started" });
				return text(`已在 ${path} 啟動 ${project} 的負責人 ${name}，需求已交給它。它會經由 <hc from="…"> 回報。`);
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
	async function startInWorktree(kind: "worker" | "reviewer" | "verifier", cwd: string, id: string, brief: string | undefined) {
		const here = checkoutOf(cwd);
		const main = here?.mainTop ?? here?.top ?? cwd;
		const project = slug(basename(main));
		const r = readReq(project, id);
		if (!r) throw new Error(`找不到需求 ${project}/${id}。`);
		const wt = r.worktree ? checkoutOf(r.worktree) : undefined;
		if (!r.worktree || !wt) throw new Error(`需求 ${project}/${id} 還沒有 worktree：先用 req_worktree 建立。worker、reviewer 和驗收員只在需求的 worktree 裡工作。`);
		if (wt.main || wt.branch !== r.branch) {
			throw new Error(`${r.worktree} 不是需求 ${project}/${id} 的 worktree（${wt.main ? "是主 checkout" : `分支是 ${wt.branch || "（detached）"}，不是 ${r.branch}`}）。請使用者確認。`);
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
		const record = (ok: boolean, extra: Record<string, unknown>) => appendLedger({ type: "dispatch", by: getRole(), project, id, to: name, ok, ...extra });
		try {
			if (!process.env.HC_TERMINAL_ID) throw notInHerdr("沒有 HC_TERMINAL_ID");
			const got = await hc(["get", name], 30_000);
			if (got.code === 0) {
				let at: string | undefined;
				try {
					at = (JSON.parse(got.stdout) as { cwd?: string }).cwd;
				} catch {}
				if (!at || realPath(at) !== realPath(r.worktree)) throw new Failed("name_conflict", `herdr 裡已經有 ${name}，但它在 ${at ?? "（不明）"}，不是 ${r.worktree}。`);
				const sent = await hc(["send", name, brief?.trim() || task]);
				if (sent.code !== 0) throw unreachable(sent) ? notInHerdr(hcError(sent).message) : new Failed("start_failed", `送不到 ${name}：${hcError(sent).message}`);
				record(true, { action: "sent", cwd: r.worktree });
				if (kind === "verifier") markVerifyStarted(project, id);
				return text(`${name} 已經在 ${r.worktree} 跑，已把訊息送給它。`);
			}
			const err = hcError(got);
			if (unreachable(got) || err.kind !== "not_found") throw notInHerdr(err.message);
			const run = await hc(["run", "--bg", "--name", name, "--cwd", r.worktree, `pi-${kind}`, task]);
			if (run.code !== 0) throw unreachable(run) ? notInHerdr(hcError(run).message) : new Failed("start_failed", `啟動 ${name} 失敗：${hcError(run).message}`);
			record(true, { action: "started", cwd: r.worktree });
			if (kind === "verifier") markVerifyStarted(project, id);
			return text(`已在需求的 worktree ${r.worktree}（${r.branch}）啟動 ${name}。它會經由 <hc from="…"> 回報。`);
		} catch (e) {
			if (e instanceof Failed) record(false, { error: e.message.split("\n")[0] });
			throw e;
		}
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
			"Start the requirement's worker in its worktree (the one req_worktree made and the board records; you do not give a folder), with the contract (REQ.md) as its task. When it already runs there, the brief is sent to it instead (to send it back to fix something). Create the worktree with req_worktree first.",
		parameters: Type.Object({
			id: Type.String({ description: "Requirement id" }),
			brief: Type.Optional(Type.String({ description: "Anything to add to the contract, or what to fix when it runs already" })),
		}),
		async execute(_id, p, _signal, _onUpdate, ctx) {
			return startInWorktree("worker", ctx.cwd, p.id, p.brief);
		},
	});

	pi.registerTool({
		name: "reviewer_start",
		label: "Reviewer start",
		description: "Start the requirement's reviewer in its worktree (as the board records it; you do not give a folder). When it already runs there, the brief is sent to it instead.",
		parameters: Type.Object({
			id: Type.String({ description: "Requirement id" }),
			brief: Type.Optional(Type.String({ description: "What to look at in particular" })),
		}),
		async execute(_id, p, _signal, _onUpdate, ctx) {
			return startInWorktree("reviewer", ctx.cwd, p.id, p.brief);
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

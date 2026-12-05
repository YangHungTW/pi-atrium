/**
 * board: multi-project requirements.
 *
 *   ~/.pi/board/<project>/<requirement id>.json   one file per requirement
 *
 * Tools
 *   projects_list  (dispatcher)  git repos under PI_KIT_PROJECTS_ROOT, with a short description
 *   board          (everyone)    list requirements across projects
 *   req_update     (owner)       create a requirement / change its status; reports to the dispatcher
 *   req_define     (owner)       the contract: goal, guardrails, definition of done, checks, real constraints
 *   req_worktree   (owner)       the requirement's worktree, in herdr's worktree folder
 *   open_pr        (owner)       backpressure + size check + gate & checks + your approval, then push and open the PR
 *   req_verify     (dispatcher)  you confirm an environment was verified; unlocks the next environment's PR
 *   req_kill       (dispatcher)  you decide to kill a requirement or experiment
 * Command
 *   /status                      what needs you first, then the rest of the board
 *
 * Verification, deciding and killing are the bottlenecks once building is cheap, so the board is
 * built around them: every requirement has a written definition of done and checks, PRs carry
 * evidence, and new PRs stop when too many are already waiting for you.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import {
	absPath,
	appendLedger,
	BOARD_DIR,
	getRole,
	herdrBranchSlug,
	herdrWorktreesRoot,
	projectRoots,
	type Role,
	STATE_DIR,
	slug,
} from "./lib/common.ts";
import {
	awaitingPerson,
	ID_RE,
	isOpen,
	listReqs,
	overdueExperiment,
	readReq,
	renderBoard,
	type Requirement,
	STATUS_LABEL,
	STATUSES,
	recordEvidence,
	type Status,
	writeReq,
} from "./lib/board-store.ts";
import { runGate } from "./lib/gate-core.ts";
import { loadProject, mainCheckout, matchesGlob } from "./lib/project.ts";

const DISPATCHER_FILE = join(STATE_DIR, "dispatcher.json");

// --- herdr messaging (best effort, never blocks the tool) -------------------------

function dispatcherAddress(): string | undefined {
	try {
		const d = JSON.parse(readFileSync(DISPATCHER_FILE, "utf8")) as { address?: string };
		return d.address;
	} catch {
		return undefined;
	}
}

function hcSend(pi: ExtensionAPI, to: string | undefined, text: string): string {
	if (!to) return "（沒有可回報的對象：總管沒有在 herdr 裡執行）";
	if (to === process.env.HC_TERMINAL_ID) return "";
	void pi
		.exec("hc", ["send", to, text], { timeout: 90_000 })
		.then((r) => appendLedger({ type: "report", to, ok: r.code === 0, text: text.slice(0, 200) }))
		.catch(() => appendLedger({ type: "report", to, ok: false, text: text.slice(0, 200) }));
	return `已回報給 ${to}`;
}

// --- tools -----------------------------------------------------------------------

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

	async function currentProject(cwd: string): Promise<{ name: string; path: string }> {
		const main = (await mainCheckout(exec, cwd)) ?? cwd;
		return { name: slug(basename(main)), path: main };
	}

	pi.on("session_start", async (_event, ctx) => {
		if (role !== "dispatcher" || !process.env.HC_TERMINAL_ID) return;
		mkdirSync(STATE_DIR, { recursive: true, mode: 0o700 });
		writeFileSync(
			DISPATCHER_FILE,
			JSON.stringify({ address: process.env.HC_TERMINAL_ID, cwd: ctx.cwd, since: new Date().toISOString() }),
			{ mode: 0o600 },
		);
	});

	// projects_list ----------------------------------------------------------------
	pi.registerTool({
		name: "projects_list",
		label: "Projects",
		description:
			"List the projects (git repos directly inside the projects root folders) with a short description from README / AGENTS.md, the herdr owner name and open requirement count. Use it to decide which project a request belongs to.",
		parameters: Type.Object({}),
		async execute() {
			const rows: string[] = [];
			for (const root of projectRoots()) {
				if (!existsSync(root)) {
					rows.push(`（找不到專案根目錄 ${root}）`);
					continue;
				}
				for (const name of readdirSync(root).sort()) {
					const path = join(root, name);
					if (name.startsWith(".") || name.endsWith(".wt")) continue;
					let isDir = false;
					try {
						isDir = statSync(path).isDirectory() && statSync(join(path, ".git")).isDirectory();
					} catch {
						continue;
					}
					if (!isDir) continue;
					const key = slug(name);
					const remote = (await exec("git", ["-C", path, "remote", "get-url", "origin"], { timeout: 5000 })).stdout.trim();
					const desc = describe(path);
					const open = listReqs(key).filter(isOpen).length;
					rows.push(`- ${key}　${path}${remote ? `　(${remote})` : ""}\n  負責人：owner-${key}　進行中需求：${open}\n  ${desc}`);
				}
			}
			return { content: [{ type: "text", text: rows.join("\n") || "沒有找到任何專案。" }], details: {} };
		},
	});

	// board ------------------------------------------------------------------------
	pi.registerTool({
		name: "board",
		label: "Board",
		description:
			"List requirements across projects with their stage, PR links and verification evidence. view=attention lists only what waits for the person (plans to approve, blocked work, PRs to verify, experiments past their kill date) — start with that.",
		parameters: Type.Object({
			project: Type.Optional(Type.String({ description: "Project name (as in projects_list)" })),
			view: Type.Optional(Type.String({ description: "attention (what waits for the person), open (default) or all" })),
		}),
		async execute(_id, params) {
			const all = listReqs(params.project);
			if (params.view === "attention") return text(renderAttention(all));
			const reqs = params.view === "all" ? all : all.filter(isOpen);
			return { content: [{ type: "text", text: renderBoard(reqs) }], details: { count: reqs.length } };
		},
	});

	// req_update -------------------------------------------------------------------
	pi.registerTool({
		name: "req_update",
		label: "Requirement update",
		description:
			"Create a requirement in this project or move it to a new status, with a one-line note. Every call is reported to the dispatcher, so call it at every stage change, when blocked, and when you need a decision. Statuses: queued (accepted, waiting for a free slot), planning, plan_review (needs req_define first; wait for the person's approval), implementing, verifying, in_pr (open_pr sets this), blocked, done (only after the last environment's PR is merged), cancelled (duplicate / no longer needed). Killing is the person's decision: ask for it with status=blocked; the dispatcher records it with req_kill.",
		parameters: Type.Object({
			id: Type.String({ description: "Requirement id, lowercase, e.g. 20261204-coupon-expiry" }),
			status: Type.String({ description: `One of: ${STATUSES.join(", ")}` }),
			note: Type.String({ description: "One or two lines for the person: what happened, what is needed" }),
			title: Type.Optional(Type.String({ description: "Required when creating the requirement" })),
			worktree: Type.Optional(Type.String({ description: "The requirement's worktree path, once created" })),
		}),
		async execute(_id, params, _signal, _onUpdate, ctx) {
			if (role !== "owner" && role !== "solo") return text("只有專案負責人能更新需求。");
			if (!ID_RE.test(params.id)) return text(`需求 id 格式不對：${params.id}（小寫英數與 -，3 到 64 字）`);
			if (!(STATUSES as readonly string[]).includes(params.status)) return text(`狀態不對：${params.status}。可用：${STATUSES.join(", ")}`);
			const status = params.status as Status;
			if (status === "killed") return text("殺掉是使用者的決定。請用 status=blocked 回報殺掉的理由，由總管請使用者決定。");
			const proj = await currentProject(ctx.cwd);
			const now = new Date().toISOString();
			let r = readReq(proj.name, params.id);
			if (!r) {
				if (!params.title) return text("建立新需求時要給 title。");
				r = {
					id: params.id,
					project: proj.name,
					projectPath: proj.path,
					title: params.title,
					status,
					branch: `req/${params.id}`,
					owner: process.env.HC_TERMINAL_ID,
					created: now,
					updated: now,
					prs: {},
					verified: {},
					history: [],
				};
			}
			if ((status === "plan_review" || status === "implementing") && !r.spec) {
				return text("還沒有完成定義。請先用 req_define 寫下目標、護欄、驗收條件和檢查方式。");
			}
			if (!isOpen(r) && r.status !== "done") return text(`這個需求已經${STATUS_LABEL[r.status]}，不能再更新。`);
			if (status === "done") {
				const project = await loadProject(exec, r.worktree ?? proj.path);
				const last = project.config.environments.at(-1)?.name;
				const pr = last ? r.prs[last] : undefined;
				if (!pr) return text(`還不能標記完成：${last ?? "最後一個環境"} 的 PR 還沒開。`);
				const state = await exec("gh", ["pr", "view", pr.url, "--json", "state", "-q", ".state"], { timeout: 30_000 });
				if (state.code === 0 && state.stdout.trim() !== "MERGED") {
					return text(`還不能標記完成：${pr.url} 的狀態是 ${state.stdout.trim()}，要 merge 之後才算完成。`);
				}
			}
			if (params.title) r.title = params.title;
			if (params.worktree) r.worktree = absPath(ctx.cwd, params.worktree);
			// work going back after a PR was opened, or after done, is the slop signal
			const back: Status[] = ["planning", "implementing", "verifying"];
			if ((r.status === "in_pr" || r.status === "done") && back.includes(status)) r.rework = (r.rework ?? 0) + 1;
			r.status = status;
			r.updated = now;
			r.history.push({ ts: now, status, note: params.note, by: role });
			writeReq(r);
			appendLedger({ type: "req", project: r.project, id: r.id, status: r.status });
			const sent = hcSend(pi, dispatcherAddress(), `[${r.project}] ${r.id}「${r.title}」：${STATUS_LABEL[r.status]}。${params.note}`);
			return text(`已更新 ${r.project}/${r.id} → ${STATUS_LABEL[r.status]}。${sent}`);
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
				if (Date.parse(`${params.killBy}T23:59:59`) < Date.now()) return text("殺掉日期不能在過去。");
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
			const now = new Date().toISOString();
			r.updated = now;
			const changed = before ? "修改了完成定義" : "寫下完成定義";
			r.history.push({ ts: now, status: r.status, note: changed, by: role });
			writeReq(r);
			await excludeTaskDir(proj.path);
			const reqMd = join(proj.path, ".pi-task", "req", r.id, "REQ.md");
			mkdirSync(dirname(reqMd), { recursive: true });
			writeFileSync(reqMd, renderReqMd(r));
			appendLedger({ type: "req-define", project: r.project, id: r.id, kind, checks: r.spec.checks.length });
			let sent = "";
			if (before && ["implementing", "verifying", "in_pr"].includes(r.status)) {
				sent = hcSend(pi, dispatcherAddress(), `[${r.project}] ${r.id}「${r.title}」：實作開始後${changed}。新的驗收條件：${done.join("；")}`);
			}
			return text(`已${changed}：${reqMd}${r.spec.checks.length ? `\n${r.spec.checks.length} 個檢查指令第一次執行時會請使用者核准。` : "\n沒有自動檢查：驗證只能靠 review 與人工確認。"}${sent ? `\n${sent}` : ""}`);
		},
	});

	// req_worktree -------------------------------------------------------------------
	pi.registerTool({
		name: "req_worktree",
		label: "Requirement worktree",
		description:
			"Create the requirement's git worktree (branch req/<id> from the project's branchFrom) in herdr's worktree folder, so it also shows in Herdr App under the repo. Records it on the board. Returns the path; start the worker there. Safe to call again: returns the existing worktree.",
		parameters: Type.Object({ id: Type.String({ description: "Requirement id (create it with req_update first)" }) }),
		async execute(_id, params, _signal, _onUpdate, ctx) {
			if (role !== "owner" && role !== "solo") return text("只有專案負責人能建立需求的 worktree。");
			const proj = await currentProject(ctx.cwd);
			const r = readReq(proj.name, params.id);
			if (!r) return text(`找不到需求 ${proj.name}/${params.id}，請先用 req_update 建立。`);
			if (r.worktree && existsSync(r.worktree)) return text(`worktree 已經存在：${r.worktree}（分支 ${r.branch}）`);

			const project = await loadProject(exec, proj.path);
			if (project.error) return text(project.error);
			const from = project.config.branchFrom;
			const path = join(herdrWorktreesRoot(), basename(proj.path), herdrBranchSlug(r.branch));
			if (existsSync(path)) return text(`${path} 已經存在但不是這個需求記錄的 worktree，請使用者確認後再處理。`);

			const fetched = await exec("git", ["-C", proj.path, "fetch", "origin", from], { timeout: 120_000 });
			const start = fetched.code === 0 ? `origin/${from}` : from;
			const hasBranch = (await exec("git", ["-C", proj.path, "show-ref", "--verify", "--quiet", `refs/heads/${r.branch}`])).code === 0;
			mkdirSync(dirname(path), { recursive: true });
			const add = hasBranch
				? ["-C", proj.path, "worktree", "add", path, r.branch]
				: ["-C", proj.path, "worktree", "add", "--no-track", "-b", r.branch, path, start];
			const res = await exec("git", add, { timeout: 600_000 });
			if (res.code !== 0) return text(`git worktree add 失敗：${res.stdout}`);

			await excludeTaskDir(proj.path);

			// show it in Herdr App: an unnamed space nests under its repo (best effort)
			let space = "";
			if (process.env.HC_TERMINAL_ID) {
				const s = await exec("herdr-app", ["do", "space.new", "--folder", path], { timeout: 15_000 }).catch(() => undefined);
				space = s && s.code === 0 ? "，已在 Herdr App 開好 space" : "";
			}

			const now = new Date().toISOString();
			r.worktree = path;
			r.updated = now;
			r.history.push({ ts: now, status: r.status, note: `worktree：${path}（${r.branch}，從 ${start}）`, by: role });
			writeReq(r);
			appendLedger({ type: "worktree", project: r.project, id: r.id, path, from: start });
			return text(`已建立 worktree：${path}\n分支：${r.branch}（從 ${start}）${space}`);
		},
	});

	// open_pr ----------------------------------------------------------------------
	pi.registerTool({
		name: "open_pr",
		label: "Open PR",
		description:
			"Open the pull request of a requirement for one environment (e.g. staging, then prod). Checks: a definition of done exists, environments in order (the previous one must be verified by the person), not too many PRs already waiting for the person, no uncommitted changes, PR size within the project limit, the project gate and the requirement's checks pass (recorded as evidence). Then the person approves, and it pushes the branch and runs gh pr create. If the PR is too large, split the requirement instead.",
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
			const project = await loadProject(exec, wt);
			if (project.error) return text(project.error);
			const envs = project.config.environments;
			const idx = envs.findIndex((e) => e.name === params.env);
			if (idx < 0) return text(`沒有 ${params.env} 這個環境。可用：${envs.map((e) => e.name).join("、")}`);
			const env = envs[idx]!;
			if (r.prs[env.name]) return text(`${env.name} 的 PR 已經開過：${r.prs[env.name]!.url}`);
			const prev = envs[idx - 1];
			if (prev && !r.verified[prev.name]) {
				return text(`還不能開 ${env.name} PR：${prev.name} 還沒有經過使用者確認驗證通過。請回報總管，等使用者核准。`);
			}

			// Backpressure: verification is the bottleneck. Do not pile up PRs nobody has checked yet.
			const limitWaiting = Number(process.env.PI_KIT_MAX_AWAITING ?? 3);
			const waiting = listReqs().filter((x) => !(x.project === r.project && x.id === r.id) && awaitingPerson(x).length > 0);
			if (waiting.length >= limitWaiting) {
				const list = waiting.map((x) => `${x.project}/${x.id}（${awaitingPerson(x).join("、")}）`).join("、");
				hcSend(
					pi,
					dispatcherAddress(),
					`[${r.project}] ${r.id}「${r.title}」準備好開 ${env.name} PR，但已經有 ${waiting.length} 個 PR 在等你驗證（上限 ${limitWaiting}）：${list}。請先驗證、要求修改或殺掉其中幾個。`,
				);
				return text(
					`驗證佇列已滿：已有 ${waiting.length} 個 PR 在等使用者驗證（上限 ${limitWaiting}），先不開新的。已通知總管。等有空位再呼叫 open_pr；這段期間可以處理其他需求的規劃或實作。`,
				);
			}

			const dirty = await exec("git", ["-C", wt, "status", "--porcelain", "--untracked-files=no"], { timeout: 10_000 });
			if (dirty.stdout.trim()) return text(`worktree 有未 commit 的變更，請先讓 worker commit：\n${dirty.stdout.trim()}`);

			const fetch = await exec("git", ["-C", wt, "fetch", "origin", env.base], { timeout: 120_000 });
			if (fetch.code !== 0) return text(`git fetch origin ${env.base} 失敗：${fetch.stdout}`);
			const numstat = await exec("git", ["-C", wt, "diff", "--numstat", `origin/${env.base}...HEAD`], { timeout: 30_000 });
			if (numstat.code !== 0) return text(`算不出 diff：${numstat.stdout}`);
			const size = measure(numstat.stdout, project.config.prLimit.exclude);
			const limit = project.config.prLimit;
			if (size.files === 0) return text(`跟 origin/${env.base} 比沒有任何變更，不需要開 PR。`);
			if (size.lines > limit.maxLines || size.files > limit.maxFiles) {
				appendLedger({ type: "pr-too-large", project: r.project, id: r.id, env: env.name, ...size });
				return text(
					`PR 太大，不開：${size.lines} 行 / ${size.files} 個檔案（上限 ${limit.maxLines} 行 / ${limit.maxFiles} 個檔案，不計 ${size.excluded} 個排除檔）。\n請把需求拆成幾個可以獨立上線的小需求（各自的 req 分支與 worktree），用 req_update 回報拆分提案（status=blocked），等使用者決定。`,
				);
			}

			const gate = await runGate(pi, wt, ctx, signal, { key: `req:${r.project}/${r.id}`, commands: r.spec.checks });
			recordEvidence(r, wt, gate);
			if (!gate.pass) return text(`檢查沒過，不開 PR：\n${gate.report}`);

			const title = `[${env.name}] ${params.title}`;
			if (!ctx.hasUI) return text("沒有互動介面，無法請使用者核准 push 與開 PR。");
			const ok = await ctx.ui.confirm(
				`開 ${env.name} PR：${r.project} ${r.branch} → ${env.base}`,
				`${title}\n+${size.added} / -${size.deleted}，${size.files} 個檔案（上限 ${limit.maxLines} 行 / ${limit.maxFiles} 檔）\n閘門：通過${
					gate.reqChecks ? `　需求檢查：${gate.reqChecks.passed}/${gate.reqChecks.total}` : "　（沒有自動化的需求檢查）"
				}\n\n完成定義：\n${r.spec.done.map((d) => `- ${d}`).join("\n")}\n\n${params.body.split("\n").slice(0, 15).join("\n")}`,
				{ blockedKind: "permission" },
			);
			appendLedger({ type: "pr-approval", project: r.project, id: r.id, env: env.name, decision: ok ? "approved" : "denied" });
			if (!ok) return text("使用者沒有核准開 PR。");

			const push = await exec("git", ["-C", wt, "push", "-u", "origin", `HEAD:${r.branch}`], { timeout: 120_000 });
			if (push.code !== 0) return text(`push 失敗：${push.stdout}`);
			const bodyFile = join(tmpdir(), `pi-kit-pr-${process.pid}-${Date.now()}.md`);
			writeFileSync(bodyFile, `${params.body}\n\n${prFooter(r, env.name, gate.commit, gate.reqChecks)}`, { mode: 0o600 });
			const gh = await exec(
				"gh",
				["pr", "create", "--base", env.base, "--head", r.branch, "--title", title, "--body-file", bodyFile],
				{ cwd: wt, timeout: 120_000 },
			);
			const url = gh.stdout.trim().split("\n").filter(Boolean).at(-1) ?? "";
			if (gh.code !== 0 || !/^https?:\/\//.test(url)) return text(`分支已 push，但 gh pr create 失敗：${gh.stdout}`);

			const now = new Date().toISOString();
			r.prs[env.name] = { url, base: env.base, opened: now, lines: size.lines, files: size.files, commit: gate.commit };
			r.status = "in_pr";
			r.updated = now;
			r.history.push({ ts: now, status: "in_pr", note: `${env.name} PR：${url}`, by: role });
			writeReq(r);
			const next = envs[idx + 1];
			const sent = hcSend(
				pi,
				dispatcherAddress(),
				`[${r.project}] ${r.id}「${r.title}」：${env.name} PR 已開 ${url}（+${size.added}/-${size.deleted}，${size.files} 檔）。${
					next ? `${env.name} 驗證沒問題後，請告訴總管，才會開 ${next.name} PR。` : "merge 之後就完成。"
				}`,
			);
			return text(`已開 ${env.name} PR：${url}。${sent}`);
		},
	});

	// req_verify -------------------------------------------------------------------
	pi.registerTool({
		name: "req_verify",
		label: "Verify environment",
		description:
			"Record that the person verified a requirement in an environment (e.g. staging). Asks the person to confirm; only then is the next environment's PR unlocked. Never call it on an agent's word, only when the person says so.",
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
			if (!ctx.hasUI) return text("沒有互動介面，無法請使用者確認。");
			const ok = await ctx.ui.confirm(
				`確認 ${params.env} 驗證通過？`,
				`${r.project} / ${r.id}\n${r.title}\n${r.prs[params.env]!.url}`,
				{ blockedKind: "permission" },
			);
			appendLedger({ type: "verify", project: r.project, id: r.id, env: params.env, decision: ok ? "approved" : "denied" });
			if (!ok) return text("使用者沒有確認。");
			const now = new Date().toISOString();
			r.verified[params.env] = now;
			r.updated = now;
			r.history.push({ ts: now, status: r.status, note: `使用者確認 ${params.env} 驗證通過`, by: role });
			writeReq(r);
			const sent = hcSend(
				pi,
				`owner-${r.project}`,
				`使用者已確認 ${r.id} 在 ${params.env} 驗證通過。請繼續下一個環境的 PR，或在最後一個環境 merge 後標記完成。`,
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
			if (!ctx.hasUI) return text("沒有互動介面，無法請使用者確認。");
			const ok = await ctx.ui.confirm(
				`殺掉 ${r.project} / ${r.id}？`,
				`${r.title}\n理由：${params.reason}${r.spec?.metric ? `\n指標：${r.spec.metric}` : ""}${
					Object.keys(r.prs).length ? `\n會請負責人關閉：${Object.values(r.prs).map((p) => p.url).join("、")}` : ""
				}`,
				{ blockedKind: "permission" },
			);
			appendLedger({ type: "kill", project: r.project, id: r.id, decision: ok ? "approved" : "denied", reason: params.reason });
			if (!ok) return text("使用者沒有確認殺掉。");
			const now = new Date().toISOString();
			r.status = "killed";
			r.killed = { at: now, reason: params.reason };
			r.updated = now;
			r.history.push({ ts: now, status: "killed", note: `使用者決定殺掉：${params.reason}`, by: role });
			writeReq(r);
			const sent = hcSend(
				pi,
				`owner-${r.project}`,
				`使用者決定殺掉 ${r.id}（${params.reason}）。請停掉它的 worker，關閉還開著的 PR（gh pr close），問使用者要不要移除 worktree；如果是因為 agent 做不到，用 impossible 記下來。`,
			);
			return text(`已殺掉 ${r.project}/${r.id}。${sent}`);
		},
	});

	// /status ----------------------------------------------------------------------
	pi.registerCommand("status", {
		description: "What waits for you, then the board (add 'all' to include closed ones)",
		handler: async (args, ctx: ExtensionContext) => {
			const all = listReqs();
			const rest = args.trim() === "all" ? all : all.filter(isOpen);
			ctx.ui.notify(`${renderAttention(all)}\n\n── 看板 ──\n${renderBoard(rest)}`, "info");
		},
	});
}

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

export function measure(numstat: string, exclude: string[]) {
	let added = 0;
	let deleted = 0;
	let files = 0;
	let excluded = 0;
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
		files++;
		added += a === "-" ? 0 : Number(a);
		deleted += d === "-" ? 0 : Number(d);
	}
	return { added, deleted, lines: added + deleted, files, excluded };
}

/** What waits for the person, most urgent first. Verification is the bottleneck: show it first. */
export function renderAttention(reqs: Requirement[]): string {
	const open = reqs.filter(isOpen);
	const sections: [string, string[]][] = [
		["等你驗證的 PR", open.filter((r) => awaitingPerson(r).length).map((r) => `[${r.project}] ${r.id}　${r.title}：${awaitingPerson(r).map((e) => `${e} ${r.prs[e]!.url}`).join("、")}`)],
		["已過殺掉日期的實驗", open.filter((r) => overdueExperiment(r) !== undefined).map((r) => `[${r.project}] ${r.id}　${r.title}：過期 ${overdueExperiment(r)} 天，指標：${r.spec!.metric}`)],
		["計畫待你確認", open.filter((r) => r.status === "plan_review").map((r) => `[${r.project}] ${r.id}　${r.title}${r.spec ? `：${r.spec.goal}` : ""}`)],
		["卡住，需要你決定", open.filter((r) => r.status === "blocked").map((r) => `[${r.project}] ${r.id}　${r.title}：${r.history.at(-1)?.note ?? ""}`)],
	];
	const lines = sections.filter(([, items]) => items.length).map(([title, items]) => `■ ${title}（${items.length}）\n${items.map((i) => `  • ${i}`).join("\n")}`);
	return lines.length ? lines.join("\n") : "目前沒有在等你的事。";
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

function prFooter(r: Requirement, env: string, commit: string, reqChecks?: { passed: number; total: number }): string {
	const s = r.spec!;
	return `---
### 完成定義
${s.done.map((d) => `- ${d}`).join("\n")}

### 驗證證據
- 專案閘門：通過
- 需求檢查：${reqChecks ? `${reqChecks.passed}/${reqChecks.total} 通過` : "無自動檢查"}${s.checks.length ? `\n${s.checks.map((c) => `  - \`${c}\``).join("\n")}` : ""}
- commit：${commit.slice(0, 12)}
${s.kind === "experiment" ? `\n### 實驗\n- 指標：${s.metric}\n- 影響範圍：${s.scope}\n- 殺掉日期：${s.killBy}\n` : ""}
需求：${r.project}/${r.id}　環境：${env}
`;
}

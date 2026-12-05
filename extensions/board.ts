/**
 * board: multi-project requirements.
 *
 *   ~/.pi/board/<project>/<requirement id>.json   one file per requirement
 *
 * Tools
 *   projects_list  (dispatcher)  git repos under PI_KIT_PROJECTS_ROOT, with a short description
 *   board          (everyone)    list requirements across projects
 *   req_update     (owner)       create a requirement / change its status; reports to the dispatcher
 *   req_worktree   (owner)       the requirement's worktree, in herdr's worktree folder
 *   open_pr        (owner)       size check + gate + your approval, then push and open the PR for one environment
 *   req_verify     (dispatcher)  you confirm an environment was verified; unlocks the next environment's PR
 * Command
 *   /status                      the board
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
import { runGate } from "./lib/gate-core.ts";
import { loadProject, mainCheckout, matchesGlob } from "./lib/project.ts";

export const STATUSES = ["planning", "plan_review", "implementing", "verifying", "in_pr", "blocked", "done", "cancelled"] as const;
export type Status = (typeof STATUSES)[number];

const STATUS_LABEL: Record<Status, string> = {
	planning: "規劃中",
	plan_review: "計畫待你確認",
	implementing: "實作中",
	verifying: "驗證中（閘門 / review）",
	in_pr: "PR 階段",
	blocked: "卡住，需要你決定",
	done: "完成",
	cancelled: "已取消",
};

export interface PrInfo {
	url: string;
	base: string;
	opened: string;
	lines: number;
	files: number;
}

export interface Requirement {
	id: string;
	project: string;
	projectPath: string;
	title: string;
	status: Status;
	branch: string;
	worktree?: string;
	owner?: string;
	created: string;
	updated: string;
	prs: Record<string, PrInfo>;
	verified: Record<string, string>;
	history: { ts: string; status: Status; note: string; by: Role }[];
}

const ID_RE = /^[a-z0-9][a-z0-9-]{2,63}$/;
const DISPATCHER_FILE = join(STATE_DIR, "dispatcher.json");

// --- storage ---------------------------------------------------------------------

function reqFile(project: string, id: string): string {
	return join(BOARD_DIR, project, `${id}.json`);
}

export function readReq(project: string, id: string): Requirement | undefined {
	try {
		return JSON.parse(readFileSync(reqFile(project, id), "utf8")) as Requirement;
	} catch {
		return undefined;
	}
}

function writeReq(r: Requirement): void {
	mkdirSync(join(BOARD_DIR, r.project), { recursive: true, mode: 0o700 });
	writeFileSync(reqFile(r.project, r.id), JSON.stringify(r, null, 2), { mode: 0o600 });
}

export function listReqs(project?: string): Requirement[] {
	if (!existsSync(BOARD_DIR)) return [];
	const projects = project ? [project] : readdirSync(BOARD_DIR).filter((p) => statSync(join(BOARD_DIR, p)).isDirectory());
	const out: Requirement[] = [];
	for (const p of projects) {
		const dir = join(BOARD_DIR, p);
		if (!existsSync(dir)) continue;
		for (const f of readdirSync(dir).filter((f) => f.endsWith(".json"))) {
			const r = readReq(p, f.slice(0, -5));
			if (r) out.push(r);
		}
	}
	return out.sort((a, b) => b.updated.localeCompare(a.updated));
}

function stageText(r: Requirement, envs: string[] = []): string {
	if (r.status !== "in_pr") return STATUS_LABEL[r.status];
	const parts: string[] = [];
	for (const env of envs.length ? envs : Object.keys(r.prs)) {
		if (r.verified[env]) parts.push(`${env} 已驗證`);
		else if (r.prs[env]) parts.push(`${env} PR 已開，等驗證`);
	}
	return parts.join("，") || STATUS_LABEL[r.status];
}

function renderBoard(reqs: Requirement[]): string {
	if (!reqs.length) return "看板上沒有需求。";
	return reqs
		.map((r) => {
			const prs = Object.entries(r.prs)
				.map(([env, p]) => `${env}: ${p.url}`)
				.join("　");
			return `• [${r.project}] ${r.id}　${r.title}\n  ${stageText(r)}　（${r.updated.slice(0, 16).replace("T", " ")}）${prs ? `\n  ${prs}` : ""}`;
		})
		.join("\n");
}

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
					const open = listReqs(key).filter((r) => r.status !== "done" && r.status !== "cancelled").length;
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
		description: "List requirements across projects with their stage and PR links.",
		parameters: Type.Object({
			project: Type.Optional(Type.String({ description: "Project name (as in projects_list)" })),
			includeClosed: Type.Optional(Type.Boolean({ description: "Include done and cancelled requirements" })),
		}),
		async execute(_id, params) {
			const reqs = listReqs(params.project).filter((r) => params.includeClosed || (r.status !== "done" && r.status !== "cancelled"));
			return { content: [{ type: "text", text: renderBoard(reqs) }], details: { count: reqs.length } };
		},
	});

	// req_update -------------------------------------------------------------------
	pi.registerTool({
		name: "req_update",
		label: "Requirement update",
		description:
			"Create a requirement in this project or move it to a new status, with a one-line note. Every call is reported to the dispatcher, so call it at every stage change, when blocked, and when you need a decision. Statuses: planning, plan_review (wait for the person's approval), implementing, verifying, in_pr (open_pr sets this), blocked, done (only after the last environment's PR is merged), cancelled.",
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
			r.status = status;
			r.updated = now;
			r.history.push({ ts: now, status, note: params.note, by: role });
			writeReq(r);
			appendLedger({ type: "req", project: r.project, id: r.id, status: r.status });
			const sent = hcSend(pi, dispatcherAddress(), `[${r.project}] ${r.id}「${r.title}」：${STATUS_LABEL[r.status]}。${params.note}`);
			return text(`已更新 ${r.project}/${r.id} → ${STATUS_LABEL[r.status]}。${sent}`);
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

			// keep .pi-task/ out of git in every checkout of this repo
			const common = (await exec("git", ["-C", proj.path, "rev-parse", "--path-format=absolute", "--git-common-dir"])).stdout.trim();
			if (common) {
				const exclude = join(common, "info", "exclude");
				const current = existsSync(exclude) ? readFileSync(exclude, "utf8") : "";
				if (!current.split("\n").includes(".pi-task/")) {
					mkdirSync(dirname(exclude), { recursive: true });
					writeFileSync(exclude, `${current}${current && !current.endsWith("\n") ? "\n" : ""}.pi-task/\n`);
				}
			}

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
			"Open the pull request of a requirement for one environment (e.g. staging, then prod). Checks: environments in order (the previous one must be verified by the person), no uncommitted changes, PR size within the project limit, gate passes. Then the person approves, and it pushes the branch and runs gh pr create. If the PR is too large, split the requirement instead.",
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

			const gate = await runGate(pi, wt, ctx, signal);
			if (!gate.pass) return text(`閘門沒過，不開 PR：\n${gate.report}`);

			const title = `[${env.name}] ${params.title}`;
			if (!ctx.hasUI) return text("沒有互動介面，無法請使用者核准 push 與開 PR。");
			const ok = await ctx.ui.confirm(
				`開 ${env.name} PR：${r.project} ${r.branch} → ${env.base}`,
				`${title}\n+${size.added} / -${size.deleted}，${size.files} 個檔案（上限 ${limit.maxLines} 行 / ${limit.maxFiles} 檔）\n閘門：通過\n\n${params.body.split("\n").slice(0, 20).join("\n")}`,
				{ blockedKind: "permission" },
			);
			appendLedger({ type: "pr-approval", project: r.project, id: r.id, env: env.name, decision: ok ? "approved" : "denied" });
			if (!ok) return text("使用者沒有核准開 PR。");

			const push = await exec("git", ["-C", wt, "push", "-u", "origin", `HEAD:${r.branch}`], { timeout: 120_000 });
			if (push.code !== 0) return text(`push 失敗：${push.stdout}`);
			const bodyFile = join(tmpdir(), `pi-kit-pr-${process.pid}-${Date.now()}.md`);
			writeFileSync(bodyFile, `${params.body}\n\n---\n需求：${r.project}/${r.id}　環境：${env.name}\n`, { mode: 0o600 });
			const gh = await exec(
				"gh",
				["pr", "create", "--base", env.base, "--head", r.branch, "--title", title, "--body-file", bodyFile],
				{ cwd: wt, timeout: 120_000 },
			);
			const url = gh.stdout.trim().split("\n").filter(Boolean).at(-1) ?? "";
			if (gh.code !== 0 || !/^https?:\/\//.test(url)) return text(`分支已 push，但 gh pr create 失敗：${gh.stdout}`);

			const now = new Date().toISOString();
			r.prs[env.name] = { url, base: env.base, opened: now, lines: size.lines, files: size.files };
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

	// /status ----------------------------------------------------------------------
	pi.registerCommand("status", {
		description: "Requirements across projects (add 'all' to include closed ones)",
		handler: async (args, ctx: ExtensionContext) => {
			const all = args.trim() === "all";
			const reqs = listReqs().filter((r) => all || (r.status !== "done" && r.status !== "cancelled"));
			ctx.ui.notify(renderBoard(reqs), "info");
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

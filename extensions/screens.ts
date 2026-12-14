/**
 * /board and /agents: screens to look around without leaving pi (lib/list-screen.ts), for the dispatcher and the owner.
 * - /board: the open requirements (the owner: its project's; the dispatcher: every project's and the tasks), each with
 *   its stage; enter shows its contract (REQ.md in the main checkout) and the reports in its worktree (SUMMARY.md,
 *   REVIEW.md, VERIFY.md; a task's RESULT.md).
 * - /agents: pi-atrium's running agents (the owner: its requirements' and its researchers; the dispatcher: all), each
 *   with its status; enter shows its terminal's last output (`hc read --lines 300`).
 * Commands only: the person types them, no model starts them. Without the full UI (print, RPC) they say so.
 */
import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { NAMES_FILE } from "./lib/agent-names.ts";
import { isOpen, listReqs, type Requirement, statusText } from "./lib/board-store.ts";
import { getRole, officePrefix, slug, TASK_DIR } from "./lib/common.ts";
import { projectPath } from "./lib/dispatch.ts";
import { type Action, type Entry, ListScreen } from "./lib/list-screen.ts";
import { checkoutOf, projectKeyOf } from "./lib/main-checkout.ts";
import { type LsTerminal, statusWord } from "./lib/owner-widget.ts";
import { agentLabel, agentRole, parseRegister } from "../herdr-mods/pi-atrium/names.js";

const ACTIONS: [string, Action][] = [
	["tui.select.up", "up"],
	["tui.select.down", "down"],
	["tui.select.pageUp", "pageUp"],
	["tui.select.pageDown", "pageDown"],
	["tui.select.confirm", "confirm"],
	["tui.select.cancel", "cancel"],
];

/** A file's lines under a heading, or nothing when it is not there. */
function section(title: string, file: string | undefined): string[] {
	if (!file || !existsSync(file)) return [];
	try {
		return [`── ${title} ──`, ...readFileSync(file, "utf8").replace(/\s+$/, "").split("\n"), ""];
	} catch {
		return [];
	}
}

/** What /board shows for a requirement: its stage, contract and reports. */
export function reqDetail(r: Requirement, main: string | undefined): string[] {
	const lines = [`${statusText(r)}${r.worktree ? `　worktree：${r.worktree}` : ""}`, ""];
	if (r.type === "task") lines.push(...section("RESULT.md", r.worktree && join(r.worktree, "RESULT.md")));
	else {
		lines.push(...section("REQ.md（合約）", main && join(main, TASK_DIR, "req", r.id, "REQ.md")));
		for (const f of ["SUMMARY.md", "REVIEW.md", "VERIFY.md"]) lines.push(...section(f, r.worktree && join(r.worktree, TASK_DIR, f)));
	}
	return lines.length > 2 ? lines : [...lines, "還沒有合約或報告。"];
}

/** /board's entries: open requirements, the given project's only (the owner) or all (the dispatcher). */
export function boardEntries(reqs: Requirement[], project: string | undefined, mainOf: (project: string) => string | undefined): Entry[] {
	return reqs
		.filter((r) => isOpen(r) && (!project || (r.project === project && r.type !== "task")))
		.map((r) => ({
			label: `${project ? "" : r.type === "task" ? "[任務] " : `[${r.project}] `}${r.id}　${r.title}`,
			hint: statusText(r),
			open: () => reqDetail(r, r.type === "task" ? undefined : mainOf(r.project)),
		}));
}

/**
 * /agents' entries: live terminals pi-atrium named (office prefix stripped), with their label and status; for the
 * owner (`project` given) only its requirements' agents (`ids`) and researchers in its main checkout.
 */
export function agentEntries(
	terminals: LsTerminal[],
	register: Record<string, string>,
	read: (address: string) => Promise<string[]>,
	scope?: { ids: Set<string>; main: string },
	office = officePrefix(),
): Entry[] {
	const out: Entry[] = [];
	for (const t of terminals) {
		if ((t.state !== undefined && t.state !== "live") || typeof t.name !== "string" || !t.name.startsWith(office)) continue;
		const base = t.name.slice(office.length);
		const r = agentRole(base);
		if (!r || r.role === "dispatcher") continue;
		if (scope) {
			const mine = ["worker", "reviewer", "verifier"].includes(r.role) ? scope.ids.has(r.id) : r.role === "researcher" && t.cwd === scope.main;
			if (!mine) continue;
		}
		out.push({ label: `${agentLabel(base, Object.hasOwn(register, base) ? register[base] : undefined)} (${t.address})`, hint: statusWord(t.status), open: () => read(t.address) });
	}
	return out;
}

export default function screens(pi: ExtensionAPI) {
	const role = getRole();
	if (role !== "owner" && role !== "dispatcher") return;

	async function show(ctx: ExtensionCommandContext, title: string, entries: Entry[]): Promise<void> {
		if (ctx.mode !== "tui") return ctx.ui.notify(`${title} 要在互動畫面裡用。`, "info");
		await ctx.ui.custom<void>((tui, theme, keybindings, done) => {
			const screen = new ListScreen(title, entries, () => done(), () => tui.requestRender(), undefined, {
				accent: (s) => theme.fg("accent", s),
				dim: (s) => theme.fg("dim", s),
				bold: (s) => theme.bold(s),
			});
			return {
				render: (width: number) => screen.render(width),
				handleInput: (data: string) => void screen.handle(ACTIONS.find(([id]) => keybindings.matches(data, id as never))?.[1]),
				invalidate: () => {},
			};
		});
	}

	/** The owner's project and main checkout; undefined for the dispatcher (every project). */
	function scopeOf(ctx: ExtensionCommandContext): { project: string; main: string } | undefined {
		if (role !== "owner") return undefined;
		const here = checkoutOf(ctx.cwd);
		const main = here?.mainTop ?? here?.top ?? ctx.cwd;
		return { project: projectKeyOf(main), main };
	}

	pi.registerCommand("board", {
		description: "Look through the open requirements: enter shows a requirement's contract and reports",
		handler: async (_args, ctx) => {
			const scope = scopeOf(ctx);
			const entries = boardEntries(listReqs(scope?.project), scope?.project, (p) => (scope && p === scope.project ? scope.main : projectPath(p)));
			await show(ctx, scope ? `${scope.project} 進行中的需求（${entries.length}）` : `所有進行中的需求（${entries.length}）`, entries);
		},
	});

	pi.registerCommand("agents", {
		description: "Look through the running agents: enter shows an agent's last output",
		handler: async (_args, ctx) => {
			const ls = await pi.exec("hc", ["ls", "--json"], { timeout: 15_000 }).catch(() => undefined);
			if (ls?.code !== 0) return ctx.ui.notify("讀不到 herdr 的 terminal（hc ls）：只能在 herdr 裡用。", "error");
			let terminals: LsTerminal[] = [];
			try {
				terminals = (JSON.parse(ls.stdout) as { terminals?: LsTerminal[] }).terminals ?? [];
			} catch {
				return ctx.ui.notify("看不懂 hc ls 的輸出。", "error");
			}
			let register: Record<string, string> = {};
			try {
				register = parseRegister(readFileSync(NAMES_FILE, "utf8"));
			} catch {
				// roles without person names
			}
			const read = async (address: string) => {
				const r = await pi.exec("hc", ["read", address, "--lines", "300"], { timeout: 15_000 });
				if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim() || `hc read ${address} 失敗`);
				return r.stdout.replace(/\s+$/, "").split("\n");
			};
			const scope = scopeOf(ctx);
			const ids = scope ? new Set(listReqs(scope.project).filter((r) => isOpen(r) && r.type !== "task").map((r) => r.id)) : undefined;
			const entries = agentEntries(terminals, register, read, scope && ids ? { ids, main: scope.main } : undefined);
			await show(ctx, `在跑的 agent（${entries.length}）`, entries);
		},
	});
}

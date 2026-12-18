/**
 * role-views: each pi-atrium agent shows its own work in pi's UI (lib/owner-widget.ts, lib/role-views.ts):
 * - above the input box (setWidget): the owner its open requirements and their agents; the dispatcher what waits for
 *   the person; a worker, reviewer or verifier its requirement's contract and last acceptance; a researcher its question;
 * - the terminal title (setTitle): role, what it is on and a count, for every role;
 * - the owner's footer (setStatus): open requirements, agents waiting for /asks, context against owner.compactAtTokens
 *   (pi's own footer already shows the session's cost and context share).
 * Only with a UI. Refreshed when the session starts, after each run, and every PI_ATRIUM_VIEW_MS (default 15000;
 * 0: only on those events). The timer only uses the latest ctx: a session replaced or reloaded stops it.
 * herdr is read with `hc ls --json`; outside herdr the rest still shows.
 */
import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { NAMES_FILE } from "./lib/agent-names.ts";
import { listReqs, readReq } from "./lib/board-store.ts";
import { getRole, realPath, slug } from "./lib/common.ts";
import { config, managerEnabled } from "./lib/config.ts";
import { engineWaiting } from "./lib/engine.ts";
import { checkoutOf, projectKeyOf } from "./lib/main-checkout.ts";
import { type LsTerminal, ownerCounts, ownerWidgetLines } from "./lib/owner-widget.ts";
import { researchDir } from "./lib/research.ts";
import { dispatcherWidgetLines, ownerStatus, reqWidgetLines, researchWidgetLines, titleText, waitingCount } from "./lib/role-views.ts";
import { parseRegister } from "../herdr-mods/pi-atrium/names.js";

export const WIDGET_KEY = "pi-atrium-view";
export const STATUS_KEY = "pi-atrium-progress";

/** What one refresh sets; undefined clears. */
export interface View {
	widget?: string[];
	title?: string;
	status?: string;
}

function everyMs(): number {
	const v = process.env.PI_ATRIUM_VIEW_MS;
	return v !== undefined && /^\d+$/.test(v) ? Number(v) : 15_000;
}

export default function roleViews(pi: ExtensionAPI) {
	const role = getRole();
	if (role === "solo") return;
	let timer: ReturnType<typeof setInterval> | undefined;
	let busy = false;
	/** The latest ctx pi gave a handler: the timer uses it, never one a replaced or reloaded session left stale. */
	let current: ExtensionContext | undefined;
	/** What was set last, so an unchanged view is not set again. */
	let last = "";
	const stop = () => {
		if (timer) clearInterval(timer);
		timer = undefined;
		current = undefined;
	};

	async function liveTerminals(): Promise<LsTerminal[]> {
		if (!process.env.HC_TERMINAL_ID) return [];
		const ls = await pi.exec("hc", ["ls", "--json"], { timeout: 15_000 }).catch(() => undefined);
		if (ls?.code !== 0) return [];
		try {
			return (JSON.parse(ls.stdout) as { terminals?: LsTerminal[] }).terminals ?? [];
		} catch {
			return [];
		}
	}

	async function view(ctx: ExtensionContext): Promise<View> {
		const here = checkoutOf(ctx.cwd);
		const main = here?.mainTop ?? here?.top ?? ctx.cwd;
		const project = projectKeyOf(main);
		if (role === "owner") {
			const terminals = await liveTerminals();
			let register: Record<string, string> = {};
			try {
				register = parseRegister(readFileSync(NAMES_FILE, "utf8"));
			} catch {
				// roles without person names
			}
			const reqs = listReqs(project);
			const lines = ownerWidgetLines(project, reqs, terminals, register, main);
			const { open, waiting } = ownerCounts(project, reqs, terminals, main);
			return {
				widget: lines.length ? lines : undefined,
				title: titleText("owner", project, open ? `${open} 進行中` : undefined),
				status: ownerStatus(open, waiting, ctx.getContextUsage()?.tokens, config().owner.compactAtTokens),
			};
		}
		if (role === "dispatcher") {
			const s = engineWaiting(listReqs());
			const lines = dispatcherWidgetLines(s, managerEnabled());
			const n = waitingCount(s);
			return { widget: lines.length ? lines : undefined, title: titleText("dispatcher", undefined, n ? `${n} 件等你` : undefined) };
		}
		if (role === "worker" || role === "reviewer" || role === "verifier") {
			// the requirement whose worktree this is (its branch can be any name: lib/branch-name.ts)
			const top = here ? realPath(here.top) : undefined;
			const r = top ? listReqs(project).find((x) => x.worktree && realPath(x.worktree) === top) : undefined;
			const id = r?.id;
			return { widget: r ? reqWidgetLines(r) : undefined, title: titleText(role, id) };
		}
		if (role === "researcher") {
			const id = process.env.PI_ATRIUM_RESEARCH_ID;
			if (!id) return { title: titleText(role) };
			let question: string | undefined;
			try {
				question = readFileSync(join(researchDir(main, slug(id)), "QUESTION.md"), "utf8");
			} catch {
				// the id alone
			}
			return { widget: researchWidgetLines(slug(id), question), title: titleText(role, slug(id)) };
		}
		return { title: titleText(role, basename(ctx.cwd)) };
	}

	async function refresh(ctx: ExtensionContext | undefined): Promise<void> {
		if (busy || !ctx) return;
		busy = true;
		try {
			if (!ctx.hasUI) return;
			const v = await view(ctx);
			const key = JSON.stringify(v);
			if (key === last) return;
			last = key;
			ctx.ui.setWidget(WIDGET_KEY, v.widget);
			if (v.title) ctx.ui.setTitle(v.title);
			if (role === "owner") ctx.ui.setStatus(STATUS_KEY, v.status);
		} catch {
			// only for showing: a failed read leaves the last view; a stale ctx (session replaced) stops the timer
			if (ctx === current) stop();
		} finally {
			busy = false;
		}
	}

	pi.on("session_start", async (_event, ctx) => {
		current = ctx;
		last = "";
		await refresh(ctx);
		const every = everyMs();
		if (!timer && every > 0 && current === ctx && ctx.hasUI) {
			timer = setInterval(() => void refresh(current), every);
			timer.unref?.();
		}
	});
	pi.on("agent_settled", async (_event, ctx) => {
		current = ctx;
		await refresh(ctx);
	});
	pi.on("session_shutdown", stop);
}

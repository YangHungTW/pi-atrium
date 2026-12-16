/**
 * owner-widget: above the project owner's input box, its open requirements with their stage and the agents working
 * on them now (lib/owner-widget.ts), so the person sees where things are without asking. Only the owner, only with a
 * UI. Refreshed when the session starts, after each run, and every PI_ATRIUM_OWNER_WIDGET_MS (default 15000; 0:
 * only on those events). herdr is read with `hc ls --json`; outside herdr the requirements still show, without agents.
 */
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { NAMES_FILE } from "./lib/agent-names.ts";
import { listReqs } from "./lib/board-store.ts";
import { getRole, slug } from "./lib/common.ts";
import { checkoutOf } from "./lib/main-checkout.ts";
import { type LsTerminal, ownerWidgetLines } from "./lib/owner-widget.ts";
import { parseRegister } from "../herdr-mods/atrium/names.js";

export const WIDGET_KEY = "pi-atrium-owner";

function everyMs(): number {
	const v = process.env.PI_ATRIUM_OWNER_WIDGET_MS;
	return v !== undefined && /^\d+$/.test(v) ? Number(v) : 15_000;
}

export default function ownerWidget(pi: ExtensionAPI) {
	if (getRole() !== "owner") return;
	let timer: ReturnType<typeof setInterval> | undefined;
	let busy = false;
	/** The latest ctx pi gave a handler: the timer uses it, never one a replaced or reloaded session left stale. */
	let current: ExtensionContext | undefined;
	const stop = () => {
		if (timer) clearInterval(timer);
		timer = undefined;
		current = undefined;
	};

	async function refresh(ctx: ExtensionContext | undefined): Promise<void> {
		if (busy || !ctx) return;
		busy = true;
		try {
			if (!ctx.hasUI) return;
			const here = checkoutOf(ctx.cwd);
			const main = here?.mainTop ?? here?.top ?? ctx.cwd;
			const project = slug(basename(main));
			let terminals: LsTerminal[] = [];
			if (process.env.HC_TERMINAL_ID) {
				const ls = await pi.exec("hc", ["ls", "--json"], { timeout: 15_000 }).catch(() => undefined);
				if (ls?.code === 0) {
					try {
						terminals = (JSON.parse(ls.stdout) as { terminals?: LsTerminal[] }).terminals ?? [];
					} catch {
						// the requirements still show
					}
				}
			}
			let register: Record<string, string> = {};
			try {
				register = parseRegister(readFileSync(NAMES_FILE, "utf8"));
			} catch {
				// roles without person names
			}
			const lines = ownerWidgetLines(project, listReqs(project), terminals, register, main);
			ctx.ui.setWidget(WIDGET_KEY, lines.length ? lines : undefined);
		} catch {
			// only for showing: a failed read leaves the last lines; a stale ctx (session replaced) stops the timer
			if (ctx === current) stop();
		} finally {
			busy = false;
		}
	}

	pi.on("session_start", async (_event, ctx) => {
		current = ctx;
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

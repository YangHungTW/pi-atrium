/**
 * procs: what an agent's commands leave running ends with the agent (lib/procs.ts).
 *
 * - A worker, reviewer, verifier, researcher or assistant: put on file when its session starts (its bash
 *   commands carry its tag: extensions/shell-env.ts), and when it quits its tagged processes get SIGTERM.
 * - Every pi, when its session starts: what a pi that is no longer running left behind is ended (the
 *   dispatcher also does this every minute: board.ts watchRound).
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { reapDead, reapEnabled, reapOwn, register } from "./lib/procs.ts";

export default function procs(pi: ExtensionAPI) {
	if (process.env.PI_ATRIUM_REAP === "0") return;
	pi.on("session_start", (_event, ctx) => {
		if (reapEnabled()) register(ctx.cwd);
		reapDead();
	});
	// quit only: a reload or another session is the same pi, and what it started goes on
	pi.on("session_shutdown", (event) => {
		if (event.reason === "quit" && reapEnabled()) reapOwn();
	});
}

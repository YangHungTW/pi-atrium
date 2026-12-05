/**
 * gate: the test gate (see lib/gate-core.ts and lib/project.ts).
 *
 * - Tool `run_gate`: agents run it before reporting work as done.
 * - Command `/gate`: run it yourself (and approve a new gate).
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { absPath } from "./lib/common.ts";
import { runGate } from "./lib/gate-core.ts";

export default function gate(pi: ExtensionAPI) {
	pi.registerTool({
		name: "run_gate",
		label: "Run gate",
		description:
			"Run the project's test gate in a checkout or worktree. Run it before reporting work as done. Work is not done until the gate passes.",
		parameters: Type.Object({
			dir: Type.Optional(Type.String({ description: "Checkout or worktree to test. Defaults to the current folder." })),
		}),
		async execute(_id, params, signal, _onUpdate, ctx) {
			const dir = params.dir ? absPath(ctx.cwd, params.dir) : ctx.cwd;
			const { pass, report, steps } = await runGate(pi, dir, ctx, signal);
			return { content: [{ type: "text", text: report }], details: { pass, steps } };
		},
	});

	pi.registerCommand("gate", {
		description: "Run the test gate in the current folder (or a given worktree)",
		handler: async (args, ctx) => {
			const dir = args.trim() ? absPath(ctx.cwd, args.trim()) : ctx.cwd;
			ctx.ui.notify(`執行閘門：${dir}`, "info");
			const { pass, report } = await runGate(pi, dir, ctx);
			ctx.ui.notify(report.split("\n")[0] ?? report, pass ? "info" : "error");
		},
	});
}

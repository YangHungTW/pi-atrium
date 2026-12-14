/**
 * gate: the test gate (see lib/gate-core.ts and lib/project.ts).
 *
 * - Tool `run_gate`: agents run it before reporting work as done. With `req`, it also runs that
 *   requirement's own checks (its definition of done) and records the result on the board. A full pass
 *   already recorded for the same commit and commands on a clean tree is used again (force=true runs).
 * - Command `/gate`: run it yourself (and approve a new gate).
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { readReq, recordEvidence } from "./lib/board-store.ts";
import { absPath } from "./lib/common.ts";
import { runFullGate, runGate } from "./lib/gate-core.ts";
import { projectKeyOf } from "./lib/main-checkout.ts";
import { mainCheckout } from "./lib/project.ts";

export default function gate(pi: ExtensionAPI) {
	pi.registerTool({
		name: "run_gate",
		label: "Run gate",
		description:
			"Run the project's test gate in a checkout or worktree, plus the requirement's own checks when req is given (its definition of done). The result is recorded on the board as evidence. Work is not done until this passes. With req, a full pass already recorded for the same commit, the same gate and check commands and a clean working tree (within gate.reuseMinutes) is returned without running again, and the result says so: it is a real result for that commit. Set force=true only when something outside git may have changed since (dependencies, ignored files such as .env, an external service, a flaky test you want to see again).",
		parameters: Type.Object({
			dir: Type.Optional(Type.String({ description: "Checkout or worktree to test. Defaults to the current folder." })),
			req: Type.Optional(Type.String({ description: "Requirement id: also run its checks and record the evidence" })),
			full: Type.Optional(Type.Boolean({ description: "Also run the project's full gate (gate.full) once the gate passed. open_pr runs it by itself: use this only when asked to, or to see a failure open_pr reported" })),
			force: Type.Optional(Type.Boolean({ description: "Run for real even when a recorded passing result for this commit and these commands could be used again" })),
		}),
		async execute(_id, params, signal, _onUpdate, ctx) {
			const dir = params.dir ? absPath(ctx.cwd, params.dir) : ctx.cwd;
			let req: ReturnType<typeof readReq>;
			if (params.req) {
				const main = (await mainCheckout(pi.exec.bind(pi), dir)) ?? dir;
				req = readReq(projectKeyOf(main), params.req);
				if (!req) return { content: [{ type: "text", text: `找不到需求 ${params.req}` }], details: { pass: false } };
			}
			const result = await runGate(pi, dir, ctx, signal, req?.spec ? { key: `req:${req.project}/${req.id}`, commands: req.spec.checks, plan: req.plan, force: params.force === true } : undefined);
			if (req) recordEvidence(req, dir, result);
			if (params.full === true && result.pass) {
				const full = await runFullGate(pi, dir, ctx, signal, req ? { key: `req:${req.project}/${req.id}`, plan: req.plan, force: params.force === true } : { key: "", force: params.force === true });
				return { content: [{ type: "text", text: `${result.report}\n\n${full.report}` }], details: { pass: full.pass, steps: result.steps, reused: !!result.reused } };
			}
			return { content: [{ type: "text", text: result.report }], details: { pass: result.pass, steps: result.steps, reused: !!result.reused } };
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

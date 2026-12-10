/**
 * shell-env: the bash tool and the person's `!` / `!!` commands run with only the environment variables
 * on a list (lib/shell-env.ts), engine mode or not. pi hands them its whole environment otherwise.
 *
 * - The bash tool: pi's own, rebuilt with a spawnHook that swaps the environment for the allowed part,
 *   registered under the same name (it replaces the built-in one; the permission gate still sees "bash").
 *   pi's shellPath and shellCommandPrefix settings are read on every call, as pi does.
 * - `!` commands (user_bash): pi's own local shell, with the same environment.
 *
 * Not a sandbox: see lib/shell-env.ts for what this stops and what it does not.
 */
import { delimiter, join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { createBashToolDefinition, createLocalBashOperations, getAgentDir } from "@earendil-works/pi-coding-agent";
import { config } from "./lib/config.ts";
import { allowedEnv } from "./lib/shell-env.ts";

/** pi's own environment for a shell (as its getShellEnv): process.env, with pi's bin folder on PATH. */
function piShellEnv(): NodeJS.ProcessEnv {
	const bin = join(getAgentDir(), "bin");
	const path = process.env.PATH ?? "";
	return { ...process.env, PATH: path.split(delimiter).includes(bin) ? path : [bin, path].filter(Boolean).join(delimiter) };
}

const allowed = (env: NodeJS.ProcessEnv) => allowedEnv(env, config().shellEnv.allow);

export default function shellEnv(pi: ExtensionAPI) {
	const spawnHook = (c: { command: string; cwd: string; env: NodeJS.ProcessEnv }) => ({ ...c, env: allowed(c.env) });
	const base = createBashToolDefinition(process.cwd(), { spawnHook });
	pi.registerTool({
		...base,
		async execute(id, params, signal, onUpdate, ctx) {
			const s = pi.getSettings();
			const tool = createBashToolDefinition(ctx.cwd, { spawnHook, shellPath: s.shellPath, commandPrefix: s.shellCommandPrefix });
			return tool.execute(id, params, signal, onUpdate, ctx);
		},
	});

	pi.on("user_bash", () => {
		const local = createLocalBashOperations({ shellPath: pi.getSettings().shellPath });
		return { operations: { exec: (command, cwd, options) => local.exec(command, cwd, { ...options, env: allowed(piShellEnv()) }) } };
	});
}

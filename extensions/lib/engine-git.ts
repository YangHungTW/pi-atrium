/**
 * Engine mode's second layer against git push (the first is the permission rules, lib/rules.ts): the agents'
 * git cannot push at all. Every push URL is rewritten to a transport that does not exist
 * (url.<that>.pushInsteadOf with an empty prefix matches every URL: a remote name, a local path, file://,
 * https, ssh, user@host:path), through GIT_CONFIG_COUNT in this process's environment, which pi hands
 * to every command the bash tool runs. Fetch is not rewritten.
 *
 * The host's own push (open_pr) runs with GIT_CONFIG_COUNT set back to what it was before (hostGit).
 *
 * Not a sandbox: a command that sets GIT_CONFIG_COUNT itself, or a remote with its own pushurl (git
 * leaves pushInsteadOf off for it), gets past it. The rules deny both in engine mode (engine-git-config).
 */
import { engineMode } from "./config.ts";

export const NO_PUSH_KEY = "url.pi-atrium-engine-no-push:.pushInsteadOf";
/** How many GIT_CONFIG_* entries there were before ours: the host's push uses only those. */
const BASE_VAR = "PI_ATRIUM_GIT_CONFIG_BASE";

type Env = Record<string, string | undefined>;

/** Add the no-push entry to `env` (once), when in engine mode. Returns whether it is in place. */
export function blockAgentPush(env: Env = process.env): boolean {
	if (!engineMode(env)) return false;
	const count = Number.parseInt(env.GIT_CONFIG_COUNT ?? "0", 10) || 0;
	for (let i = 0; i < count; i++) if (env[`GIT_CONFIG_KEY_${i}`] === NO_PUSH_KEY && env[`GIT_CONFIG_VALUE_${i}`] === "") return true;
	env[`GIT_CONFIG_KEY_${count}`] = NO_PUSH_KEY;
	env[`GIT_CONFIG_VALUE_${count}`] = "";
	env.GIT_CONFIG_COUNT = String(count + 1);
	env[BASE_VAR] = String(count);
	return true;
}

/**
 * The command for the host's own git call (open_pr's push): `env GIT_CONFIG_COUNT=<before> git …`, so the
 * no-push entry, which comes after the others, is not read. Outside engine mode: plain git.
 */
export function hostGit(args: string[], env: Env = process.env): { command: string; args: string[] } {
	const base = env[BASE_VAR];
	if (!engineMode(env) || base === undefined) return { command: "git", args };
	return { command: "env", args: [`GIT_CONFIG_COUNT=${base}`, "git", ...args] };
}

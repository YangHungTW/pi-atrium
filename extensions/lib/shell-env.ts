/**
 * The environment a command gets from the bash tool and from the person's `!` / `!!` commands: only the
 * variables listed here (and the ones the person adds, shellEnv.allow in atrium.json or
 * PI_ATRIUM_SHELL_ENV_ALLOW), everything else left out. A list of what may go through, not of what may not.
 *
 * What it stops: `env`, `printenv`, a script or a log printing a secret that pi itself was started with.
 * What it does not stop (no guarantee; these are examples, not a complete list): `ps -E` shows the
 * environment other processes of the same user were started with, pi's own included; `launchctl getenv
 * SSH_AUTH_SOCK`; reading files (~/.aws, ~/.config/gh, auth.json). README, "子程序的環境變數".
 *
 * A name with a secret word in it (SECRET_WORDS) never goes through, listed or added: the only exception is
 * GIT_CONFIG_KEY_<n>, git's own name for a config key (KEY), which carries engine mode's second layer
 * against git push (lib/engine-git.ts). Its entries are checked one by one instead (gitConfig).
 * AWS_* never goes through either, whatever its name.
 */

/** The defaults, by name. Every one holds no secret, and each is here because something breaks without it. */
export const DEFAULT_NAMES = [
	// what any program expects (Codex's "core" set): who and where you are, where programs and temp files are
	"HOME", "PATH", "USER", "LOGNAME", "SHELL", "PWD", "TMPDIR", "TEMP", "TMP",
	// the terminal, language and time: output, sorting, dates and non-ASCII file names
	"TERM", "COLORTERM", "LANG", "LANGUAGE", "TZ",
	// pi's own (it sets them for the bash tool and says the agent may read them): session and model, no secret
	"PI_SESSION_ID", "PI_SESSION_FILE", "PI_PROVIDER", "PI_MODEL", "PI_REASONING_LEVEL",
	// pi's settings folder: a pi or pi-atrium started from a command reads the same settings
	"PI_CODING_AGENT_DIR",
	// engine mode's second layer against git push (lib/engine-git.ts); the keys and values are checked in gitConfig
	"GIT_CONFIG_COUNT",
] as const;

/** The defaults, by prefix (`LC_*`). Same rule: no secret, something breaks without them. */
export const DEFAULT_PREFIXES = [
	// the locale's parts (LC_ALL, LC_CTYPE...)
	"LC_",
	// where programs keep settings and caches (herdr-app finds its settings by XDG_CONFIG_HOME)
	"XDG_",
	// pi-atrium's own: folders, role, office, engine mode, the stage a hook runs for. None holds a secret;
	// PI_ATRIUM_ENGINE_TOKEN (a token put in the environment by mistake) and PI_ATRIUM_CREDENTIALS are left out
	// by their names (SECRET_WORDS)
	"PI_ATRIUM_",
	// herdr's: the terminal and its socket, which `hc send` (the worker's and reviewer's report) needs
	"HC_", "HERDR_",
	// engine mode's second layer: GIT_CONFIG_KEY_<n> and GIT_CONFIG_VALUE_<n>, checked in gitConfig
	"GIT_CONFIG_KEY_", "GIT_CONFIG_VALUE_",
] as const;

/** A name with one of these words in it, in any letter case, never goes through. */
export const SECRET_WORDS = ["KEY", "TOKEN", "SECRET", "PASSWORD", "PASSWD", "CREDENTIAL", "AUTH"] as const;
const SECRET_NAME = new RegExp(SECRET_WORDS.join("|"), "i");
/** Never goes through either, whatever the rest of the name: AWS's (a profile or region leads to keys). */
const NEVER = /^AWS_/i;
/** GIT_CONFIG_KEY_<n>: KEY here is git's word for a config key, not a secret (gitConfig checks the entry). */
const GIT_CONFIG_PAIR = /^GIT_CONFIG_(KEY|VALUE)_\d+$/;

/** A git config entry that holds or leads to a credential: http.extraHeader, credential.*, a URL with user:pass@. */
const GIT_SECRET = /extraheader|credential|password|passwd|token|secret|auth|cookie|\/\/[^/@\s]*@/i;

export type Env = Record<string, string | undefined>;

/** Why a name may not be added to the list, or undefined when it may. */
export function refusedName(name: string): string | undefined {
	const prefix = name.endsWith("*");
	const bare = prefix ? name.slice(0, -1) : name;
	// A*, AW*, AWS* would take AWS_* in too
	if (NEVER.test(bare) || (prefix && /^A(W(S)?)?$/i.test(bare))) return "AWS_* 一律不放行";
	const word = SECRET_WORDS.find((w) => bare.toUpperCase().includes(w));
	if (word) return `名稱含 ${word}，可能是 secret，不放行`;
	return undefined;
}

/** A name or a prefix ending in `*`: letters, digits and _, not starting with a digit. */
export function isEnvName(v: unknown): v is string {
	return typeof v === "string" && /^[A-Za-z_][A-Za-z0-9_]*\*?$/.test(v);
}

function listed(name: string, extra: readonly string[]): boolean {
	if ((DEFAULT_NAMES as readonly string[]).includes(name)) return true;
	if (DEFAULT_PREFIXES.some((p) => name.startsWith(p))) return true;
	return extra.some((e) => (e.endsWith("*") ? name.startsWith(e.slice(0, -1)) : name === e));
}

/**
 * The GIT_CONFIG_* entries as they are, minus any that holds or leads to a credential (renumbered, with
 * PI_ATRIUM_GIT_CONFIG_BASE moved to match), so engine mode's no-push entry always goes through.
 */
function gitConfig(env: Env, out: Record<string, string>): void {
	const count = Number.parseInt(env.GIT_CONFIG_COUNT ?? "0", 10) || 0;
	const base = env.PI_ATRIUM_GIT_CONFIG_BASE === undefined ? undefined : Number.parseInt(env.PI_ATRIUM_GIT_CONFIG_BASE, 10);
	let n = 0;
	let newBase = 0;
	for (let i = 0; i < count; i++) {
		const key = env[`GIT_CONFIG_KEY_${i}`];
		const value = env[`GIT_CONFIG_VALUE_${i}`] ?? "";
		if (key === undefined || GIT_SECRET.test(key) || GIT_SECRET.test(value) || /^\s*(authorization|bearer)\b/i.test(value)) continue;
		out[`GIT_CONFIG_KEY_${n}`] = key;
		out[`GIT_CONFIG_VALUE_${n}`] = value;
		n++;
		if (base !== undefined && i < base) newBase++;
	}
	if (n) out.GIT_CONFIG_COUNT = String(n);
	if (base !== undefined && Number.isInteger(base)) out.PI_ATRIUM_GIT_CONFIG_BASE = String(newBase);
}

/** The environment for a command: `env` with only the listed variables (the defaults and `extra`). */
export function allowedEnv(env: Env, extra: readonly string[] = []): Record<string, string> {
	const out: Record<string, string> = {};
	for (const [name, value] of Object.entries(env)) {
		if (value === undefined || GIT_CONFIG_PAIR.test(name) || name === "GIT_CONFIG_COUNT") continue;
		if (NEVER.test(name) || SECRET_NAME.test(name)) continue;
		if (listed(name, extra)) out[name] = value;
	}
	gitConfig(env, out);
	return out;
}

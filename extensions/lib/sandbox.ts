/**
 * Engine mode's sandbox: the seatbelt profile bin/pi-atrium-env.sh runs pi under (/usr/bin/sandbox-exec -p).
 * pi and everything it starts (the bash tool, `!` commands, extensions, git, npm) stay inside it.
 *
 * What it guarantees (each rule below has a test that fails when the rule is left out, test/sandbox.test.mjs):
 * - writes only to the project (cwd), its git folder, a TMPDIR of its own, the office data the agents write
 *   (flow, board, ledger, state, memory, sessions, impossible.json), ~/.npm and pi's auth.json;
 * - never to engine-auth or engine-decisions, nor to what makes git outside the sandbox run something or push
 *   elsewhere: .git/config, .git/hooks, the `.git` file of a worktree, commondir and gitdir;
 * - no reading engine-auth (only that it exists), ~/.ssh, ~/.aws, ~/.config/gh, git and netrc credentials,
 *   the keychain files, nor the folders in sandbox.denyRead (atrium's hub folder);
 * - no proc_pidinfo of other processes, no keychain service, no AppleEvents or LaunchServices (ps, launchctl
 *   getenv and submit fail in any sandbox; other processes' environment stays readable, see process-info below);
 * - no unix sockets but DNS (herdr's socket, ssh-agent and any other local daemon), no TCP to the hub's ports.
 * Not done yet: the network is otherwise open (the domain allowlist is the next step), herdr has no proxy (the
 * agents cannot start or message each other through hc), pushing still happens inside (it fails: no credentials).
 *
 * Every path is resolved (realpath) first: seatbelt sees /private/tmp, not /tmp, and the target of a symlink.
 */
import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { dataDir, dataPath, engineAuthDir, engineDecisionsDir, loadConfig } from "./config.ts";
import { flowDir } from "./flow-store.ts";

type Env = Record<string, string | undefined>;

/** The hub's port: always blocked; sandbox.hubPorts adds more. */
export const HUB_PORT = 4800;

/** The only unix socket the sandbox may connect to: DNS (getaddrinfo asks mDNSResponder). */
export const DNS_SOCKET = "/private/var/run/mDNSResponder";

/** Secrets under a home folder that the sandbox never reads (both $HOME and the account's own home). */
export const HOME_SECRETS = [".ssh", ".aws", ".config/gh", ".git-credentials", ".config/git/credentials", ".netrc", ".gnupg", "Library/Keychains"] as const;

/** The rules, in the order they appear in the profile. Each id can be left out (tests check that each one matters). */
export const RULES = {
	"write-allowlist": "寫入只限白名單",
	"read-extra": "sandbox.denyRead 的資料夾（hub）不可讀",
	"git-config": ".git/config 不可寫",
	"git-hooks": ".git/hooks 不可寫",
	"git-pointers": "worktree 的 .git 檔、commondir、gitdir 不可寫",
	"no-write": "engine-auth、engine-decisions 不可寫",
	"read-secrets": "engine-auth、~/.ssh、~/.aws、~/.config/gh、憑證檔、鑰匙圈檔不可讀",
	"process-info": "查不到其他程序的路徑和狀態（proc_pidinfo）",
	keychain: "連不到鑰匙圈服務",
	appleevents: "不能送 AppleEvents、不能叫 LaunchServices 開程式",
	"unix-sockets": "unix socket 只放行 DNS（擋 herdr、ssh-agent）",
	"hub-port": "連不到 hub 的埠",
} as const;
export type RuleId = keyof typeof RULES;

export interface SandboxPlaces {
	/** The project: the agent's working folder. */
	cwd: string;
	/** The repository cwd is in, if any: its top folder, its own git folder and the shared one. */
	git: { top: string; gitDir: string; common: string } | null;
	/** The TMPDIR pi gets. */
	tmp: string;
	/** Folders pi and the agents write. */
	writeDirs: string[];
	/** Single files pi writes (auth.json, impossible.json, the events file when it is elsewhere). */
	writeFiles: string[];
	/** pi's agent folder: only its lock folders (<name>.lock) are written there, besides auth.json. */
	agentDir: string;
	/** Never written, even inside an allowed folder. */
	noWrite: string[];
	/** Never read (subpaths). */
	secrets: string[];
	/** The engine-auth folder: its existence (and its token file's) may be seen, never its content. */
	engineAuth: string;
	/** Folders from sandbox.denyRead. */
	denyRead: string[];
	/** TCP ports never connected to, on any address. */
	hubPorts: number[];
}

/**
 * The real path of p: the real path of its nearest existing ancestor, with the rest added back.
 * seatbelt matches resolved paths, so a rule on /tmp/x would match nothing (it is /private/tmp/x).
 */
export function real(p: string): string {
	const abs = resolve(p);
	try {
		return realpathSync(abs);
	} catch {
		const up = dirname(abs);
		return up === abs ? abs : join(real(up), basename(abs));
	}
}

function gitPlaces(cwd: string): SandboxPlaces["git"] {
	try {
		// GIT_DIR and friends would point git somewhere else: ask about cwd only
		const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")));
		const out = execFileSync("git", ["-C", cwd, "rev-parse", "--path-format=absolute", "--show-toplevel", "--absolute-git-dir", "--git-common-dir"], {
			encoding: "utf8",
			stdio: ["ignore", "pipe", "ignore"],
			env,
		});
		const [top, gitDir, common] = out.trim().split("\n");
		if (!top || !gitDir || !common) return null;
		return { top: real(top), gitDir: real(gitDir), common: real(common) };
	} catch {
		return null;
	}
}

/** Where things are for this pi: from the same settings as the rest of pi-atrium, every path resolved. */
export function sandboxPlaces(env: Env = process.env, cwd = process.cwd(), tmp = env.TMPDIR || "/tmp"): SandboxPlaces {
	const home = env.HOME || homedir();
	const homes = [...new Set([home, userInfo().homedir].map(real))];
	const pi = join(home, ".pi");
	const state = dataPath(env.PI_ATRIUM_STATE, "atrium-state", join(pi, "atrium-state"), env);
	const agentDir = env.PI_CODING_AGENT_DIR || join(pi, "agent");
	const data = dataDir(env);
	const sessions = data ? join(data, "sessions") : join(agentDir, "sessions");
	const events = env.PI_ATRIUM_EVENTS;
	const auth = join(agentDir, "auth.json");
	const { sandbox } = loadConfig(env).config;
	return {
		cwd: real(cwd),
		git: gitPlaces(cwd),
		tmp: real(tmp),
		writeDirs: [
			state,
			flowDir(env),
			dataPath(env.PI_ATRIUM_BOARD, "board", join(pi, "board"), env),
			dataPath(env.PI_ATRIUM_LEDGER, "ledger", join(pi, "ledger"), env),
			dataPath(env.PI_ATRIUM_MEMORY, "memory", join(pi, "memory"), env),
			sessions,
			join(home, ".npm"),
		].map(real),
		agentDir: real(agentDir),
		writeFiles: [auth, dataPath(env.PI_ATRIUM_IMPOSSIBLE, "impossible.json", join(pi, "impossible.json"), env), ...(events ? [events, `${events}.lock`] : [])].map(real),
		noWrite: [engineAuthDir(env), engineDecisionsDir(env)].map(real),
		secrets: [engineAuthDir(env), ...homes.flatMap((h) => HOME_SECRETS.map((s) => join(h, s)))].map(real),
		engineAuth: real(engineAuthDir(env)),
		denyRead: sandbox.denyRead.map(real),
		hubPorts: [...new Set([HUB_PORT, ...sandbox.hubPorts])],
	};
}

/** A seatbelt string: backslash and double quote escaped. */
function str(s: string): string {
	return `"${s.replace(/[\\"]/g, "\\$&")}"`;
}

/** A seatbelt regex matching s literally. */
function lit(s: string): string {
	return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export interface ProfileOptions {
	/** Rules to leave out (tests: each one must matter). */
	omit?: RuleId[];
	/**
	 * "open" (now): the internet as before, only unix sockets and the hub blocked.
	 * "local": no network but this computer (the domain allowlist's proxy will be the way out): its hub rule
	 * needs `(with no-report)`, without it the hub port stays open (tests keep that in place).
	 */
	network?: "open" | "local";
	/** A folder the launcher checks it cannot write into, to know the sandbox took hold. */
	canary?: string;
	/** For tests: the hub rule without `(with no-report)`. */
	hubReport?: boolean;
}

/** The profile for sandbox-exec -p. */
export function sandboxProfile(p: SandboxPlaces, opts: ProfileOptions = {}): string {
	const omit = new Set(opts.omit ?? []);
	const out: string[] = ["(version 1)", "(allow default)"];
	const rule = (id: RuleId, ...lines: string[]) => {
		if (!omit.has(id)) out.push(`;; ${id}: ${RULES[id]}`, ...lines);
	};
	const sub = (xs: string[]) => [...new Set(xs)].map((x) => `(subpath ${str(x)})`).join(" ");
	const files = (xs: string[]) => [...new Set(xs)].map((x) => `(literal ${str(x)})`).join(" ");
	const g = p.git;
	const writable = [p.cwd, ...(g ? [g.common, g.gitDir] : []), p.tmp, ...p.writeDirs];

	rule(
		"write-allowlist",
		"(deny file-write*)",
		`(allow file-write* ${sub(writable)} ${files(p.writeFiles)}`,
		// proper-lockfile's locks are folders next to the file (auth.json's, settings.json's, trust.json's): pi takes
		// them even to read at start. The files stay unwritable but auth.json: a folder marked trusted in trust.json,
		// or a package added to settings.json, would have its code loaded by a pi outside the sandbox.
		`  (regex #"^${lit(p.agentDir)}/[^/]+\.lock(/|$)")`,
		'  (literal "/dev/null") (literal "/dev/zero") (literal "/dev/dtracehelper") (regex #"^/dev/tty") (regex #"^/dev/fd/"))',
	);
	if (p.denyRead.length) {
		// The project, its git folder and the data stay readable inside a denied folder (atrium's worktrees live
		// under the hub's folder); the secrets below win over this. What is there may still be looked at (stat):
		// git checks every folder above the project. seatbelt lets a rule on one operation (file-read-metadata)
		// win over one on all of them (file-read*), whatever the order.
		rule(
			"read-extra",
			`(deny file-read* ${sub(p.denyRead)})`,
			`(allow file-read* ${sub(writable)} ${files(p.writeFiles)})`,
			`(allow file-read-metadata ${sub(p.denyRead)})`,
		);
	}
	if (g) {
		rule("git-config", `(deny file-write* ${files([join(g.common, "config"), join(g.common, "config.worktree"), join(g.gitDir, "config.worktree")])})`);
		rule("git-hooks", `(deny file-write* ${sub([join(g.common, "hooks")])})`);
		// rewriting where a worktree's git folder is (its .git file, commondir, gitdir), or moving the git folders
		// away, would point git outside the sandbox at a config and hooks of the agent's own
		rule(
			"git-pointers",
			`(deny file-write* ${files([join(g.top, ".git"), g.common, g.gitDir, join(g.common, "worktrees")])}`,
			`  (regex #"^${lit(join(g.common, "worktrees"))}/[^/]+(/(commondir|gitdir|config\\.worktree))?$"))`,
		);
	}
	rule("no-write", `(deny file-write* ${sub(p.noWrite)})`);
	rule(
		"read-secrets",
		`(deny file-read* ${sub(p.secrets)})`,
		// paired() looks whether the hash file is there; its content stays out of reach
		`(allow file-read-metadata ${files([p.engineAuth, join(p.engineAuth, "token.sha256")])})`,
	);
	// (target others) matches nothing on macOS 26: deny all, then allow self. The arguments and environment of
	// other processes (sysctl KERN_PROCARGS2) stay readable whatever the profile says; ps -E fails only because
	// a sandboxed process cannot run a setuid program. launchctl getenv / submit fail in any sandbox.
	rule("process-info", "(deny process-info-pidinfo)", "(allow process-info-pidinfo (target self))");
	rule("keychain", '(deny mach-lookup (global-name "com.apple.SecurityServer") (global-name "com.apple.securityd.xpc"))');
	rule(
		"appleevents",
		"(deny appleevent-send)",
		'(deny mach-lookup (global-name "com.apple.coreservices.launchservicesd") (global-name "com.apple.coreservices.appleevents"))',
	);
	if (opts.network === "local") {
		out.push(";; network: this computer only", "(deny network-outbound)", '(allow network-outbound (remote ip "localhost:*"))');
	}
	// "local" denies every unix socket already; allowing DNS there would also change how the hub rule behaves
	if (opts.network !== "local") rule("unix-sockets", "(deny network-outbound (remote unix-socket))", `(allow network-outbound (remote unix-socket (path-literal ${str(DNS_SOCKET)})))`);
	// `(with no-report)`: without it, after (deny network-outbound) and (allow … "localhost:*"), seatbelt lets
	// the port through (macOS 26; tests keep this in place)
	const nr = opts.hubReport ? "" : " (with no-report)";
	rule("hub-port", ...p.hubPorts.flatMap((port) => [`(deny network-outbound (remote ip "localhost:${port}")${nr})`, `(deny network-outbound (remote ip "*:${port}")${nr})`]));
	if (opts.canary) out.push(";; canary: the launcher checks this cannot be written", `(deny file-write* ${sub([real(opts.canary)])})`);
	return `${out.join("\n")}\n`;
}

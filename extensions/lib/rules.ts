/**
 * The permission rules, shared by permission-gate (every role) and admin (its own stricter flow).
 */
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { isWithin } from "./common.ts";
import { dataDir, engineAuthDir, engineMode } from "./config.ts";
import { flowDir } from "./flow-store.ts";

/**
 * The flow store's directory (flow-store.ts flowDir): the asks and their answers. Agents never write it,
 * not even with your approval: an answer written there would read as yours.
 */
export function flowStoreDir(): string {
	return resolve(flowDir());
}

/**
 * What counts as a shell write for protected-config and protected-data: a write program, or a redirect. Not a
 * redirect to /dev/null or to a file descriptor (2>/dev/null, >>/dev/null, 2>&1, >&-): those write no file.
 * Anything else after > (a path, a variable, /dev/null with more after it) is a write, as before.
 */
const WRITE = String.raw`(>(?!>?\s*\/dev\/null(?=[\s;|&)\`]|$)|&(\d+|-)(?=[\s;|&)\`]|$))|\btee\b|\bmv\b|\bcp\b|\brm\b|\bln\b|\bchmod\b|\bsed\s+-i\b|\bperl\s+-[a-z]*i)`;
/** pi-atrium's, pi's and herdr's settings and data under the home folder (protected-config). */
const CONFIG_PATH = String.raw`(\.pi\/(memory|atrium|atrium-state|atrium-plugins|atrium\.env|atrium\.json|atrium-credentials\.env|kit|kit-state|kit\.env|board|agent|impossible\.json)|herdr-core\/|herdr-app\/)`;

/**
 * Shell writes into one office's data root (PI_ATRIUM_DATA) and into the flow store are asked, like
 * those into ~/.pi. The flow store needs its own entry only where neither covers it (PI_ATRIUM_FLOW
 * elsewhere): under ~/.pi it is protected-config's.
 */
function dataRules(): BashRule[] {
	const data = dataDir();
	const flow = flowStoreDir();
	const dirs = [...(data ? [data] : []), ...((data && isWithin(flow, data)) || isWithin(flow, join(homedir(), ".pi")) ? [] : [flow])];
	if (!dirs.length) return [];
	const dir = `(${dirs.map((d) => d.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`;
	return [
		{
			id: "protected-data",
			label: "用 shell 改這個 office 的 pi-atrium 資料（PI_ATRIUM_DATA）或確認紀錄（flow/）",
			pattern: new RegExp(`${dir}(\\/|\\s|$)[^|;&]*${WRITE}|${WRITE}[^|;&]*${dir}(\\/|\\s|$)`),
		},
	];
}

export interface BashRule {
	id: string;
	label: string;
	/** Whether a command hits the rule: a RegExp, or a check of its own (git-push). */
	pattern: { test(command: string): boolean };
	/** "deny": blocked outright, no dialog, not even with the person's approval. Absent: the person is asked. */
	severity?: "deny";
}

// ---- git push: split the command, then read each git invocation ------------------------------------

/** git's global options that take the next word as their value (written without "="). */
const GIT_VALUE_OPTIONS = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--super-prefix", "--config-env", "--attr-source", "--list-cmds"]);
/** git subcommands that push. */
const GIT_PUSH = new Set(["push", "send-pack", "push-to-checkout"]);
const SUBTREE_COMMANDS = new Set(["add", "merge", "split", "pull", "push"]);
/** Words that run the command after them: skipped to find the program. */
const RUNNERS = new Set(["command", "env", "exec", "nohup", "time", "!", "{", "then", "do", "else", "if", "while", "until"]);
/** env's options that take the next word as their value. */
const ENV_VALUE_OPTIONS = new Set(["-u", "--unset", "-C", "--chdir"]);
/**
 * Programs, and git subcommands, whose arguments the reading below takes as text: "git push" in them alone is
 * no push it can see (grep "git push" README.md, git commit -m "fix git push"). This only keeps the reading from
 * adding asks: whatever the old rule matches is asked anyway (isGitPush), so nothing here lets a command through.
 */
const ARGS_AS_TEXT = new Set(["echo", "printf", "grep", "egrep", "fgrep", "rg", "ag", "ack", "cat", "less", "more", "head", "tail", "man", "wc", "sort", "uniq", "cut", "tr", "ls", "diff", "file", "stat", "which", "type", "test", "[", "[[", "true", "false", ":"]);
const GIT_ARGS_AS_TEXT = new Set(["commit", "log", "grep", "show", "tag", "stash", "notes", "shortlog", "status", "diff"]);

/**
 * The simple commands in a shell command line, each as its words with the quotes taken off. It splits at
 * ; & | and newlines, and at $( ) ( ) and backticks (also inside double quotes, where the shell runs
 * them too), never inside quotes otherwise. Not a shell parser: variables, eval or a quote in the middle
 * of a word are not followed (see README, the permission gate).
 */
export function simpleCommands(line: string): string[][] {
	const out: string[][] = [];
	const opened: { close: ")" | "`"; quote: '"' | null }[] = [];
	let quote: "'" | '"' | null = null;
	let words: string[] = [];
	let word = "";
	let inWord = false;
	const endWord = () => {
		if (inWord) words.push(word);
		word = "";
		inWord = false;
	};
	const endCommand = () => {
		endWord();
		if (words.length) out.push(words);
		words = [];
	};
	for (let i = 0; i < line.length; i++) {
		const c = line[i]!;
		if (quote === "'") {
			if (c === "'") quote = null;
			else word += c;
			continue;
		}
		if (c === "\\") {
			word += line[i + 1] ?? "";
			inWord = true;
			i++;
			continue;
		}
		if (c === "$" && line[i + 1] === "(") {
			opened.push({ close: ")", quote });
			quote = null;
			endCommand();
			i++;
			continue;
		}
		if (c === "`") {
			if (quote === null && opened.at(-1)?.close === "`") quote = opened.pop()!.quote;
			else {
				opened.push({ close: "`", quote });
				quote = null;
			}
			endCommand();
			continue;
		}
		if (quote === '"') {
			if (c === '"') quote = null;
			else word += c;
			continue;
		}
		if (c === "'" || c === '"') {
			quote = c;
			inWord = true;
		} else if (c === ")" && opened.at(-1)?.close === ")") {
			quote = opened.pop()!.quote;
			endCommand();
		} else if (";&|\n()".includes(c)) endCommand();
		else if (c === " " || c === "\t") endWord();
		else {
			word += c;
			inWord = true;
		}
	}
	endCommand();
	return out;
}

/** Whether the git at words[at] pushes: its global options skipped, then its subcommand. */
function gitPushesAt(words: string[], at: number): boolean {
	let j = at + 1;
	while (j < words.length && words[j]!.startsWith("-")) j += GIT_VALUE_OPTIONS.has(words[j]!) ? 2 : 1;
	const sub = words[j];
	if (sub && GIT_PUSH.has(sub)) return true;
	return sub === "subtree" && words.slice(j + 1).find((w) => SUBTREE_COMMANDS.has(w)) === "push";
}

const isGit = (word: string) => word.split("/").at(-1) === "git";

/** Where the program of a simple command is: after variable assignments and RUNNERS (env's own options too). */
export function programAt(words: string[]): number {
	let i = 0;
	for (let env = false; i < words.length; i++) {
		const w = words[i]!;
		if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(w) || RUNNERS.has(w)) env = w === "env" || (env && !RUNNERS.has(w));
		else if (env && w.startsWith("-")) i += ENV_VALUE_OPTIONS.has(w) ? 1 : 0;
		else break;
	}
	return i;
}

/** Whether words[from, to) hold a git that pushes, or a command line that does (read again with isGitPush). */
function pushesAmong(words: string[], from: number, to: number): boolean {
	for (let k = from; k < to; k++) {
		const w = words[k]!;
		if ((isGit(w) && gitPushesAt(words, k)) || (/\s/.test(w) && isGitPush(w.replace(/^[A-Za-z_][A-Za-z0-9_]*=/, "")))) return true;
	}
	return false;
}

/**
 * Whether one simple command pushes with git: git with a subcommand that pushes, or a git that pushes or a
 * command line that does among the values of variables set before it (GIT_PAGER="git push" git log), git's
 * global options (-c core.pager=…, -c alias.x='!git push') or the arguments of the program (xargs, nice,
 * bash -c, eval, ssh, git submodule foreach, git rebase -x…; not those of ARGS_AS_TEXT).
 */
function pushesWithGit(words: string[]): boolean {
	const i = programAt(words);
	if (i >= words.length) return false;
	if (pushesAmong(words, 0, i)) return true;
	const program = words[i]!;
	if (isGit(program)) {
		if (gitPushesAt(words, i)) return true;
		let j = i + 1;
		while (j < words.length && words[j]!.startsWith("-")) j += GIT_VALUE_OPTIONS.has(words[j]!) ? 2 : 1;
		if (pushesAmong(words, i + 1, Math.min(j, words.length))) return true;
		return !GIT_ARGS_AS_TEXT.has(words[j] ?? "") && pushesAmong(words, j + 1, words.length);
	}
	return !ARGS_AS_TEXT.has(program.split("/").at(-1)!) && pushesAmong(words, i + 1, words.length);
}

/** The old rule, a plain match on the words: whatever it asked is asked still. */
export const OLD_GIT_PUSH = /\bgit\s+push(\s|$)/;

/** The reading alone: any of its simple commands pushes with git, however git's options are written. */
function isGitPushParsed(line: string): boolean {
	return simpleCommands(line).some(pushesWithGit);
}

/**
 * Whether a command line pushes with git: the old rule matches, or the reading above finds a push the old rule
 * cannot see (git -C x push, xargs git push, bash -c "git push"…). Nothing the old rule matched is let through.
 */
export function isGitPush(line: string): boolean {
	return OLD_GIT_PUSH.test(line) || isGitPushParsed(line);
}

// ---- the engine's write commands and its tokens: never run by an agent --------------------------------

/** Programs of the engine interface (bin/pi-atrium, extensions/lib/engine-cli.ts), by their last path part. */
const ENGINE_PROGRAMS = new Set(["pi-atrium", "engine-cli.ts", "engine-cli.js", "engine-cli"]);
/** Its commands that write: what the person decides or answers, what atrium dispatches or reports. */
const ENGINE_WRITES = new Set(["decide", "answer", "dispatch", "report"]);
/** The plain match on the words (as OLD_GIT_PUSH is for git push): whatever it matches is denied. */
export const ENGINE_WRITE_RE = /(?:^|[\s/'"`=;&|(])(?:pi-atrium|engine-cli(?:\.[jt]s)?)['"]?(?:\s+-\S+)*\s+['"]?(?:decide|answer|dispatch|report|engine\s+pair)\b/;

/** Whether the engine program at words[at] is given a write command (its options skipped): decide…, engine pair. */
function engineWriteAt(words: string[], at: number): boolean {
	const rest = words.slice(at + 1).filter((w) => !w.startsWith("-"));
	return ENGINE_WRITES.has(rest[0] ?? "") || (rest[0] === "engine" && rest[1] === "pair");
}

/**
 * Whether a command line runs a write command of the engine interface: the plain match, or the reading
 * (simpleCommands): the engine program anywhere among the words (node engine-cli.ts decide, xargs pi-atrium
 * answer, env … pi-atrium dispatch), or a command line among them that does (bash -c "pi-atrium report").
 */
export function isEngineWrite(line: string): boolean {
	if (ENGINE_WRITE_RE.test(line)) return true;
	return simpleCommands(line).some((words) =>
		words.some((w, k) => (ENGINE_PROGRAMS.has(w.split("/").at(-1)!) && engineWriteAt(words, k)) || (/\s/.test(w) && isEngineWrite(w))),
	);
}

/** The engine's token hashes (config.ts engineAuthDir): its path, or a path part named engine-auth. */
function engineAuthPattern(): RegExp {
	const dir = engineAuthDir().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	return new RegExp(`${dir}(\\/|\\s|$|['"])|(^|[\\s'"=:/<>])engine-auth(\\/|\\s|$|['"])`);
}

/**
 * Engine mode: git settings that undo the second layer against push (lib/engine-git.ts): a remote's own
 * pushurl, another pushInsteadOf, or GIT_CONFIG_* set by the command.
 */
const ENGINE_GIT_CONFIG = /pushurl|pushinsteadof|\bGIT_CONFIG(_[A-Z0-9_]+)?\b/i;

/** The secrets rule's two parts: files and commands that hold or show a secret, and listing the environment. */
export const SECRET_FILES =
	/(^|[\s'"=/<>])\.env(?!\.(example|sample|template|dist)\b)(\.[\w.-]+)?(\s|$|['"])|\.aws\/(credentials|config|sso)|\.ssh\/|\.netrc\b|\.docker\/config\.json|\.config\/gh\/|\.pi\/agent\/auth\.json|\.pi\/(atrium|kit|atrium-credentials)\.env|\bmaster\.key\b|config\/credentials\/[\w.-]+\.key\b|\.(pem|p12|pfx)\b|\bid_(rsa|ed25519|ecdsa)\b|\bsecurity\s+find-(generic|internet)-password\b|\bcredentials:(show|edit)\b/;
/**
 * printenv, and a bare `env` at the start of the line. Asked like the rest of the secrets rule, except where
 * the bash tool's environment is the listed one and nothing else (permission-gate.ts, routine.ts envListing).
 */
export const ENV_LISTING = /\bprintenv\b|^\s*env\s*($|\|)/;

export const BASH_RULES: BashRule[] = [
	{ id: "engine-write", label: "執行引擎介面的寫入指令（decide、answer、dispatch、report、engine pair）", pattern: { test: isEngineWrite }, severity: "deny" },
	{ id: "engine-auth", label: "讀寫引擎的 token 雜湊檔（engine-auth）", pattern: engineAuthPattern(), severity: "deny" },
	...(engineMode() ? [{ id: "engine-git-config", label: "在引擎模式改 git 的推送設定（pushurl、pushInsteadOf、GIT_CONFIG_*）", pattern: ENGINE_GIT_CONFIG, severity: "deny" as const }] : []),
	{ id: "rm-recursive", label: "遞迴刪除檔案", pattern: /\brm\s+(-[a-zA-Z]*[rR][a-zA-Z]*|--recursive)\b/ },
	// engine mode: atrium pushes and opens the PR; an agent's push is denied (and its git cannot push: lib/engine-git.ts)
	{ id: "git-push", label: "git push", pattern: { test: isGitPush }, ...(engineMode() ? { severity: "deny" as const } : {}) },
	{
		id: "git-destructive",
		label: "會丟掉變更的 git 指令",
		pattern: /\bgit\s+(reset\s+--hard|clean\s+-[a-zA-Z]*f[a-zA-Z]*|branch\s+-D|worktree\s+remove\s+--force|stash\s+(drop|clear))\b/,
	},
	{ id: "sudo", label: "sudo", pattern: /\bsudo\b/ },
	{ id: "curl-sh", label: "下載後直接執行", pattern: /\b(curl|wget)\b[^|;&]*\|\s*(sudo\s+)?(ba|z|da)?sh\b/ },
	{
		id: "production",
		label: "動到 production",
		pattern: /\b(RAILS_ENV|RACK_ENV|NODE_ENV|APP_ENV)=prod(uction)?\b|--env[= ]prod(uction)?\b|\bkamal\s+deploy\b|\bcap\s+production\b/,
	},
	{
		id: "db-destructive",
		label: "破壞性資料庫指令",
		pattern: /\bdb:(drop|reset|schema:load|truncate_all)\b|\bDROP\s+(TABLE|DATABASE)\b|\bTRUNCATE\s+TABLE\b/i,
	},
	{
		id: "secrets",
		label: "讀寫機密檔（.env、金鑰、雲端憑證）",
		pattern: new RegExp(`${SECRET_FILES.source}|${ENV_LISTING.source}`),
	},
	{
		id: "cloud-cli",
		label: "使用雲端 / 基礎設施 CLI（會用到你的權限）",
		pattern:
			/(^|[\s;&|(])(aws|gcloud|az)\s+(?!sts\s+get-caller-identity\b|sso\s+login\b|--version\b)\S|\bkubectl\s+(apply|delete|create|edit|exec|scale|rollout|patch|replace|drain)\b|\bterraform\s+(apply|destroy|import|state\s+rm)\b|\bpulumi\s+(up|destroy)\b/,
	},
	{
		id: "github-write",
		label: "在 GitHub、GitLab 上做寫入動作",
		pattern:
			/\bglab\s+(mr\s+(create|merge|close|approve|update|note|delete)|repo\s+(create|delete|archive|fork)|release|variable|auth\s+login|api\b.*(-X|--method)\s*(POST|PUT|PATCH|DELETE))\b|\bgh\s+(repo\s+(create|delete|edit|rename|archive|fork)|pr\s+(create|merge|close|edit|comment|review)|issue\s+(create|close|delete|edit|comment)|release|secret|variable|workflow\s+(run|enable|disable)|run\s+(rerun|cancel|delete)|gist|ssh-key|auth\s+(token|refresh)|api\b.*(-X|--method)\s*(POST|PUT|PATCH|DELETE))\b/,
	},
	{
		id: "exfiltration",
		label: "把資料傳到外部",
		pattern:
			/\bcurl\b[^|;&]*(\s(-d|--data[\w-]*|-F|--form|-T|--upload-file)(\s|=|@)|\s-X\s*(POST|PUT|PATCH))|\bwget\b[^|;&]*--post-(data|file)|\b(scp|sftp)\s|\brsync\b[^|;&]*\s[\w.-]+@?[\w.-]+:|\b(nc|ncat|netcat|socat)\s|\b(ngrok|cloudflared)\s/,
	},
	{
		id: "hc-remote",
		label: "在其他機器上執行（herdr、ssh）",
		pattern: /\bssh\s+(?!-V\b)\S|\bhc\s+(run|exec|file|put|attach)\b[^|;&]*\s--on\b|\bhc\s+machine\s+(add|login|rm)\b/,
	},
	{ id: "hc-keys", label: "對其他 agent 按鍵（可能代為核准）", pattern: /\bhc\s+keys\b/ },
	{ id: "hc-force", label: "強制送訊息給 blocked 的 agent", pattern: /\bhc\s+send\b.*\s--force\b/ },
	{ id: "hc-server", label: "停止或重啟 herdr core", pattern: /\bhc\s+server\s+(stop|restart)\b/ },
	{
		id: "protected-config",
		label: "用 shell 改 pi-atrium、pi 設定、專案記憶或 herdr 設定",
		pattern: new RegExp(String.raw`${CONFIG_PATH}[^|;&]*${WRITE}|${WRITE}[^|;&]*${CONFIG_PATH}|\bpi\s+(install|remove|uninstall|update|config)\b`),
	},
	...dataRules(),
];

/** Files whose contents must not reach the model without your approval. */
export function isSecretPath(abs: string): boolean {
	const home = homedir();
	if (/(^|\/)\.env(\.[\w.-]+)?$/.test(abs) && !/\.env\.(example|sample|template|dist)$/.test(abs)) return true;
	if (/\.(pem|p12|pfx|key)$/.test(abs) || /(^|\/)id_(rsa|ed25519|ecdsa)(\.pub)?$/.test(abs)) return true;
	if (/(^|\/)config\/master\.key$/.test(abs) || /(^|\/)config\/credentials\/[^/]+\.key$/.test(abs)) return true;
	const homeSecrets = [".aws", ".ssh", ".netrc", ".docker/config.json", ".config/gh", ".pi/agent/auth.json", ".pi/atrium.env", ".pi/kit.env", ".pi/atrium-credentials.env", ".kube", ".gnupg"];
	if (process.env.PI_ATRIUM_ENV && isWithin(abs, process.env.PI_ATRIUM_ENV)) return true; // one office's atrium.env
	if (isWithin(abs, engineAuthDir())) return true; // the engine's token hashes (denied anyway: permission-gate)
	return homeSecrets.some((p) => isWithin(abs, join(home, p)));
}


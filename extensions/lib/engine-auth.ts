/**
 * The engine's pairing token (docs/engine-protocol.md, "配對"): atrium's hub makes one 32-byte token per
 * office (64 hex characters) and hands it to `pi-atrium engine pair` on stdin. pi-atrium keeps only its
 * sha256, in <engine-auth>/token.sha256 (config.ts engineAuthDir; the folder 0700, the file 0600), which no
 * agent may read or write (lib/rules.ts, permission-gate).
 *
 * - pair: trusted the first time only; once there is a hash, pairing again is refused (unauthorized).
 * - rotate: stdin's first line is the token in use, the second the new one.
 * - no unpair: a lost token is recovered only by the person deleting token.sha256 in a terminal, then pairing again.
 * - the write subcommands (later) check the token with authenticate(): stdin's first line, compared in
 *   constant time. A token in argv or the environment is never taken.
 *
 * The ledger gets an engine-auth record for each pair, rotate and failed check, with the first 8 hex of the
 * token's sha256 only: the token itself is never written anywhere.
 *
 * Before any check, pair or rotate, the folder and the file must be as store() leaves them (insecure()): the
 * folder a real folder, 0700, the file a regular file with one link, 0600, both the person's own. A link, a
 * second name or a looser mode means something other than this program has been at them: unauthorized, and
 * the reason in the ledger. This does not stop an agent of the same OS user from writing a new hash in place;
 * in engine mode the sandbox does (lib/sandbox.ts: the folder is neither readable nor writable there).
 */
import { createHash, timingSafeEqual } from "node:crypto";
import { chmodSync, closeSync, constants, existsSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, type Stats, writeSync } from "node:fs";
import { join } from "node:path";
import { appendLedger } from "./common.ts";
import { engineAuthDir } from "./config.ts";

/** What the hub makes: 32 random bytes, as 64 hex characters. */
const TOKEN_RE = /^[0-9a-f]{64}$/;
/** Environment variables a token might be put in by mistake: refused, never read. */
export const TOKEN_ENV = ["PI_ATRIUM_ENGINE_TOKEN", "ATRIUM_ENGINE_TOKEN"] as const;

export function tokenFile(): string {
	return join(engineAuthDir(), "token.sha256");
}

/** Whether this office is paired (the hash exists). */
export function paired(): boolean {
	return existsSync(tokenFile());
}

/** Why a token was not taken: the CLI turns it into an error of this kind (unauthorized: exit 7). */
export class AuthError extends Error {
	readonly kind: "unauthorized" | "usage";
	constructor(kind: "unauthorized" | "usage", message: string) {
		super(message);
		this.kind = kind;
	}
}

const sha256 = (token: string) => createHash("sha256").update(token, "utf8").digest("hex");
const fingerprint = (token: string | undefined) => (token ? sha256(token).slice(0, 8) : null);

/** The lines given on stdin (the token never comes from argv or the environment). */
export function stdinLines(read: () => string = () => readFileSync(0, "utf8")): string[] {
	let text: string;
	try {
		text = read();
	} catch {
		text = ""; // no stdin at all
	}
	return text.split("\n").map((l) => l.replace(/\r$/, "").trim());
}

/**
 * Refuse a token passed where it would show (argv: ps and shell history; the environment: child processes).
 * Any 64-hex word in argv is taken for one, except the value of `--expect` (an ask's digest, as long; the
 * write subcommands): that one only when it is the paired token itself.
 */
export function refuseTokenOutsideStdin(argv: string[], env: Record<string, string | undefined> = process.env): void {
	const looksLikeToken = (a: string, i: number) => TOKEN_RE.test(a.replace(/^--?[a-z-]+=/, "")) && (argv[i - 1] !== "--expect" || matches(a));
	if (argv.some(looksLikeToken)) {
		failed("argv", undefined);
		throw new AuthError("unauthorized", "token 不能放在參數裡（ps 和 shell 紀錄看得到），請從 stdin 的第一行給");
	}
	const named = TOKEN_ENV.find((k) => env[k]);
	if (named) {
		failed("env", undefined);
		throw new AuthError("unauthorized", `token 不能放在環境變數 ${named}，請從 stdin 的第一行給`);
	}
}

function failed(action: string, token: string | undefined, reason?: string) {
	appendLedger({ type: "engine-auth", action, decision: "denied", fingerprint: fingerprint(token), ...(reason ? { reason } : {}) });
}

/** lstat, or undefined when there is nothing there. */
function lstatOrNone(path: string): Stats | undefined {
	try {
		return lstatSync(path);
	} catch (e) {
		if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
		throw e;
	}
}

/**
 * Why the token's folder or hash is not as store() leaves it, for the ledger; undefined: it is (or there is
 * nothing yet). Never followed through a link (lstat). The mode and the owner only where there are uids (not Windows).
 */
export function insecure(): string | undefined {
	return notAsStored(engineAuthDir(), tokenFile());
}

/**
 * insecure() for any folder and file kept the same way (0700, 0600, one link, the person's own; also
 * lib/engine-decisions.ts): why they are not so, or undefined (also when there is nothing yet).
 */
export function notAsStored(dirPath: string, filePath: string): string | undefined {
	const uid = process.getuid?.();
	const dir = lstatOrNone(dirPath);
	if (!dir) return undefined;
	if (dir.isSymbolicLink()) return "dir_symlink";
	if (!dir.isDirectory()) return "dir_not_directory";
	if (uid !== undefined && (dir.mode & 0o777) !== 0o700) return "dir_mode";
	if (uid !== undefined && dir.uid !== uid) return "dir_owner";
	const file = lstatOrNone(filePath);
	if (!file) return undefined;
	if (file.isSymbolicLink()) return "file_symlink";
	if (!file.isFile()) return "file_not_regular";
	if (file.nlink !== 1) return "file_nlink";
	if (uid !== undefined && (file.mode & 0o777) !== 0o600) return "file_mode";
	if (uid !== undefined && file.uid !== uid) return "file_owner";
	return undefined;
}

/**
 * For engine info: the fingerprint of the hash on file (its first 8 hex: the first 8 hex of sha256(token), as
 * the ledger has it), for atrium to compare with the one of its own token. null when there is no hash (not
 * paired), and when the file or its folder is not as store() leaves it (insecure()), cannot be read, or does
 * not hold a sha256: then `problem` says why, and no fingerprint that looks fine is given.
 * Detection, not a guarantee: an agent that changes pi-atrium's code can make this report anything.
 */
export function storedFingerprint(): { fingerprint: string | null; problem: string | null } {
	let reason: string | undefined;
	try {
		reason = insecure();
	} catch {
		reason = "unreadable";
	}
	if (reason) return { fingerprint: null, problem: reason };
	let stored: string;
	try {
		// O_NOFOLLOW: a link put in since insecure() looked is not followed either
		const fd = openSync(tokenFile(), constants.O_RDONLY | constants.O_NOFOLLOW);
		try {
			stored = readFileSync(fd, "utf8").trim();
		} finally {
			closeSync(fd);
		}
	} catch (e) {
		const code = (e as NodeJS.ErrnoException).code;
		if (code === "ENOENT") return { fingerprint: null, problem: null };
		return { fingerprint: null, problem: code === "ELOOP" ? "file_symlink" : "unreadable" };
	}
	if (!/^[0-9a-f]{64}$/.test(stored)) return { fingerprint: null, problem: "file_malformed" };
	return { fingerprint: stored.slice(0, 8), problem: null };
}

/** insecure() as an AuthError (unauthorized: exit 7), with the reason in the ledger. */
function refuseInsecure(action: string, token: string | undefined): void {
	const reason = insecure();
	if (!reason) return;
	failed(action, token, reason);
	throw new AuthError("unauthorized", `token 雜湊檔或它的資料夾不是 pi-atrium 留下的樣子（${reason}），不採用；請在終端機檢查 ${tokenFile()}（資料夾 0700、檔案 0600、不能是連結）`);
}

/** Whether `token` is the paired one, in constant time. Unpaired, or no token: false. */
function matches(token: string | undefined): boolean {
	if (!token) return false;
	let stored: string;
	try {
		stored = readFileSync(tokenFile(), "utf8").trim();
	} catch {
		return false;
	}
	if (!/^[0-9a-f]{64}$/.test(stored)) return false;
	return timingSafeEqual(Buffer.from(stored, "hex"), Buffer.from(sha256(token), "hex"));
}

/**
 * For the write subcommands: stdin's first line must be the paired token. Not paired, a wrong token or none
 * at all: AuthError unauthorized (exit 7), and the failure in the ledger. Its fingerprint when it is the one.
 */
export function authenticate(action: string, lines: string[] = stdinLines()): string {
	const token = lines[0] || undefined;
	refuseInsecure(action, token);
	if (token && matches(token)) return fingerprint(token)!;
	failed(action, token, !paired() ? "not_paired" : token ? "wrong_token" : "no_token");
	throw new AuthError("unauthorized", !paired() ? "這個 office 還沒有配對（engine pair）" : token ? "token 不對" : "沒有給 token（stdin 的第一行）");
}

/** Write the hash of `token`: the folder 0700, the file 0600, replaced in one rename (or created only if absent). */
function store(token: string, { replace }: { replace: boolean }) {
	const dir = engineAuthDir();
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	chmodSync(dir, 0o700);
	const target = tokenFile();
	const path = replace ? `${target}.${process.pid}.tmp` : target;
	// "wx": never over an existing file (a pair racing another pair: one of them is refused)
	const fd = openSync(path, "wx", 0o600);
	try {
		writeSync(fd, `${sha256(token)}\n`);
	} finally {
		closeSync(fd);
	}
	chmodSync(path, 0o600);
	if (replace) renameSync(path, target);
}

function newToken(token: string | undefined, action: string): string {
	if (!token) {
		failed(action, token, "no_token");
		throw new AuthError("unauthorized", "沒有給 token（stdin）");
	}
	if (!TOKEN_RE.test(token)) {
		failed(action, token, "bad_new_token");
		throw new AuthError("usage", "新的 token 要是 64 個小寫 hex 字元（32 bytes），放在 stdin");
	}
	return token;
}

/** engine pair: the first pairing only. Already paired: unauthorized (use --rotate with the token in use). */
export function pair(lines: string[] = stdinLines()): { paired: true; fingerprint: string } {
	refuseInsecure("pair", lines[0] || undefined);
	if (paired()) {
		failed("pair", lines[0] || undefined, "already_paired");
		throw new AuthError("unauthorized", "這個 office 已經配對過了；要換 token 請用 engine pair --rotate（stdin 第一行舊的、第二行新的）");
	}
	const token = newToken(lines[0] || undefined, "pair");
	try {
		store(token, { replace: false });
	} catch (e) {
		if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
		failed("pair", token, "already_paired");
		throw new AuthError("unauthorized", "這個 office 已經配對過了");
	}
	appendLedger({ type: "engine-auth", action: "pair", decision: "paired", fingerprint: fingerprint(token) });
	return { paired: true, fingerprint: fingerprint(token)! };
}

/** engine pair --rotate: stdin's first line the token in use, the second the new one. The old one stops working. */
export function rotate(lines: string[] = stdinLines()): { paired: true; fingerprint: string } {
	authenticate("rotate", lines);
	const token = newToken(lines[1] || undefined, "rotate");
	store(token, { replace: true });
	appendLedger({ type: "engine-auth", action: "rotate", decision: "rotated", from: fingerprint(lines[0]), fingerprint: fingerprint(token) });
	return { paired: true, fingerprint: fingerprint(token)! };
}

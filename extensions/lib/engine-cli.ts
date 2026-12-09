/**
 * bin/pi-atrium: the engine interface as a command (docs/engine-protocol.md, protocol 1).
 *
 *   pi-atrium engine info
 *   pi-atrium engine pair [--rotate]       the token on stdin: first line (with --rotate: the one in use, then the new one)
 *   pi-atrium status [--all]
 *   pi-atrium board [--project <project>] [--all]
 *   pi-atrium req get <project>/<id>
 *   pi-atrium events [--since-seq <n> | --since <ts>] [--follow]
 *   pi-atrium answer <askId> [--choice <id>] [--note <text>] --expect <sha256>      the token on stdin: first line
 *   pi-atrium decide verify|approve|kill|accept <project>/<id> --expect <sha256>    the token on stdin: first line
 *   pi-atrium decide kill <project>/<id> --reason <text>                           (no kill ask open: opens one)
 *   pi-atrium dispatch --project <project> | --task  --key <key> [--id <id>] [--title <title>]
 *                                                   stdin: the token, then the request (lib/dispatch.ts)
 *   (every subcommand also takes --protocol <n>; `engine status` etc. are the same as `status`)
 *
 * One JSON object on stdout (events: one JSON line per event). On failure: nothing on stdout, exit != 0 and
 * { "protocol": 1, "error": { "kind", "message" } } on stderr.
 * Read-only, except engine pair (lib/engine-auth.ts), answer / decide (lib/engine-write.ts) and dispatch
 * (lib/dispatch.ts), which check the token first. Run with plain node (no pi): node --experimental-strip-types engine-cli.ts ...
 */
import { ID_RE, listReqs } from "./board-store.ts";
import { AuthError, authenticate, pair, refuseTokenOutsideStdin, rotate } from "./engine-auth.ts";
import { engineBoard, engineInfo, engineReq, engineStatus, PROTOCOL, PROTOCOLS, toEngineEvent } from "./engine.ts";
import { readFileSync } from "node:fs";
import { DispatchError, dispatch } from "./dispatch.ts";
import { answer, decide, WriteError } from "./engine-write.ts";
import { EventReader, lastSeq } from "./events.ts";

// config_missing (6) comes from the launcher (bin/pi-atrium), before node runs
type ErrorKind = "usage" | "not_found" | "protocol" | "unsupported" | "unauthorized" | "conflict" | "refused" | "io" | "internal";
const EXIT: Record<ErrorKind, number> = { usage: 2, not_found: 3, protocol: 4, unsupported: 5, unauthorized: 7, conflict: 8, refused: 9, io: 1, internal: 1 };

class EngineError extends Error {
	readonly kind: ErrorKind;
	readonly detail: Record<string, unknown> = {};
	constructor(kind: ErrorKind, message: string) {
		super(message);
		this.kind = kind;
	}
}

const USAGE =
	"用法：pi-atrium engine info | engine pair [--rotate]（token 從 stdin 給） | status [--all] | board [--project <專案>] [--all] | req get <專案>/<需求 id> | events [--since-seq <n> | --since <時間>] [--follow] | answer <askId> [--choice <id>] [--note <附註>] --expect <雜湊> | decide verify|approve|kill|accept <專案>/<需求 id> --expect <雜湊> | decide kill <專案>/<需求 id> --reason <理由> | dispatch --project <專案> | --task --key <key> [--id <建議 id>] [--title <標題>]（answer、decide、dispatch 的 token 從 stdin 的第一行給，dispatch 的需求內文接在後面；都可以加 --protocol <n>）";
/** How often `events --follow` looks for new lines. */
const FOLLOW_MS = 250;
/** run() returns this when it writes its own output (events). */
const STREAMING = Symbol("streaming");

type Args = {
	words: string[];
	all: boolean;
	follow: boolean;
	rotate: boolean;
	task: boolean;
	project?: string;
	protocol?: string;
	since?: string;
	sinceSeq?: string;
	choice?: string;
	note?: string;
	expect?: string;
	reason?: string;
	key?: string;
	id?: string;
	title?: string;
};
const VALUED = ["--project", "--protocol", "--since", "--since-seq", "--choice", "--note", "--expect", "--reason", "--key", "--id", "--title"] as const;
const SHA256_RE = /^[0-9a-f]{64}$/;
const PROJECT_RE = /^(_tasks|[a-z0-9][a-z0-9-]{0,47})$/;

/**
 * The subcommand, read before parse (which refuses what it does not know): the first word that is neither a
 * flag nor the value of one this protocol takes a value for.
 */
function commandOf(argv: string[]): string | undefined {
	for (let i = 0; i < argv.length; i++) {
		const a = argv[i]!;
		if ((VALUED as readonly string[]).includes(a)) i++;
		else if (!a.startsWith("-")) return a;
	}
	return undefined;
}

/** Split argv into positional words and the flags this protocol knows. */
function parse(argv: string[]): Args {
	const out: Args = { words: [], all: false, follow: false, rotate: false, task: false };
	for (let i = 0; i < argv.length; i++) {
		const a = argv[i]!;
		if (a === "--all") out.all = true;
		else if (a === "--follow") out.follow = true;
		else if (a === "--rotate") out.rotate = true;
		else if (a === "--task") out.task = true;
		else if ((VALUED as readonly string[]).includes(a)) {
			const v = argv[++i];
			if (v === undefined || v.startsWith("--")) throw new EngineError("usage", `${a} 後面要接一個值。${USAGE}`);
			if (a === "--project") out.project = v;
			else if (a === "--since") out.since = v;
			else if (a === "--since-seq") out.sinceSeq = v;
			else if (a === "--choice") out.choice = v;
			else if (a === "--note") out.note = v;
			else if (a === "--expect") out.expect = v;
			else if (a === "--reason") out.reason = v;
			else if (a === "--key") out.key = v;
			else if (a === "--id") out.id = v;
			else if (a === "--title") out.title = v;
			else out.protocol = v;
		} else if (a.startsWith("--")) throw new EngineError("usage", `不認得的選項 ${a}。${USAGE}`);
		else out.words.push(a);
	}
	return out;
}

export async function run(argv: string[]): Promise<unknown> {
	// a token is taken from stdin only: one in argv or the environment is refused before anything else
	refuseTokenOutsideStdin(argv);
	// the write commands check the token before anything else is looked at: a wrong or missing one is
	// unauthorized even with flags or words this protocol does not know
	const writing = commandOf(argv);
	let stdin = "";
	let fingerprint = "";
	if (writing === "answer" || writing === "decide") fingerprint = authenticate(writing);
	else if (writing === "dispatch") {
		stdin = readStdin();
		const nl = stdin.indexOf("\n");
		fingerprint = authenticate("dispatch", [(nl < 0 ? stdin : stdin.slice(0, nl)).replace(/\r$/, "").trim()]);
	}
	const args = parse(argv);
	if (args.protocol !== undefined && !PROTOCOLS.some((p) => String(p) === args.protocol)) {
		throw new EngineError("protocol", `這個引擎只支援協定版本 ${PROTOCOLS.join("、")}，不支援 ${args.protocol}`);
	}
	// `engine status|board|req|events` is the same as without `engine` (atrium calls them that way)
	if (args.words[0] === "engine" && ["status", "board", "req", "events"].includes(args.words[1] ?? "")) args.words.shift();
	const [command, ...rest] = args.words;
	const noMore = (extra: string[]) => {
		if (extra.length) throw new EngineError("usage", `多了參數：${extra.join(" ")}。${USAGE}`);
	};
	const noFlags = (...flags: ("all" | "project" | "since" | "since-seq" | "follow" | "rotate" | "choice" | "note" | "expect" | "reason" | "task" | "key" | "id" | "title")[]) => {
		const given = {
			task: args.task,
			key: args.key !== undefined,
			id: args.id !== undefined,
			title: args.title !== undefined,
			choice: args.choice !== undefined,
			note: args.note !== undefined,
			expect: args.expect !== undefined,
			reason: args.reason !== undefined,
			rotate: args.rotate,
			all: args.all,
			project: args.project !== undefined,
			since: args.since !== undefined,
			"since-seq": args.sinceSeq !== undefined,
			follow: args.follow,
		};
		for (const f of flags) if (given[f]) throw new EngineError("usage", `${command} 不接受 --${f}。${USAGE}`);
	};
	if (command !== "events") noFlags("since", "since-seq", "follow");
	if (!(command === "engine" && rest[0] === "pair")) noFlags("rotate");
	if (command !== "answer") noFlags("choice", "note");
	if (command !== "answer" && command !== "decide") noFlags("expect");
	if (command !== "decide") noFlags("reason");
	if (command !== "dispatch") noFlags("task", "key", "id", "title");

	switch (command) {
		case "engine":
			if (rest[0] === "pair") {
				noFlags("all", "project");
				// anything more is taken for a token in argv
				if (rest.length > 1) throw new EngineError("unauthorized", "token 不能放在參數裡，請從 stdin 給（engine pair 不接受其他參數）");
				return { protocol: PROTOCOL, ...(args.rotate ? rotate() : pair()) };
			}
			if (rest[0] !== "info") throw new EngineError("usage", USAGE);
			noMore(rest.slice(1));
			noFlags("all", "project");
			return engineInfo();
		case "status": {
			noMore(rest);
			noFlags("project");
			const eventsSeq = lastSeq(); // before the board: following from it never misses a change
			return engineStatus(listReqs(), { all: args.all, eventsSeq });
		}
		case "board":
			noMore(rest);
			if (args.project !== undefined && !PROJECT_RE.test(args.project)) throw new EngineError("usage", `專案名稱不對：${args.project}`);
			return engineBoard(listReqs(args.project), { all: args.all });
		case "req": {
			if (rest[0] !== "get" || rest.length !== 2) throw new EngineError("usage", USAGE);
			noFlags("all", "project");
			const { project, id } = refOf(rest[1]!);
			const out = engineReq(project, id);
			if (!out) throw new EngineError("not_found", `找不到需求 ${project}/${id}`);
			return out;
		}
		case "events":
			noMore(rest);
			noFlags("all", "project");
			return streamEvents(args);
		case "answer": {
			noFlags("all", "project");
			if (rest.length !== 1) throw new EngineError("usage", `要寫成 answer <askId> --expect <雜湊>。${USAGE}`);
			const expect = expectOf(args, true)!;
			return { protocol: PROTOCOL, ...(await answer(rest[0]!, { expect, ...(args.choice !== undefined ? { choice: args.choice } : {}), ...(args.note !== undefined ? { note: args.note } : {}) }, fingerprint)) };
		}
		case "decide": {
			noFlags("all", "project");
			if (rest.length !== 2) throw new EngineError("usage", `要寫成 decide verify|approve|kill|accept <專案>/<需求 id> --expect <雜湊>。${USAGE}`);
			const { project, id } = refOf(rest[1]!);
			const expect = expectOf(args, false);
			return { protocol: PROTOCOL, ...(await decide(rest[0]!, project, id, { ...(expect ? { expect } : {}), ...(args.reason !== undefined ? { reason: args.reason } : {}) }, fingerprint)) };
		}
		case "dispatch": {
			const nl = stdin.indexOf("\n");
			noFlags("all");
			noMore(rest);
			if (args.task === (args.project !== undefined)) throw new EngineError("usage", `要給 --project <專案> 或 --task 其中一個。${USAGE}`);
			if (args.project !== undefined && !PROJECT_RE.test(args.project)) throw new EngineError("usage", `專案名稱不對：${args.project}`);
			if (args.key === undefined) throw new EngineError("usage", `要帶 --key <這個請求的 id>（重送時用同一個）。${USAGE}`);
			const text = nl < 0 ? "" : stdin.slice(nl + 1);
			const out = await dispatch({ task: args.task, key: args.key, text, ...(args.project !== undefined ? { project: args.project } : {}), ...(args.id !== undefined ? { id: args.id } : {}), ...(args.title !== undefined ? { title: args.title } : {}) }, fingerprint);
			return { protocol: PROTOCOL, ...out };
		}
		case "report":
			throw new EngineError("unsupported", `${command} 這個引擎還沒實作（見 engine info 的 capabilities）`);
		default:
			throw new EngineError("usage", command ? `不認得的子指令 ${command}。${USAGE}` : USAGE);
	}
}

/** All of stdin (the token on its first line; for dispatch, the request after it); none at all: "". */
function readStdin(): string {
	try {
		return readFileSync(0, "utf8");
	} catch {
		return "";
	}
}

/** <project>/<id>, checked. */
function refOf(ref: string): { project: string; id: string } {
	const slash = ref.indexOf("/");
	const project = ref.slice(0, slash);
	const id = ref.slice(slash + 1);
	if (slash < 0 || !PROJECT_RE.test(project) || !ID_RE.test(id)) throw new EngineError("usage", `要寫成 <專案>/<需求 id>：${ref}`);
	return { project, id };
}

/** --expect: an ask's digest (64 lowercase hex). */
function expectOf(args: Args, required: boolean): string | undefined {
	if (args.expect === undefined) {
		if (required) throw new EngineError("usage", `要帶 --expect <這筆確認的雜湊>。${USAGE}`);
		return undefined;
	}
	if (!SHA256_RE.test(args.expect)) throw new EngineError("usage", `--expect 要是 64 個小寫 hex 字元（askDigest）：${args.expect}`);
	return args.expect;
}

/** Events as JSON lines; with --follow, keeps going until SIGTERM / SIGINT. Resume with --since-seq. */
function streamEvents(args: Args): typeof STREAMING {
	if (args.since !== undefined && args.sinceSeq !== undefined) throw new EngineError("usage", `--since-seq 和 --since 只能擇一。${USAGE}`);
	let since: number | undefined;
	if (args.since !== undefined) {
		since = Date.parse(args.since);
		if (Number.isNaN(since)) throw new EngineError("usage", `--since 要是時間，例如 2026-12-07T15:04:05.000Z：${args.since}`);
	}
	let sinceSeq: number | undefined;
	if (args.sinceSeq !== undefined) {
		if (!/^(0|[1-9]\d{0,15})$/.test(args.sinceSeq)) throw new EngineError("usage", `--since-seq 要是 0 或正整數：${args.sinceSeq}`);
		sinceSeq = Number(args.sinceSeq);
	}
	const reader = new EventReader({ sinceSeq, since });
	const flush = () => {
		const lines = reader.poll().map((e) => `${JSON.stringify(toEngineEvent(e))}\n`);
		if (lines.length) process.stdout.write(lines.join(""));
	};
	flush();
	if (args.follow) {
		const timer = setInterval(flush, FOLLOW_MS);
		// stop cleanly: let pending output drain, then exit 0
		const stop = () => clearInterval(timer);
		process.on("SIGTERM", stop);
		process.on("SIGINT", stop);
		process.stdout.on("error", stop); // the reader went away
	}
	return STREAMING;
}

function fail(kind: ErrorKind, message: string, detail: Record<string, unknown> = {}): never {
	process.stderr.write(`${JSON.stringify({ protocol: PROTOCOL, error: { kind, message, ...detail } })}\n`);
	process.exit(EXIT[kind]);
}

try {
	const out = await run(process.argv.slice(2));
	if (out !== STREAMING) process.stdout.write(`${JSON.stringify(out)}\n`);
} catch (e) {
	if (e instanceof EngineError || e instanceof WriteError) fail(e.kind, e.message, e.detail);
	if (e instanceof DispatchError) fail(e.kind, e.message);
	if (e instanceof AuthError) fail(e.kind, e.message);
	const code = (e as NodeJS.ErrnoException).code;
	fail(code && /^E[A-Z]+$/.test(code) ? "io" : "internal", (e as Error).message ?? String(e));
}

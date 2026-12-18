/**
 * bin/pi-atrium: the board as JSON, read-only (docs/engine-protocol.md, protocol 1). The pi-atrium mod for the
 * Herdr App reads `status`; anything else may read the rest.
 *
 *   pi-atrium engine info
 *   pi-atrium status [--all]
 *   pi-atrium board [--project <project>] [--all]
 *   pi-atrium req get <project>/<id>
 *   pi-atrium events [--since-seq <n> | --since <ts>] [--follow]
 *   (every subcommand also takes --protocol <n>; `engine status` etc. are the same as `status`)
 *
 * One JSON object on stdout (events: one JSON line per event). On failure: nothing on stdout, exit != 0 and
 * { "protocol": 1, "error": { "kind", "message" } } on stderr. Nothing here writes: answering, deciding and
 * handing over work are the dispatcher's, in pi. Run with plain node (no pi): node --experimental-strip-types engine-cli.ts ...
 */
import { ID_RE, listReqs } from "./board-store.ts";
import { engineBoard, engineInfo, engineReq, engineStatus, PROTOCOL, PROTOCOLS, toEngineEvent } from "./engine.ts";
import { EventReader, lastSeq } from "./events.ts";

// config_missing (6) comes from the launcher (bin/pi-atrium), before node runs
type ErrorKind = "usage" | "not_found" | "protocol" | "unsupported" | "io" | "internal";
const EXIT: Record<ErrorKind, number> = { usage: 2, not_found: 3, protocol: 4, unsupported: 5, io: 1, internal: 1 };

class EngineError extends Error {
	readonly kind: ErrorKind;
	constructor(kind: ErrorKind, message: string) {
		super(message);
		this.kind = kind;
	}
}

const USAGE =
	"用法：pi-atrium engine info | status [--all] | board [--project <專案>] [--all] | req get <專案>/<需求 id> | events [--since-seq <n> | --since <時間>] [--follow]（都可以加 --protocol <n>）";
/** How often `events --follow` looks for new lines. */
const FOLLOW_MS = 250;
/** run() returns this when it writes its own output (events). */
const STREAMING = Symbol("streaming");

type Args = {
	words: string[];
	all: boolean;
	follow: boolean;
	project?: string;
	protocol?: string;
	since?: string;
	sinceSeq?: string;
};
const VALUED = ["--project", "--protocol", "--since", "--since-seq"] as const;
const PROJECT_RE = /^(_tasks|[a-z0-9][a-z0-9-]{0,47})$/;

/** Split argv into positional words and the flags this protocol knows. */
function parse(argv: string[]): Args {
	const out: Args = { words: [], all: false, follow: false };
	for (let i = 0; i < argv.length; i++) {
		const a = argv[i]!;
		if (a === "--all") out.all = true;
		else if (a === "--follow") out.follow = true;
		else if ((VALUED as readonly string[]).includes(a)) {
			const v = argv[++i];
			if (v === undefined || v.startsWith("--")) throw new EngineError("usage", `${a} 後面要接一個值。${USAGE}`);
			if (a === "--project") out.project = v;
			else if (a === "--since") out.since = v;
			else if (a === "--since-seq") out.sinceSeq = v;
			else out.protocol = v;
		} else if (a.startsWith("--")) throw new EngineError("usage", `不認得的選項 ${a}。${USAGE}`);
		else out.words.push(a);
	}
	return out;
}

export async function run(argv: string[]): Promise<unknown> {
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
	const noFlags = (...flags: ("all" | "project" | "since" | "since-seq" | "follow")[]) => {
		const given = {
			all: args.all,
			project: args.project !== undefined,
			since: args.since !== undefined,
			"since-seq": args.sinceSeq !== undefined,
			follow: args.follow,
		};
		for (const f of flags) if (given[f]) throw new EngineError("usage", `${command} 不接受 --${f}。${USAGE}`);
	};
	if (command !== "events") noFlags("since", "since-seq", "follow");

	switch (command) {
		case "engine":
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
		case "answer":
		case "decide":
		case "dispatch":
		case "report":
			throw new EngineError("unsupported", `${command} 不提供：pi-atrium 的介面只讀，回答、決定和交派都在總管那裡做（見 engine info 的 capabilities）`);
		default:
			throw new EngineError("usage", command ? `不認得的子指令 ${command}。${USAGE}` : USAGE);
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

function fail(kind: ErrorKind, message: string): never {
	process.stderr.write(`${JSON.stringify({ protocol: PROTOCOL, error: { kind, message } })}\n`);
	process.exit(EXIT[kind]);
}

try {
	const out = await run(process.argv.slice(2));
	if (out !== STREAMING) process.stdout.write(`${JSON.stringify(out)}\n`);
} catch (e) {
	if (e instanceof EngineError) fail(e.kind, e.message);
	const code = (e as NodeJS.ErrnoException).code;
	fail(code && /^E[A-Z]+$/.test(code) ? "io" : "internal", (e as Error).message ?? String(e));
}

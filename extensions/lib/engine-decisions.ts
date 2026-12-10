/**
 * The source of each answer the engine interface gives (answer, decide; docs/engine-protocol.md, "回答的來源"):
 * one JSON line per answer in <engine-decisions>/decisions.jsonl (config.ts engineDecisionsDir), written by
 * bin/pi-atrium after it checked the token, before the answer goes to the flow store.
 *
 * It is the only thing that says an answer by the person in the flow store came from atrium (lib/ask-view.ts
 * hasSource, lib/ask-bridge.ts). In engine mode pi runs in the sandbox, where this folder is read only
 * (lib/sandbox.ts) while the flow store and the ledger are not: an agent can write an answer and a ledger
 * record, never a source here. The ledger still gets an `engine-decision` record, as a record only.
 *
 * The folder and the file are kept as the token's hash is (lib/engine-auth.ts notAsStored): a real folder
 * 0700, a regular file with one link 0600, both the person's own. When they are not, nothing is written
 * (recordDecision throws) and nothing in them counts as a source (sources() is empty).
 *
 * No pi imports: bin/pi-atrium runs it with plain node.
 */
import { chmodSync, closeSync, constants, existsSync, fstatSync, fsyncSync, mkdirSync, openSync, readFileSync, writeSync } from "node:fs";
import { join } from "node:path";
import { clock } from "./common.ts";
import { engineDecisionsDir } from "./config.ts";
import { notAsStored } from "./engine-auth.ts";

export interface Decision {
	askId: string;
	choice: string | null;
	/** The first 8 hex of the token's sha256. */
	fingerprint: string;
	note?: string;
}

export const decisionsFile = () => join(engineDecisionsDir(), "decisions.jsonl");

/** Why the folder or the file is not as recordDecision leaves them; undefined: it is, or there is nothing yet. */
export const decisionsProblem = () => notAsStored(engineDecisionsDir(), decisionsFile());

export class DecisionError extends Error {}

/** Append one source (O_APPEND, never through a link); throws DecisionError when it cannot. */
export function recordDecision(d: Decision): void {
	const dir = engineDecisionsDir();
	if (!existsSync(dir)) {
		mkdirSync(dir, { recursive: true, mode: 0o700 });
		chmodSync(dir, 0o700);
	}
	const problem = decisionsProblem();
	if (problem) throw new DecisionError(`engine-decisions 的狀態不對（${problem}），不寫來源`);
	const fd = openSync(decisionsFile(), constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW, 0o600);
	try {
		const st = fstatSync(fd);
		const uid = process.getuid?.();
		if (!st.isFile() || st.nlink !== 1 || (uid !== undefined && ((st.mode & 0o777) !== 0o600 || st.uid !== uid))) {
			throw new DecisionError("engine-decisions/decisions.jsonl 的狀態不對，不寫來源");
		}
		const line = { ts: clock().toISOString(), source: "atrium", ...d };
		writeSync(fd, `${JSON.stringify(line)}\n`);
		fsyncSync(fd);
	} finally {
		closeSync(fd);
	}
}

/** [askId, choice] of every source, as sourceKey makes them; none when the folder or the file is not as kept. */
export function sources(): Set<string> {
	const out = new Set<string>();
	if (decisionsProblem() !== undefined || !existsSync(decisionsFile())) return out;
	for (const line of readFileSync(decisionsFile(), "utf8").split("\n")) {
		if (!line) continue;
		try {
			const r = JSON.parse(line) as Partial<Decision>;
			if (typeof r.askId === "string" && (typeof r.choice === "string" || r.choice === null)) out.add(sourceKey(r.askId, r.choice));
		} catch {
			// a line cut off by a crash: not a source
		}
	}
	return out;
}

export const sourceKey = (askId: unknown, choice: unknown) => JSON.stringify([askId, choice]);

/** Whether atrium gave this answer (this askId and choice) through the engine interface. */
export const decided = (askId: string, choice: string | null) => sources().has(sourceKey(askId, choice));

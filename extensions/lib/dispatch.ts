/**
 * `pi-atrium dispatch` (docs/engine-protocol.md): the front end (atrium) hands the person's request to this
 * office. bin/pi-atrium checks the token first (lib/engine-auth.ts); here:
 *
 * 1. The key (--key, the front end's request id) makes it idempotent: <STATE>/dispatch-keys/<sha256(key)>.json
 *    is created exclusively before anything else. The same key again returns what the first call returned,
 *    and creates and starts nothing.
 * 2. The engine names the requirement: --id is only a suggestion, taken when it is free and well formed.
 * 3. The requirement (queued) or the task (as task_start makes it) goes on the board. Anything that fails
 *    before that is an error as usual (nothing on stdout), and the key is let go, so it can be sent again.
 * 4. Its owner is told (hc send) or started (hc run … -- env PI_ATRIUM_ENGINE=1 … pi-owner). When that fails
 *    the requirement stays: exit 0 with owner null and ownerError { kind, message, retryable }, kind as hc
 *    says it (unavailable when hc cannot be run at all).
 *
 * No pi imports: bin/pi-atrium runs it with plain node.
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ID_RE, type Requirement, readReq, writeReq } from "./board-store.ts";
import { appendLedger, clock, getRole, ownerOf, STATE_DIR, TASKS_PROJECT, TASKS_ROOT } from "./common.ts";
import { defaultBranch } from "./branch-name.ts";
import { installMainGuard, projectPath } from "./main-checkout.ts";
import { newId, renderTaskMd, taskRequirement } from "./task-brief.ts";
import { type Agent, type HcExec, type HcResult, ownerHandoff, sendOrStart, StartError, taskHandoff } from "./restart.ts";

export { projectPath } from "./main-checkout.ts";

export class DispatchError extends Error {
	readonly kind: "usage" | "not_found" | "io";
	constructor(kind: DispatchError["kind"], message: string) {
		super(message);
		this.kind = kind;
	}
}

export interface OwnerError {
	/** hc's error kind (spawn_failed, unavailable, blocked, not_found, invalid_params…); unavailable: hc could not be run. */
	kind: string;
	message: string;
	/** Whether the same start may work later (hc or its server back); false: it never will as asked (a bad name). */
	retryable: boolean;
}

export interface Dispatched {
	project: string;
	id: string;
	/** The owner's herdr name (with the office's prefix); null when it could not be told or started. */
	owner: string | null;
	ownerError?: OwnerError;
}

/** --key: the front end's id for this request (a UUID, or any 8 to 128 of these characters). */
export const KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/;
/** hc's kinds that will not change by trying again later. */
const FINAL = new Set(["invalid_params", "usage", "bad_request"]);
/** How long a second call with the same key waits for the first one to finish. */
const WAIT_MS = 10_000;
const BIN = fileURLToPath(new URL("../../bin/", import.meta.url));

export const dispatchKeysDir = () => join(STATE_DIR, "dispatch-keys");
const keyFile = (key: string) => join(dispatchKeysDir(), `${createHash("sha256").update(key).digest("hex")}.json`);

type KeyRecord = { key: string; at: string; state: "creating" | "done"; project: string; id?: string; result?: Dispatched };

export async function dispatch(p: { project?: string; task: boolean; key: string; id?: string; title?: string; text: string }, fingerprint: string): Promise<Dispatched> {
	if (!KEY_RE.test(p.key)) throw new DispatchError("usage", `--key 要是 8 到 128 個字元，英數開頭，可以有 . _ : -（例如 UUID）：${p.key}`);
	const text = p.text.trim();
	if (!text) throw new DispatchError("usage", "需求內文要接在 stdin 的 token 後面（第二行起）");
	const project = p.task ? TASKS_PROJECT : p.project!;
	const file = keyFile(p.key);
	mkdirSync(dispatchKeysDir(), { recursive: true, mode: 0o700 });
	const record: KeyRecord = { key: p.key, at: clock().toISOString(), state: "creating", project };
	try {
		writeFileSync(file, JSON.stringify(record), { flag: "wx", mode: 0o600 });
	} catch (e) {
		if ((e as NodeJS.ErrnoException).code === "EEXIST") return sameKey(file);
		throw new DispatchError("io", `記不下 --key：${(e as Error).message}`);
	}
	// until the requirement is on the board, a failure lets the key go
	let r: Requirement;
	let start: () => Promise<OwnerError | undefined>;
	try {
		({ r, start } = p.task ? newTask(p, text) : newRequirement(project, p, text));
		writeReq(r);
	} catch (e) {
		rmSync(file, { force: true });
		throw e instanceof DispatchError ? e : new DispatchError("io", `需求建立不了：${(e as Error).message}`);
	}
	writeFileSync(file, JSON.stringify({ ...record, id: r.id }), { mode: 0o600 });
	appendLedger({ type: "engine-dispatch", source: "atrium", fingerprint, project: r.project, id: r.id, owner: r.owner ?? null });
	const ownerError = await start();
	const result: Dispatched = { project: r.project, id: r.id, owner: ownerError ? null : r.owner!, ...(ownerError ? { ownerError } : {}) };
	if (ownerError) appendLedger({ type: "engine-dispatch-owner", project: r.project, id: r.id, ok: false, ...ownerError });
	writeFileSync(file, JSON.stringify({ ...record, id: r.id, state: "done", result } satisfies KeyRecord), { mode: 0o600 });
	return result;
}

/** The same key again: what the first call returned (it may still be finishing: waited for, up to WAIT_MS). */
async function sameKey(file: string): Promise<Dispatched> {
	const until = Date.now() + WAIT_MS;
	for (;;) {
		let rec: KeyRecord | undefined;
		try {
			rec = JSON.parse(readFileSync(file, "utf8")) as KeyRecord;
		} catch {
			// being rewritten, or let go by a first call that failed
		}
		if (rec?.state === "done" && rec.result) return rec.result;
		if (!existsSync(file)) throw new DispatchError("io", "同一個 --key 的上一次呼叫失敗了，請再送一次");
		if (Date.now() > until) {
			if (rec?.id) return { project: rec.project, id: rec.id, owner: null, ownerError: { kind: "in_progress", message: "同一個 --key 的上一次呼叫還在啟動負責人", retryable: true } };
			throw new DispatchError("io", "同一個 --key 的上一次呼叫還沒建立需求");
		}
		await new Promise((done) => setTimeout(done, 100));
	}
}

/** The id: the suggestion when it is well formed and free, else made from the title (made unique). */
function freeId(suggestion: string | undefined, title: string, taken: (id: string) => boolean): string {
	if (suggestion && ID_RE.test(suggestion) && !taken(suggestion)) return suggestion;
	const base = newId(title).slice(0, 58);
	for (let n = 1; ; n++) {
		const id = n === 1 ? base : `${base}-${n}`;
		if (!taken(id)) return id;
	}
}

const titleOf = (p: { title?: string }, text: string) => (p.title?.trim() || text.split("\n")[0]!.trim()).slice(0, 80);

/** A project's requirement, queued for its owner; the owner told or started. */
function newRequirement(project: string, p: { id?: string; title?: string }, text: string) {
	let path: string | undefined;
	try {
		path = projectPath(project);
	} catch (e) {
		throw new DispatchError("not_found", (e as Error).message);
	}
	if (!path) throw new DispatchError("not_found", `找不到專案 ${project}（專案根目錄底下的 git repo）`);
	const title = titleOf(p, text);
	const id = freeId(p.id, title, (x) => readReq(project, x) !== undefined);
	const now = clock().toISOString();
	const owner = ownerOf(project);
	const r: Requirement = {
		id,
		project,
		projectPath: path,
		title,
		status: "queued",
		branch: defaultBranch(id),
		owner,
		created: now,
		updated: now,
		prs: {},
		verified: {},
		history: [{ ts: now, status: "queued", note: "atrium 交派", by: getRole() }],
	};
	const message = `新需求 ${id}「${title}」已經在看板上（排隊中），需求 id 請用 ${id}（req_update、req_define 都用這個 id）：\n\n${text}`;
	const start = async () => {
		const err = await tellOrStart(owner, path, "pi-owner", message, (prev) => ownerHandoff(hc, project, path, prev));
		if (!err) guardMain(project, path);
		return err;
	};
	return { r, start };
}

/** A task, as task_start makes it (kind other); its assistant started. */
function newTask(p: { id?: string; title?: string }, text: string) {
	const title = titleOf(p, text);
	const id = freeId(p.id, title, (x) => readReq(TASKS_PROJECT, x) !== undefined || existsSync(join(TASKS_ROOT, x)));
	const dir = join(TASKS_ROOT, id);
	const r = taskRequirement({ id, dir, title, brief: text, kind: "other", done: [], by: getRole() });
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, "TASK.md"), renderTaskMd(r, "other"));
	appendLedger({ type: "task-start", id, kind: "other" });
	return { r, start: () => tellOrStart(r.owner!, dir, "pi-assistant", `任務說明在 ${dir}/TASK.md，現在開始。`, taskHandoff(r.owner!, dir, false)) };
}

/**
 * The pre-commit hook in the project's repo once its owner has been told or started (best effort: a failure
 * is written to the ledger, the dispatch stands). req_worktree installs it too.
 */
function guardMain(project: string, path: string): void {
	try {
		const hook = installMainGuard(path);
		appendLedger({ type: "main-guard", project, ok: hook.ok, message: hook.message, by: "dispatch" });
	} catch (e) {
		appendLedger({ type: "main-guard", project, ok: false, message: (e as Error).message, by: "dispatch" });
	}
}

/**
 * Tell the agent if it runs (hc send), else start it in `cwd` (hc run); one herdr reports finished is removed and
 * started again with `handoff` first (lib/restart.ts). It gets this office's settings and engine mode on its command
 * line: hc's server, not this process, is its parent.
 */
async function tellOrStart(name: string, cwd: string, launcher: string, message: string, handoff: Agent["handoff"]): Promise<OwnerError | undefined> {
	const env = Object.entries(process.env)
		.filter(([k, v]) => v !== undefined && (k.startsWith("PI_ATRIUM_") || k === "HOME") && k !== "PI_ATRIUM_ENGINE" && k !== "PI_ATRIUM_ROLE")
		.map(([k, v]) => `${k}=${v}`)
		.sort();
	const run = (m: string) => ["run", "--json", "--bg", "--outlive-parent", "--no-parent", "--name", name, "--cwd", cwd, "--", "env", "PI_ATRIUM_ENGINE=1", ...env, join(BIN, launcher), m];
	try {
		await sendOrStart(hc, { name, cwd, message, run, handoff, first: "send" });
		return undefined;
	} catch (e) {
		if (!(e instanceof StartError)) throw e;
		if (e.result) return ownerError(e.result);
		// no hc result: a restart that failed (its message says the step), one elsewhere, or one still spawning
		// (spawn_failed, not in_progress: that one promises the final result to a resend with the same key)
		const kind = e.kind === "name_conflict" ? "name_conflict" : "spawn_failed";
		return { kind, message: e.message, retryable: !FINAL.has(kind) };
	}
}

/** hc's error as it reports it ({"error":{"kind","message"}} on stderr); not there or not answering: unavailable. */
function ownerError(r: HcResult): OwnerError {
	let reported: { kind?: string; message?: string } | undefined;
	try {
		reported = (JSON.parse(r.stderr.trim().split("\n").at(-1) ?? "") as { error?: { kind?: string; message?: string } }).error;
	} catch {}
	const kind = reported?.kind ?? "spawn_failed";
	return { kind, message: reported?.message ?? (r.stderr.trim() || r.error || ""), retryable: !FINAL.has(kind) };
}

/** One hc command, as pi.exec reports it; hc not there or not answering: code 127 and hc's error shape (unavailable) on stderr. */
const hc: HcExec = (args, timeout = 60_000) =>
	new Promise((done) =>
		execFile("hc", args, { timeout }, (e, stdout, stderr) => {
			if (!e) return done({ code: 0, stdout: String(stdout), stderr: String(stderr) });
			const gone = (message: string) => done({ code: 127, stdout: "", stderr: JSON.stringify({ error: { kind: "unavailable", message } }), killed: !!e.killed });
			if ((e as NodeJS.ErrnoException).code === "ENOENT") return gone("找不到 hc（herdr-core）");
			if (e.killed) return gone("hc 沒有回應");
			done({ code: typeof e.code === "number" ? e.code : 1, stdout: String(stdout), stderr: String(stderr), error: e.message });
		}),
	);

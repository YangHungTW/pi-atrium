/**
 * permission-gate: ask before dangerous actions.
 *
 * - Interactive: shows a confirm dialog with blockedKind "permission".
 *   pi then reports `blocked (permission)` to herdr on its own, so the lead
 *   is notified and the person can approve from the herdr pane or phone.
 *   While the dialog waits it is also an open ask in the flow store (lib/permission-ask.ts): who asks, in which
 *   terminal, under which rule, the whole command. The dispatcher is told of it and lists it (board, /status),
 *   so the person knows what is asked and where. Only this pane's dialog answers it (engine mode: or a
 *   token-checked answer of the engine interface); the store is a record, never a way to approve. The person
 *   can have the keys pressed in this dialog from the dispatcher's pane (/asks, lib/ask-relay.ts).
 * - No UI (print/json mode): the action is blocked.
 * - Rules with severity "deny" (the engine's write commands and tokens; git push in engine mode) block
 *   outright, with no dialog: not even the person's approval lets them through.
 * - Engine mode (PI_ATRIUM_ENGINE=1): the manager (dispatcher) does not run, and the agents' git cannot
 *   push (lib/engine-git.ts).
 * - Dispatcher, owner, worker, reviewer, verifier and assistant never write a project's main checkout
 *   (lib/main-checkout.ts): write / edit there are refused (the owner's own .pi-task/ excepted), and so is a
 *   bash command whose text names a path there (realpath, any letter case) and writes or cds there, or tries a
 *   way past the pre-commit hook. A path that a command only reads (cat <main checkout>/.pi-task/req/x/REQ.md;
 *   git status) does not count. The assistant is pointed to the project's owner instead; its own task folder
 *   stays writable even when it is a repo. No guarantee: a command can build a path the text does not show
 *   (the cases above are examples, not a list), so the pre-commit hook is the second line.
 * - Routine work in a requirement's worktree is not asked (lib/routine.ts): rm -r inside the worktree or of a
 *   scratch folder under /tmp, `rm -rf` as the text grep looks for, db: tasks with RAILS_ENV=test, curl to the
 *   app on localhost or a compose service, docker's --env-file .env. Nothing else: every other rule, and
 *   anything those readings do not recognise, asks as before.
 * - `env` and `printenv` list the bash tool's own environment, which holds only the listed variables
 *   (shell-env.ts): not asked, in any role, as long as the bash tool of this session is shell-env's
 *   (envWhitelisted). With any other bash tool they ask as the rest of the secrets rule does.
 * - The global allowCommands in atrium.json, then a project's allowCommands (lib/allowlist.ts), skip the ask once
 *   the person approved that exact list (the list install.sh put there counts as approved); never for
 *   NEVER_ALLOWED (git push, production, sudo, protected config…), and the global list never for secrets.
 * - allowWrite in atrium.json: folders the write and edit tools change without the outside-the-project ask, once the
 *   person approved that exact list (writeAllowed). Only that ask: everything checked before it stays (pi-atrium's own
 *   files, the board, memory, secrets, a requirement's main checkout). The real path counts, so a link inside an
 *   allowed folder that points elsewhere still asks. The bash tool is not about folders: its rules stay as they are.
 *
 * Every decision is written to the ledger (a pass without asking: decision "auto-allowed", by "context",
 * "global-allow" or "project-allow"). An ask or a block of a bash command also has `match`: the part of the
 * command the rule's pattern hit (the detail is cut at 300 characters).
 */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { absPath, appendLedger, ATRIUM_HOME, BOARD_DIR, getRole, IMPOSSIBLE_FILE, isReallyWithin, isWithin, MEMORY_ROOT, PLUGINS_DIR, realPath, STATE_DIR, TASK_DIR, TASKS_ROOT } from "./lib/common.ts";
import { engineAuthDir, loadConfig, managerEnabled } from "./lib/config.ts";
import { blockAgentPush } from "./lib/engine-git.ts";
import { allowApproved, allowMatches, GLOBAL_NEVER_ALLOWED, globalAllowKey, NEVER_ALLOWED, recordAllowApproval } from "./lib/allowlist.ts";
import { bashWritesMain, HOOK_BYPASS, inMainCheckout, mainScope } from "./lib/main-checkout.ts";
import { askPermission } from "./lib/permission-ask.ts";
import { awayHint } from "./lib/away.ts";
import { loadProject } from "./lib/project.ts";
import { ENV_LISTING_REASON, envListing, routineReason, worktreeContext } from "./lib/routine.ts";
import { BASH_RULES, type BashRule, flowStoreDir, isSecretPath } from "./lib/rules.ts";

export { BASH_RULES, isSecretPath } from "./lib/rules.ts";

/**
 * The roles held to the main-checkout rules: those that develop only in a requirement's worktree, and the assistant,
 * which works in its task folder and leaves projects to their owners. Solo (pi on its own) and the admin are not
 * (the admin's gate, admin.ts, asks for each action and says when it is a main checkout).
 */
const WORKTREE_ROLES = new Set(["dispatcher", "owner", "worker", "reviewer", "verifier", "assistant"]);
const MAIN_REASON = (main: string) =>
	getRole() === "assistant"
		? `不能改專案的主 checkout（${main}）。助理不改專案：用 task_update（status=blocked）說明要改什麼，由總管轉交該專案的負責人（負責人會在需求的 worktree 裡做）。讀檔不受影響。`
		: `不能改專案的主 checkout（${main}）。開發一律在需求的 worktree：負責人用 req_worktree 建好，再用 worker_start 派 worker（負責人只能寫自己的 .pi-task/）。`;

/** The main checkouts this call is checked against: an assistant's own task folder is its own, even as a repo. */
const scopeFor = (cwd: string) => mainScope(cwd, getRole() === "assistant" ? [TASKS_ROOT] : []);

/** The part of a command a rule's pattern hit, for the ledger (RegExp rules only), cut at 120 characters. */
function matched(pattern: { test(command: string): boolean }, command: string): { match?: string } {
	const m = pattern instanceof RegExp ? pattern.exec(command)?.[0].trim().slice(0, 120) : undefined;
	return m ? { match: m } : {};
}

async function ask(ctx: ExtensionContext, label: string, detail: string, rule: string, match: { match?: string } = {}): Promise<boolean> {
	if (!ctx.hasUI) {
		appendLedger({ type: "gate", rule, decision: "blocked-no-ui", ...match, detail: detail.slice(0, 300) });
		return false;
	}
	const ok = await askPermission(ctx, `需要確認：${label}`, detail, rule);
	appendLedger({ type: "gate", rule, decision: ok ? "allowed" : "denied", ...match, detail: detail.slice(0, 300) });
	return ok;
}

const SHELL_ENV_FILE = realPath(fileURLToPath(new URL("./shell-env.ts", import.meta.url)));

/**
 * Whether this session's bash tool is the one shell-env.ts registered, next to this file: then a command
 * gets only the listed environment variables. Any doubt (another extension's bash, pi's own, no answer): false.
 */
function envWhitelisted(pi: ExtensionAPI): boolean {
	try {
		const bash = pi.getAllTools().filter((t) => t.name === "bash");
		return bash.length === 1 && realPath(bash[0]!.sourceInfo.path) === SHELL_ENV_FILE;
	} catch {
		return false;
	}
}

/**
 * Whether a bash command that hit these (asking) rules goes through without the dialog: each hit is routine
 * in the requirement's worktree (lib/routine.ts), or the rest are covered by the approved global allowCommands
 * (atrium.json) or the project's (lib/allowlist.ts). Recorded in the ledger whichever way it passes.
 */
async function passesWithoutAsking(pi: ExtensionAPI, ctx: ExtensionContext, hits: BashRule[], command: string): Promise<boolean> {
	const wt = worktreeContext(ctx.cwd);
	const reasons: string[] = [];
	const rest: BashRule[] = [];
	for (const h of hits) {
		const why = (wt && routineReason(h.id, command, wt)) || (h.id === "secrets" && envListing(command) && envWhitelisted(pi) ? ENV_LISTING_REASON : undefined);
		if (why) reasons.push(`${h.id}:${why}`);
		else rest.push(h);
	}
	if (!rest.length) {
		appendLedger({ type: "gate", rule: hits.map((h) => h.id).join(","), decision: "auto-allowed", by: "context", reason: reasons.join(","), detail: command.slice(0, 300) });
		return true;
	}
	if (rest.some((h) => NEVER_ALLOWED.has(h.id))) return false;
	if (await globalAllows(ctx, hits, rest, command, reasons)) return true;
	const project = await loadProject(pi.exec.bind(pi), ctx.cwd).catch(() => undefined);
	const list = project?.config.allowCommands;
	const file = project?.file;
	if (!list?.length || !file || project?.error) return false;
	const entry = list.find((p) => allowMatches(p, command));
	if (entry === undefined) return false;
	if (!allowApproved(file, list)) {
		if (!ctx.hasUI) return false;
		const ok = await askPermission(
			ctx,
			"要允許這個專案的免確認清單嗎？",
			`${file}\n\n符合這些的指令之後不再跳確認（git push、production、sudo、改安全機制等除外）。清單一改就會再問。\n\n${list.map((c) => `$ ${c}`).join("\n")}`,
			"project-allow",
		);
		appendLedger({ type: "allow-approval", file, decision: ok ? "approved" : "denied", commands: list });
		if (!ok) return false;
		recordAllowApproval(file, list);
	}
	appendLedger({
		type: "gate",
		rule: hits.map((h) => h.id).join(","),
		decision: "auto-allowed",
		by: "project-allow",
		file,
		entry,
		...(reasons.length ? { reason: reasons.join(",") } : {}),
		detail: command.slice(0, 300),
	});
	return true;
}

/**
 * The global list (atrium.json allowCommands): the command matches an entry, no remaining hit is one it never
 * covers, and the list is the approved one (install.sh approved what it wrote; any other list asks once).
 */
async function globalAllows(ctx: ExtensionContext, hits: BashRule[], rest: BashRule[], command: string, reasons: string[]): Promise<boolean> {
	if (rest.some((h) => GLOBAL_NEVER_ALLOWED.has(h.id))) return false;
	const { config: cfg, file: configFile } = loadConfig();
	const list = cfg.allowCommands;
	if (!list.length) return false;
	const entry = list.find((p) => allowMatches(p, command));
	if (entry === undefined) return false;
	const file = globalAllowKey(configFile);
	if (!allowApproved(file, list)) {
		if (!ctx.hasUI) return false;
		const ok = await askPermission(
			ctx,
			"全域免確認清單和上次核准的不同，要允許嗎？",
			`${file}\n\n這份清單適用所有專案：符合的指令之後不再跳確認（git push、production、sudo、讀寫機密檔、改安全機制等除外）。清單一改就會再問。\n\n${list.map((c) => `$ ${c}`).join("\n")}`,
			"global-allow",
		);
		appendLedger({ type: "allow-approval", file, scope: "global", decision: ok ? "approved" : "denied", commands: list });
		if (!ok) return false;
		recordAllowApproval(file, list);
	}
	appendLedger({
		type: "gate",
		rule: hits.map((h) => h.id).join(","),
		decision: "auto-allowed",
		by: "global-allow",
		file,
		entry,
		...(reasons.length ? { reason: reasons.join(",") } : {}),
		detail: command.slice(0, 300),
	});
	return true;
}

/**
 * atrium.json allowWrite: the target is really inside one of the folders (links followed on both sides), and the
 * list is the approved one (asked once, whole, for every new or changed list, like allowCommands).
 */
async function writeAllowed(ctx: ExtensionContext, target: string): Promise<boolean> {
	const { config: cfg, file: configFile } = loadConfig();
	const list = cfg.allowWrite;
	if (!list.length) return false;
	const real = realPath(target);
	const folder = list.find((d) => isWithin(real, realPath(d)));
	if (folder === undefined) return false;
	const key = `${globalAllowKey(configFile)}#allowWrite`;
	if (!allowApproved(key, list)) {
		if (!ctx.hasUI) return false;
		const ok = await askPermission(
			ctx,
			"免確認寫入的資料夾和上次核准的不同，要允許嗎？",
			`${configFile}（allowWrite）\n\n這些資料夾裡的檔案，write 和 edit 之後不再問「寫到目前專案以外的位置」（pi-atrium 本身、看板、記憶、機密檔、需求的主 checkout 照舊）。清單一改就會再問。\n\n${list.join("\n")}`,
			"allow-write",
		);
		appendLedger({ type: "allow-approval", file: key, scope: "allow-write", decision: ok ? "approved" : "denied", folders: list });
		if (!ok) return false;
		recordAllowApproval(key, list);
	}
	appendLedger({ type: "gate", rule: "outside-cwd", decision: "auto-allowed", by: "allow-write", folder, detail: target });
	return true;
}

export default function permissionGate(pi: ExtensionAPI) {
	// engine mode: every command the bash tool runs gets a git that cannot push
	blockAgentPush();

	pi.on("tool_call", async (event, ctx) => {
		// The admin has its own, stricter gate (admin.ts): every change waits for approval.
		if (getRole() === "admin") return undefined;

		// engine mode (or PI_ATRIUM_MANAGER=0): no manager; atrium's engine routes the requests instead
		if (getRole() === "dispatcher" && !managerEnabled()) {
			appendLedger({ type: "gate", rule: "manager-off", decision: "blocked", detail: event.toolName });
			return { block: true, reason: "這個 office 關閉了總管（引擎模式或 PI_ATRIUM_MANAGER=0），需求由引擎分派。" };
		}

		// bash
		if (event.toolName === "bash") {
			const command = String((event.input as { command?: unknown }).command ?? "");
			const denied = BASH_RULES.find((r) => r.severity === "deny" && r.pattern.test(command));
			if (denied) {
				appendLedger({ type: "gate", rule: denied.id, decision: "blocked", ...matched(denied.pattern, command), detail: command.slice(0, 300) });
				if (denied.id === "odd-blank") return { block: true, reason: `不允許：${denied.label}。把 \\r、NBSP、全形空白換成一般空白再試。` };
				return { block: true, reason: `不允許：${denied.label}。這類動作只能由使用者或引擎執行，不能由 agent 執行，也不能核准。` };
			}
			if (WORKTREE_ROLES.has(getRole())) {
				if (HOOK_BYPASS.test(command)) {
					appendLedger({ type: "gate", rule: "hook-bypass", decision: "blocked", ...matched(HOOK_BYPASS, command), detail: command.slice(0, 300) });
					return { block: true, reason: "不能繞過 pre-commit hook（--no-verify、-n、core.hooksPath、PI_ATRIUM_ALLOW_MAIN_COMMIT）。" };
				}
				const main = bashWritesMain(command, ctx.cwd, scopeFor(ctx.cwd));
				if (main) {
					appendLedger({ type: "gate", rule: "main-checkout", decision: "blocked", detail: command.slice(0, 300) });
					return { block: true, reason: MAIN_REASON(main) };
				}
			}
			const hits = BASH_RULES.filter((r) => r.pattern.test(command));
			if (!hits.length) return undefined;
			if (await passesWithoutAsking(pi, ctx, hits, command)) return undefined;
			const hit = hits[0]!;
			const ok = await ask(ctx, hit.label, command, hit.id, matched(hit.pattern, command));
			return ok ? undefined : { block: true, reason: `使用者未核准：${hit.label}。請換個做法，或請使用者自己執行。${awayHint()}` };
		}

		// read / grep / find / ls on secrets
		if (event.toolName === "read" || event.toolName === "grep" || event.toolName === "find" || event.toolName === "ls") {
			const raw = String((event.input as { path?: unknown }).path ?? "");
			if (!raw) return undefined;
			const target = absPath(ctx.cwd, raw);
			// through symlinks and in any letter case (isReallyWithin): ln -s <DATA> dd, then dd/engine-auth
			if (isReallyWithin(target, engineAuthDir())) {
				appendLedger({ type: "gate", rule: "engine-auth", decision: "blocked", detail: target });
				return { block: true, reason: "引擎的 token 雜湊檔（engine-auth）不能由 agent 讀取。" };
			}
			if (isSecretPath(target)) {
				const ok = await ask(ctx, "讀取機密檔", target, "secrets-read");
				return ok ? undefined : { block: true, reason: `使用者未核准讀取機密檔：${target}。需要的值請向使用者詢問，不要自己讀。${awayHint()}` };
			}
			return undefined;
		}

		// write / edit
		if (event.toolName === "write" || event.toolName === "edit") {
			const raw = String((event.input as { path?: unknown }).path ?? "");
			const target = absPath(ctx.cwd, raw);

			// the flow store too: an answer written there would read as the person's (lib/ask-bridge.ts).
			// The office's data through symlinks and in any letter case (isReallyWithin): another name is no way in.
			if (
				isReallyWithin(target, STATE_DIR) ||
				isWithin(target, ATRIUM_HOME) || // these two may be links to a checkout (a dev install): compared as given
				isWithin(target, PLUGINS_DIR) ||
				isReallyWithin(target, BOARD_DIR) ||
				isReallyWithin(target, flowStoreDir()) ||
				isReallyWithin(target, engineAuthDir()) ||
				isReallyWithin(target, IMPOSSIBLE_FILE)
			) {
				appendLedger({ type: "gate", rule: "self-protect", decision: "blocked", detail: target });
				return { block: true, reason: "pi-atrium 本身、外掛、核准紀錄、需求看板、確認紀錄（flow/）和引擎的 token（engine-auth）不能由 agent 直接修改（看板請用 req_update）。" };
			}
			if (WORKTREE_ROLES.has(getRole())) {
				const main = inMainCheckout(target, ctx.cwd, scopeFor(ctx.cwd));
				if (main && !(getRole() === "owner" && isReallyWithin(target, join(main, TASK_DIR)))) {
					appendLedger({ type: "gate", rule: "main-checkout", decision: "blocked", detail: target });
					return { block: true, reason: MAIN_REASON(main) };
				}
			}
			if (isReallyWithin(target, MEMORY_ROOT)) {
				appendLedger({ type: "gate", rule: "memory-direct", decision: "blocked", detail: target });
				return {
					block: true,
					reason:
						getRole() === "owner" || getRole() === "solo"
							? "專案記憶不能直接寫入，請改用 memory_propose，由使用者核准。"
							: "worker 和 reviewer 不能寫專案記憶。請把學到的東西寫進 .pi-task/SUMMARY.md。",
				};
			}
			if (isSecretPath(target)) {
				const ok = await ask(ctx, "修改機密檔", target, "secrets-file");
				return ok ? undefined : { block: true, reason: `使用者未核准修改機密檔：${target}${awayHint()}` };
			}
			const tmp = process.env.TMPDIR ?? "/tmp";
			if (!isWithin(target, ctx.cwd) && !isWithin(target, tmp) && !isWithin(target, "/tmp")) {
				if (await writeAllowed(ctx, target)) return undefined;
				const ok = await ask(ctx, "寫到目前專案以外的位置", target, "outside-cwd");
				return ok ? undefined : { block: true, reason: `使用者未核准寫到專案外：${target}${awayHint()}` };
			}
		}
		return undefined;
	});
}

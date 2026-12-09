/**
 * permission-gate: ask before dangerous actions.
 *
 * - Interactive: shows a confirm dialog with blockedKind "permission".
 *   pi then reports `blocked (permission)` to herdr on its own, so the lead
 *   is notified and the person can approve from the herdr pane or phone.
 * - No UI (print/json mode): the action is blocked.
 *
 * Every decision is written to the ledger.
 */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { absPath, appendLedger, ATRIUM_HOME, BOARD_DIR, getRole, IMPOSSIBLE_FILE, isWithin, MEMORY_ROOT, PLUGINS_DIR, STATE_DIR } from "./lib/common.ts";
import { BASH_RULES, flowStoreDir, isSecretPath } from "./lib/rules.ts";

export { BASH_RULES, isSecretPath } from "./lib/rules.ts";

async function ask(ctx: ExtensionContext, label: string, detail: string, rule: string): Promise<boolean> {
	if (!ctx.hasUI) {
		appendLedger({ type: "gate", rule, decision: "blocked-no-ui", detail: detail.slice(0, 300) });
		return false;
	}
	const ok = await ctx.ui.confirm(`需要確認：${label}`, detail, { blockedKind: "permission" });
	appendLedger({ type: "gate", rule, decision: ok ? "allowed" : "denied", detail: detail.slice(0, 300) });
	return ok;
}

export default function permissionGate(pi: ExtensionAPI) {
	pi.on("tool_call", async (event, ctx) => {
		// The admin has its own, stricter gate (admin.ts): every change waits for approval.
		if (getRole() === "admin") return undefined;

		// bash
		if (event.toolName === "bash") {
			const command = String((event.input as { command?: unknown }).command ?? "");
			const hit = BASH_RULES.find((r) => r.pattern.test(command));
			if (!hit) return undefined;
			const ok = await ask(ctx, hit.label, command, hit.id);
			return ok ? undefined : { block: true, reason: `使用者未核准：${hit.label}。請換個做法，或請使用者自己執行。` };
		}

		// read / grep / find / ls on secrets
		if (event.toolName === "read" || event.toolName === "grep" || event.toolName === "find" || event.toolName === "ls") {
			const raw = String((event.input as { path?: unknown }).path ?? "");
			if (!raw) return undefined;
			const target = absPath(ctx.cwd, raw);
			if (isSecretPath(target)) {
				const ok = await ask(ctx, "讀取機密檔", target, "secrets-read");
				return ok ? undefined : { block: true, reason: `使用者未核准讀取機密檔：${target}。需要的值請向使用者詢問，不要自己讀。` };
			}
			return undefined;
		}

		// write / edit
		if (event.toolName === "write" || event.toolName === "edit") {
			const raw = String((event.input as { path?: unknown }).path ?? "");
			const target = absPath(ctx.cwd, raw);

			// the flow store too: an answer written there would read as the person's (lib/ask-bridge.ts)
			if (
				isWithin(target, STATE_DIR) ||
				isWithin(target, ATRIUM_HOME) ||
				isWithin(target, PLUGINS_DIR) ||
				isWithin(target, BOARD_DIR) ||
				isWithin(target, flowStoreDir()) ||
				target === IMPOSSIBLE_FILE
			) {
				appendLedger({ type: "gate", rule: "self-protect", decision: "blocked", detail: target });
					return { block: true, reason: "pi-atrium 本身、外掛、核准紀錄、需求看板和確認紀錄（flow/）不能由 agent 直接修改（看板請用 req_update）。" };
			}
			if (isWithin(target, MEMORY_ROOT)) {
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
				return ok ? undefined : { block: true, reason: `使用者未核准修改機密檔：${target}` };
			}
			const tmp = process.env.TMPDIR ?? "/tmp";
			if (!isWithin(target, ctx.cwd) && !isWithin(target, tmp) && !isWithin(target, "/tmp")) {
				const ok = await ask(ctx, "寫到目前專案以外的位置", target, "outside-cwd");
				return ok ? undefined : { block: true, reason: `使用者未核准寫到專案外：${target}` };
			}
		}
		return undefined;
	});
}

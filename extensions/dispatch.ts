/**
 * dispatch: how the dispatcher hands work on, now that it has no bash (extensions/roles.ts).
 *
 *   owner_dispatch(project, request)  tell the project's owner (hc send), or start it in the project (hc run … pi-owner)
 *   agent_send(name, text)            a message to an owner, an assistant or the admin (hc send)
 *   terminals()                       the agents in herdr (hc ls)
 *
 * Every hc call is waited for, so a failure comes back as an error naming its cause (not in herdr / hc not
 * running, no such project, the name taken by something else, the start failed), never as a reason for the
 * dispatcher to do the work itself. Each dispatch is written to the ledger.
 * Requests that belong to no project go to an assistant with task_start (extensions/tasks.ts).
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { agentName, appendLedger, getRole, officePrefix, ownerOf, realPath, slug } from "./lib/common.ts";
import { projectPath } from "./lib/dispatch.ts";

/** Why a dispatch did not happen. */
export type DispatchFailure = "not_in_herdr" | "unknown_project" | "name_conflict" | "start_failed";

/** Who the dispatcher may message: owners, task assistants and the admin of this office. */
const SEND_TO = /^(owner|a|admin)-/;

class Failed extends Error {
	constructor(kind: DispatchFailure, message: string) {
		super(`${message}\n（${kind}：不要自己做，把原因告訴使用者。）`);
	}
}

const text = (t: string) => ({ content: [{ type: "text" as const, text: t }], details: {} });

/** hc's own error ({"error":{"kind","message"}} on stderr), or what it printed. */
function hcError(r: { stdout: string; stderr: string }): { kind?: string; message: string } {
	const out = r.stderr.trim() || r.stdout.trim();
	try {
		const e = (JSON.parse(out.split("\n").at(-1) ?? "") as { error?: { kind?: string; message?: string } }).error;
		if (e) return { kind: e.kind, message: e.message ?? out };
	} catch {}
	return { message: out };
}

export default function dispatchTools(pi: ExtensionAPI) {
	const hc = (args: string[], timeout = 60_000) => pi.exec("hc", args, { timeout });
	/** hc missing or its server not answering: herdr is not running here. */
	const unreachable = (r: { code: number; stderr: string; killed: boolean }) => r.killed || /ENOENT/.test(r.stderr) || r.code === 127;
	const notInHerdr = (detail: string) => new Failed("not_in_herdr", `herdr 沒有在跑，或總管不在 herdr 裡（${detail}）。請使用者在 Herdr App 開分頁執行 pi-dispatcher。`);

	pi.registerTool({
		name: "owner_dispatch",
		label: "Owner dispatch",
		description:
			"Hand a project's request to its owner (owner-<project>): sent to it when it runs, else it is started in the project's checkout. The only way to get project work done: you do not change files or run commands. request: the person's words in full, with the background and limits you know. Fails with the reason (not in herdr, no such project, the name taken, the start failed); then tell the person, do not do the work.",
		parameters: Type.Object({
			project: Type.String({ description: "The project key, as projects_list shows it" }),
			request: Type.String({ description: "The request, in full" }),
		}),
		async execute(_id, p) {
			const project = slug(p.project);
			const request = p.request.trim();
			const record = (ok: boolean, extra: Record<string, unknown>) => appendLedger({ type: "dispatch", by: getRole(), project, ok, ...extra });
			try {
				if (!request) throw new Failed("start_failed", "需求內容是空的。");
				const path = projectPath(project);
				if (!path) throw new Failed("unknown_project", `找不到專案 ${p.project}（專案根目錄底下的 git repo）。用 projects_list 看有哪些專案；不屬於任何專案的事用 task_start。`);
				if (!process.env.HC_TERMINAL_ID) throw notInHerdr("沒有 HC_TERMINAL_ID");
				const name = ownerOf(project);
				const got = await hc(["get", name], 30_000);
				if (got.code === 0) {
					let cwd: string | undefined;
					try {
						cwd = (JSON.parse(got.stdout) as { cwd?: string }).cwd;
					} catch {}
					if (!cwd || realPath(cwd) !== realPath(path)) {
						throw new Failed("name_conflict", `herdr 裡已經有 ${name}，但它在 ${cwd ?? "（不明）"}，不是 ${path}。請使用者確認那是什麼，再決定要不要關掉它。`);
					}
					const sent = await hc(["send", name, request]);
					if (sent.code !== 0) {
						if (unreachable(sent)) throw notInHerdr(hcError(sent).message);
						throw new Failed("start_failed", `送不到 ${name}：${hcError(sent).message}`);
					}
					record(true, { to: name, action: "sent" });
					return text(`已把需求送給 ${project} 的負責人 ${name}（它已經在跑）。`);
				}
				const err = hcError(got);
				if (unreachable(got) || err.kind !== "not_found") throw notInHerdr(err.message);
				const run = await hc(["run", "--bg", "--outlive-parent", "--name", name, "--cwd", path, "pi-owner", request]);
				if (run.code !== 0) {
					const e = hcError(run);
					if (unreachable(run)) throw notInHerdr(e.message);
					if (/conflict|exists|taken|duplicate/i.test(`${e.kind ?? ""} ${e.message}`)) throw new Failed("name_conflict", `${name} 這個名稱已經被用了：${e.message}`);
					throw new Failed("start_failed", `啟動 ${name} 失敗：${e.message}`);
				}
				record(true, { to: name, action: "started" });
				return text(`已在 ${path} 啟動 ${project} 的負責人 ${name}，需求已交給它。它會經由 <hc from="…"> 回報。`);
			} catch (e) {
				if (e instanceof Failed) record(false, { error: e.message.split("\n")[0] });
				throw e;
			}
		},
	});

	pi.registerTool({
		name: "agent_send",
		label: "Agent send",
		description:
			"Send a message to an agent of this office: a project owner (owner-<project>), a task's assistant (a-<id>) or the admin (admin-<id>). Use it to pass on what the person said (a change, an answer to a plan). Not for starting work: owner_dispatch and task_start do that.",
		parameters: Type.Object({
			name: Type.String({ description: "The agent's herdr name, e.g. owner-shop or a-20261207-nas-report" }),
			text: Type.String({ description: "The message" }),
		}),
		async execute(_id, p) {
			const name = p.name.trim();
			const bare = name.startsWith(officePrefix()) ? name.slice(officePrefix().length) : name;
			if (!SEND_TO.test(bare)) throw new Error(`總管只傳訊息給負責人（owner-*）、助理（a-*）和管理員（admin-*），不能傳給 ${name}。`);
			if (!p.text.trim()) throw new Error("訊息是空的。");
			const target = name === bare ? agentName(bare) : name;
			const r = await hc(["send", target, p.text]);
			appendLedger({ type: "report", to: target, ok: r.code === 0, text: p.text.slice(0, 200) });
			if (r.code !== 0) {
				const e = hcError(r);
				if (unreachable(r)) throw notInHerdr(e.message);
				if (e.kind === "not_found") throw new Error(`herdr 裡沒有 ${target}。負責人沒在跑時用 owner_dispatch 開它。`);
				throw new Error(`送不到 ${target}：${e.message}`);
			}
			return text(`已傳給 ${target}`);
		},
	});

	pi.registerTool({
		name: "terminals",
		label: "Terminals",
		description: "List the agents in herdr: name, address, status (working, blocked, done…) and folder. Use it to tell the person which pane waits for a permission.",
		parameters: Type.Object({}),
		async execute() {
			const r = await hc(["ls"], 30_000);
			if (r.code !== 0) throw unreachable(r) ? notInHerdr(hcError(r).message) : new Error(`hc ls 失敗：${hcError(r).message}`);
			let list: { name?: string; address?: string; status?: string; state?: string; cwd?: string }[] = [];
			try {
				list = (JSON.parse(r.stdout) as { terminals?: typeof list }).terminals ?? [];
			} catch {
				return text(r.stdout.trim() || "（hc ls 沒有輸出）");
			}
			if (!list.length) return text("herdr 裡沒有 agent。");
			return text(list.map((t) => `- ${t.name ?? "?"}（${t.address ?? "?"}）${t.status ?? t.state ?? ""}　${t.cwd ?? ""}`).join("\n"));
		},
	});
}

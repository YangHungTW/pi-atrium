/**
 * /asks (extensions/asks.ts): the person answers an agent's permission dialog from the dispatcher's pane. Nothing
 * is answered in the store (an agent could write that itself): this presses the keys in the asking pane with
 * `hc keys`, and that pane's own dialog (pi's ctx.ui.confirm) stays the only thing that decides.
 *
 * - Started only by the slash command and decided only in a pi dialog of the dispatcher's session: no tool, no
 *   tool parameter, no message. The dialog's first option is "skip", and an answer that comes sooner than a
 *   person can read it (dwellMs) presses nothing: keys typed ahead of the dialog decide nothing.
 * - pi's confirm is a list, "Yes" then "No", the arrow on "Yes" at first; `k` / `j` move the arrow (fixed in pi,
 *   whatever the key settings), `enter` takes the one it is on. So: move only when the arrow is not where the
 *   choice wants it, read the pane again, and press `enter` only once the arrow is seen there. A deny never
 *   presses `enter` on "Yes", nor an approve on "No".
 * - Before each key, every guard (guards): the ask still open, alone for its terminal, as askPermission wrote it,
 *   not the admin's, a local terminal other than this one, a live owner process, herdr says that terminal is
 *   live, blocked on a permission and runs that owner process, and the pane shows this dialog (paneSelection).
 *   One fails, or `hc` fails: no `enter`, and the person is told which.
 * - After `enter`: the store is read for a few seconds for the asker's own record of the answer. Not there, or
 *   not the person's choice: said loudly. Never pressed again.
 * - Each attempt is one ledger record (ASK_RELAY): askId, terminal, choice, then `stopped` (the guard) or `outcome`.
 */
import { existsSync, readdirSync } from "node:fs";
import type { ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import { APPROVE, DENY } from "./ask-bridge.ts";
import { alive, askOwnersDir, openAsks, PERMISSION, placeOf, PROJECT_ONLY } from "./ask-view.ts";
import { appendLedger } from "./common.ts";
import { FileStore } from "./flow-store.ts";
import { parsePermissionAsk } from "./permission-ask.ts";

export const ASK_RELAY = "ask-relay";
/** `hc` with these arguments, as the extensions run it (pi.exec): never the bash tool. */
export type Hc = (args: string[]) => Promise<{ code: number; stdout: string }>;
/** waitMs: how long the answer is looked for after `enter`; settleMs: after moving the arrow; dwellMs: see the top. */
export interface RelayOptions {
	waitMs?: number;
	pollMs?: number;
	settleMs?: number;
	dwellMs?: number;
}
type Choice = typeof APPROVE | typeof DENY;
type Stop = { stop: string; why: string; terminal?: string };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
// colours and all white space out: the pane wraps the text at its own width and pads each line
const squeeze = (s: string) => s.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "").replace(/\s+/g, "");

/**
 * Where the arrow is in the confirm dialog the pane shows last, when that dialog is this one: after a border,
 * exactly the title and the whole detail, then the two options and pi's hint, then one border and no other
 * (nothing drawn under it but the footer). undefined otherwise, also when the dialog's top is not in the text.
 */
export function paneSelection(pane: string, title: string, detail: string): "yes" | "no" | undefined {
	const p = squeeze(pane);
	const yes = p.lastIndexOf("→YesNo↑↓navigate");
	const no = p.lastIndexOf("Yes→No↑↓navigate");
	const at = Math.max(yes, no);
	if (at < 0 || !p.slice(0, at).endsWith(`─${squeeze(`${title}\n${detail}`)}`)) return undefined;
	if (!/^[^─]*─+[^─]*$/.test(p.slice(at))) return undefined;
	return yes > no ? "yes" : "no";
}

const ownerPids = (askId: string) =>
	(existsSync(askOwnersDir()) ? readdirSync(askOwnersDir()) : [])
		.filter((f) => f.startsWith(`${askId}.`) && /^\d+$/.test(f.slice(askId.length + 1)))
		.map((f) => Number(f.slice(askId.length + 1)))
		.filter(alive);

/** Every guard, in order: the first that fails (its name, what to tell), or where the asking dialog's arrow is. */
async function guards(askId: string, hc: Hc): Promise<Stop | { at: "yes" | "no"; terminal: string }> {
	let terminal: string | undefined;
	const stop = (name: string, why: string): Stop => ({ stop: name, why, ...(terminal ? { terminal } : {}) });
	const open = openAsks().filter((a) => a.kind === PERMISSION);
	const ask = open.find((a) => a.id === askId);
	if (!ask) return stop("ask-open", "這筆確認已經不在等了（回答過或撤回了）");
	const p = parsePermissionAsk(ask);
	terminal = p?.terminal;
	if (!p || !terminal) return stop("ask-format", "讀不出這筆確認是哪個終端的視窗");
	if (p.role === "admin") return stop("admin", "管理員的核准不轉送");
	if (terminal.includes("/")) return stop("remote", `${terminal} 在另一台機器上，只轉送本機的終端`);
	if (!/^[A-Za-z0-9][\w:.-]*$/.test(terminal) || terminal === process.env.HC_TERMINAL_ID) return stop("terminal", `${terminal} 不是可以轉送的終端`);
	if (open.filter((a) => parsePermissionAsk(a)?.terminal === terminal).length !== 1) return stop("ambiguous", `${terminal} 同時有不只一筆確認在等`);
	const pids = ownerPids(askId);
	if (!pids.length) return stop("owner-alive", "發問的 agent 已經不在了");
	const got = await hc(["get", terminal, "--json"]);
	if (got.code !== 0) return stop("terminal", `herdr 裡沒有終端 ${terminal}`);
	const t = JSON.parse(got.stdout) as { address?: string; state?: string; pid?: number; foreground?: { pid?: number } | null; status?: { state?: string; kind?: string | null } | null };
	if (t.address !== terminal || t.state !== "live") return stop("terminal", `herdr 裡沒有執行中的本機終端 ${terminal}`);
	if (t.status?.state !== "blocked" || t.status.kind !== "permission") return stop("blocked-permission", `herdr 說 ${terminal} 現在沒有停在權限確認`);
	if (![t.pid, t.foreground?.pid].some((pid) => pid !== undefined && pids.includes(pid))) return stop("owner-pid", `${terminal} 裡跑的不是發問的那個 pi`);
	const read = await hc(["read", terminal, "--json", "--lines", "200"]);
	const at = read.code === 0 ? paneSelection(String((JSON.parse(read.stdout) as { text?: unknown }).text ?? ""), p.title, p.detail) : undefined;
	if (!at) return stop("pane", `${terminal} 畫面上現在不是這筆確認，或顯示不完整`);
	return { at, terminal };
}

/** One attempt: the guards, the keys, then the asker's own record of the answer. Always one ledger record. */
export async function relayAnswer(askId: string, choice: Choice, hc: Hc, o: RelayOptions = {}): Promise<{ ok: boolean; text: string }> {
	const want = choice === APPROVE ? "yes" : "no";
	const said = choice === APPROVE ? "同意" : "拒絕";
	const press = async (terminal: string, key: string) => {
		if ((await hc(["keys", terminal, key])).code !== 0) throw new Error(`hc keys ${key} 失敗`);
	};
	let moved = false;
	let g: Awaited<ReturnType<typeof guards>>;
	try {
		g = await guards(askId, hc);
		if ("at" in g && g.at !== want) {
			moved = true;
			await press(g.terminal, want === "yes" ? "k" : "j");
			await sleep(o.settleMs ?? 300);
			g = await guards(askId, hc);
			if ("at" in g && g.at !== want) g = { stop: "selection", why: "選項沒有移到要選的那一個", terminal: g.terminal };
		}
	} catch (e) {
		g = { stop: "hc", why: `hc 沒有成功（${(e as Error).message}）` };
	}
	if ("stop" in g) {
		appendLedger({ type: ASK_RELAY, askId, terminal: g.terminal ?? null, choice, stopped: g.stop, ...(moved ? { moved } : {}) });
		return { ok: false, text: `沒有替你回答（檢查 ${g.stop}）：${g.why}。${moved ? "只移動過選項，沒有按確定。" : "沒有按任何鍵。"}請到該終端處理。` };
	}
	const { terminal } = g;
	let outcome = "press-failed";
	let recorded: string | null | undefined;
	try {
		const store = new FileStore();
		const since = await store.lastSeq();
		await press(terminal, "enter");
		outcome = "timeout";
		for (const end = Date.now() + (o.waitMs ?? 5000); outcome === "timeout"; await sleep(o.pollMs ?? 200)) {
			const e = (await store.readEvents(since)).find((x) => (x.type === "confirm.answered" || x.type === "confirm.withdrawn") && x.id === askId);
			if (e) recorded = e.type === "confirm.answered" ? e.choice : "withdrawn";
			if (e) outcome = recorded === choice ? "answered" : "mismatch";
			else if (Date.now() >= end) break;
		}
	} catch {
		// outcome says how far it got: the key not pressed for sure, or the answer not seen
	}
	appendLedger({ type: ASK_RELAY, askId, terminal, choice, outcome, ...(recorded !== undefined ? { recorded } : {}) });
	if (outcome === "answered") return { ok: true, text: `已在 ${terminal} 按下${said}，那邊記錄的回答相符。` };
	const what =
		outcome === "mismatch" ? `但那邊記錄的回答是「${recorded}」，和你選的不同` : outcome === "timeout" ? "但沒有看到那邊記錄回答" : "但 hc keys enter 沒有成功，不確定有沒有按下";
	return { ok: false, text: `【注意】替你在 ${terminal} 按${said}，${what}。請馬上到該終端確認；不會自動再按。` };
}

/** /asks: the open permission asks, oldest first, each in a dialog: skip (the first option), approve or deny. */
export async function answerAsks(ui: Pick<ExtensionUIContext, "select" | "notify">, hc: Hc, o: RelayOptions = {}): Promise<void> {
	const mine = process.env.HC_TERMINAL_ID;
	let asks: ReturnType<typeof openAsks> = [];
	try {
		asks = openAsks().filter((a) => a.kind === PERMISSION && !(mine && parsePermissionAsk(a)?.terminal === mine));
	} catch (e) {
		return ui.notify(`讀不到確認紀錄（${(e as Error).message}）。請到各終端回答。`, "error");
	}
	if (!asks.length) return ui.notify("目前沒有 agent 在等權限確認。", "info");
	// more than one: all of them at once first, to take them in order or go straight to one (its own dialog follows,
	// with every check as below)
	if (asks.length > 1) {
		const label = (a: (typeof asks)[number]) => {
			const { project, id } = placeOf(a.subject);
			const where = a.subject?.project ? `[${project}]${id === PROJECT_ONLY ? "" : ` ${id}`}　` : "";
			// the detail is "who　rule　folder" then the command: the command says what is asked
			const lines = (a.detail ?? "").split("\n").filter((l) => l.trim());
			const first = (lines.length > 1 ? lines[1] : lines[0]) ?? "";
			return `${where}${a.title}${first ? `：${first.length > 80 ? `${first.slice(0, 79)}…` : first}` : ""}`;
		};
		const all = `依序處理全部（${asks.length} 筆）`;
		const options = [all, ...asks.map((a, i) => `${i + 1}. ${label(a)}`)];
		const picked = options.indexOf((await ui.select(`等你核准的權限（${asks.length} 筆）：依序處理，或選一筆`, options)) ?? "");
		if (picked < 0) return ui.notify("已停止，沒有處理任何一筆。", "info");
		if (picked > 0) asks = [asks[picked - 1]!];
	}
	for (const [i, a] of asks.entries()) {
		const t = parsePermissionAsk(a)?.terminal ?? "該終端";
		const { project, id } = placeOf(a.subject);
		const where = a.subject?.project ? `[${project}]${id === PROJECT_ONLY ? "" : ` ${id}`}　` : "";
		const options = ["略過（不按任何鍵）", `同意：替我在 ${t} 的視窗按 Yes`, `拒絕：替我在 ${t} 的視窗按 No`];
		const shown = Date.now();
		const picked = options.indexOf((await ui.select(`權限確認 ${i + 1}/${asks.length}　${where}${a.title}\n${a.detail ?? ""}`, options)) ?? "");
		if (picked < 0) return ui.notify("已停止，其餘的沒有處理。", "info");
		if (picked !== 1 && picked !== 2) continue;
		const choice = picked === 1 ? APPROVE : DENY;
		if (Date.now() - shown < (o.dwellMs ?? 500)) {
			appendLedger({ type: ASK_RELAY, askId: a.id, terminal: parsePermissionAsk(a)?.terminal ?? null, choice, stopped: "too-fast" });
			ui.notify("沒有替你回答（檢查 too-fast）：視窗一出現就被回答，不像是你看過才按的。沒有按任何鍵。請再輸入 /asks。", "error");
			continue;
		}
		const r = await relayAnswer(a.id, choice, hc, o);
		ui.notify(r.text, r.ok ? "info" : "error");
	}
}

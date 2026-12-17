/**
 * Bringing running agents up to date: what install.sh changed, and a new session in an agent's place.
 *
 * - The stamp: install.sh writes <the installed copy>/.installed each time it runs. An agent remembers the one it
 *   loaded with; once the file differs and the agent is idle, it reloads (pi's /reload: extensions, role text and
 *   skills again, the conversation kept). A checkout without the file (development) never reloads on its own.
 *   The model and atrium.env are read by the launcher, so a reload does not change them: that takes a hand-over.
 * - A hand-over: the agent writes what its successor needs (a summary made with the role's instructions) to
 *   <state>/handover/<key>.md, tells its launcher (bin/pi-atrium-env.sh run_pi: the file named by
 *   PI_ATRIUM_HANDOVER_GO) and ends pi. The launcher, still the terminal's program, reads atrium.env again and
 *   starts pi anew with the hand-over as its first message: the same terminal and herdr name, the agents it
 *   started untouched (herdr ends those only when the terminal's program ends), a new model if that changed and
 *   an empty context.
 * - Asking for one: /handover in the agent itself, or a request file another agent's /handover wrote
 *   (<state>/handover/request-<terminal>, or request-all, which every agent started before it takes). An agent
 *   acts on a request only when idle with nothing queued, so nothing is cut off mid-turn.
 * No pi imports: plain node.
 */
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type Role, STATE_DIR } from "./common.ts";

/** install.sh's stamp, beside the code this process loaded (PI_ATRIUM_INSTALL_STAMP: a test's). */
export const STAMP_FILE = process.env.PI_ATRIUM_INSTALL_STAMP || fileURLToPath(new URL("../../.installed", import.meta.url));
export const HANDOVER_DIR = process.env.PI_ATRIUM_HANDOVER_DIR || join(STATE_DIR, "handover");

/** The stamp's text; "" when there is none. */
export function readStamp(file = STAMP_FILE): string {
	try {
		return readFileSync(file, "utf8").trim();
	} catch {
		return "";
	}
}

/** Whether install.sh ran since `loaded` was read. No stamp now (a checkout, an install being copied): not yet. */
export function installChanged(loaded: string, now = readStamp()): boolean {
	return now !== "" && now !== loaded;
}

/** A terminal's name in a file name: herdr's ids and names are a-z 0-9 - _ already; anything else is refused. */
const safe = (key: string) => (/^[A-Za-z0-9_-]{1,64}$/.test(key) ? key : undefined);
const requestFile = (key: string) => join(HANDOVER_DIR, `request-${key}`);

/** Ask the agent in terminal `target`, or every running agent ("all"), to hand over. False: not a terminal's name. */
export function requestHandover(target: string, now = new Date()): boolean {
	const key = safe(target);
	if (!key) return false;
	mkdirSync(HANDOVER_DIR, { recursive: true });
	writeFileSync(requestFile(key), `${now.toISOString()}\n`);
	return true;
}

const writtenAt = (file: string): number | undefined => {
	try {
		return Date.parse(readFileSync(file, "utf8").trim()) || statSync(file).mtimeMs;
	} catch {
		return undefined;
	}
};

/**
 * Whether a hand-over is asked of this agent: a request for its terminal, or one for all made after it started
 * (an agent that started later is new already).
 */
export function handoverRequested(key: string | undefined, startedMs: number): boolean {
	const mine = key && safe(key) ? writtenAt(requestFile(key)) : undefined;
	if (mine !== undefined) return true;
	const all = writtenAt(requestFile("all"));
	return all !== undefined && all > startedMs;
}

/** The request for this terminal is taken (request-all stays: it is compared with each agent's start). */
export function clearRequest(key: string | undefined): void {
	if (key && safe(key)) rmSync(requestFile(key), { force: true });
}

const COMMON = [
	"這個 session 要換人：接手的是同一個角色的新 session，看不到這段對話，只會讀你現在寫的這份摘要。",
	"開頭先寫：你是誰（角色、負責的專案或需求或任務）、你的任務是什麼、合約或任務檔的絕對路徑。",
];

/** What each role's successor needs beyond what the board and the files hold. */
export function handoffInstructions(role: Role): string {
	const own: Record<string, string[]> = {
		dispatcher: [
			"需求和任務的狀態都在看板（board 工具），不用重複。只寫看板上沒有的事：",
			"- 使用者交代過、還沒交出去或還沒完成的事（原話）",
			"- 你問了使用者、他還沒回答的問題；他問了你、你還沒回答的問題",
			"- 你已經告訴使用者、正在等他處理的事（一行一件）",
			"- 使用者說過的偏好和決定",
		],
		owner: [
			"需求的狀態在看板，合約在 REQ.md，不用重複。只寫那裡沒有的事：",
			"- 每個未完成的需求：你下一步打算做什麼、在等誰（worker、reviewer、驗收員、使用者）",
			"- 你已經做了、但還沒記到看板的判斷和決定，以及理由",
			"- 使用者或總管交代過、還沒處理的事",
		],
	};
	const rest = [
		"接著寫：",
		"- 做到哪裡：已經完成並 commit 的、做到一半還沒 commit 的（哪些檔案）",
		"- 下一步要做什麼",
		"- 試過但行不通的做法和原因",
		"- 在等誰回覆、等什麼",
	];
	return [...COMMON, ...(own[role] ?? rest), "不要貼指令輸出、diff 或檔案全文；用路徑指出位置。"].join("\n");
}

/** What the successor does first, by role: the hand-over's last lines. */
function afterwards(role: Role): string {
	if (role === "dispatcher") return "接手後：用 board 看現在的狀態，然後用一兩句話告訴使用者你接手了、有哪些事在等他。不要重問他已經回答過的事。";
	if (role === "owner") return "接手後：用 board 看這個專案未完成的需求，讀它們的 REQ.md 和最新的 SUMMARY.md、VERIFY.md、REVIEW.md，再接著做。不用為了接手另外回報。";
	return "接手後：先讀上面寫的合約或任務檔，以及工作資料夾裡已有的 SUMMARY.md、REVIEW.md、VERIFY.md 或成果，再接著做。不用為了接手另外回報。";
}

/** The hand-over file's text. */
export function handoffText(role: Role, summary: string, at = new Date()): string {
	return [`# 交接（${role}，${at.toISOString()}）`, "", "前一個 session 被換下來（更新設定、換模型或清空 context），這是它留給你的摘要。狀態以看板和檔案為準，這裡只補上那裡沒有的事。", "", summary.trim() || "（前一個 session 沒有留下摘要：對話太短，沒有可以摘要的內容。）", "", afterwards(role), ""].join("\n");
}

/**
 * Write the hand-over and tell the launcher where it is. `go`: the file the launcher looks at when pi ends
 * (PI_ATRIUM_HANDOVER_GO). Returns the hand-over's path.
 */
export function writeHandoff(key: string, role: Role, summary: string, go: string, at = new Date()): string {
	const file = join(HANDOVER_DIR, `${safe(key) ?? "agent"}.md`);
	mkdirSync(HANDOVER_DIR, { recursive: true });
	writeFileSync(file, handoffText(role, summary, at));
	mkdirSync(dirname(go), { recursive: true });
	writeFileSync(go, `${file}\n`);
	return file;
}

/**
 * Acceptance (驗收): before a requirement is reported done, a verifier that did not write the code exercises
 * every item of its definition of done and records what it saw. The gate (run_gate) proves the commands pass
 * and the reviewer reads the diff; acceptance checks the behaviour itself, item by item, with evidence.
 *
 * - who: the verifier (pi-verifier, v-<id>), started by the owner with verifier_start in the requirement's
 *   worktree. It cannot edit code. It runs the tests, starts the app when the project says how (project.json
 *   verify.app), drives the UI with the webwright skill where an item is about a page, and calls verify_report.
 * - what is recorded: r.acceptance = { at, commit, verdict, items[one per done item], by, round }, and
 *   .pi-task/VERIFY.md in the worktree for the worker and the reviewer.
 * - what it unlocks: open_pr needs a pass at the commit it opens (and req_update done, in a flow with no PR).
 *   A new commit after the pass means verifying again: the pass is for the code it saw.
 * - failure: the owner is told which items failed; it sends the worker back with VERIFY.md, then verifies
 *   again. After MAX_FAILS failed rounds in a row the owner asks the person (req_update blocked).
 * - off: project.json { "verify": { "required": false } } (the PR footer then says acceptance was off).
 *
 * Pure functions only (no pi), so test/acceptance.test.mjs runs them without a session.
 */

export const MAX_FAILS = 3;

export type Verdict = "pass" | "fail";

export interface AcceptanceItem {
	/** 1-based index into spec.done */
	done: number;
	pass: boolean;
	/** what was done to check it: the command run, the page opened and what was clicked */
	how: string;
	/** what was seen: command and exit code with the decisive output lines, screenshot paths, quoted text */
	evidence: string[];
}

export interface Acceptance {
	at: string;
	commit: string;
	verdict: Verdict;
	items: AcceptanceItem[];
	by: string;
	round: number;
	notes?: string;
}

/** The parts of a requirement acceptance reads and writes (structural, so board-store's type fits). */
export interface AcceptanceReq {
	project: string;
	id: string;
	title: string;
	branch: string;
	spec?: { done: string[] };
	acceptance?: Acceptance;
	acceptanceFails?: number;
	verifyStarted?: string;
}

/** project.json "verify" */
export interface VerifySetting {
	required: boolean;
	app?: { start: string; url: string };
}

export const DEFAULT_VERIFY: VerifySetting = { required: true };

/**
 * Whether acceptance is needed. PIKIT_TEST_SKIP_VERIFY=1 is for pi-atrium's own scripted tests (test/run.sh),
 * whose recorded flows predate acceptance; it is never set by install.sh or the launchers.
 */
export function acceptanceRequired(setting: VerifySetting | undefined, env: Record<string, string | undefined> = process.env): boolean {
	if (env.PIKIT_TEST_SKIP_VERIFY === "1") return false;
	return (setting ?? DEFAULT_VERIFY).required;
}

/** Parse project.json's "verify" value: the setting, or an error naming what is wrong. */
export function parseVerifySetting(raw: unknown): { setting: VerifySetting } | { error: string } {
	if (raw === undefined) return { setting: { ...DEFAULT_VERIFY } };
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { error: "verify 要是物件，例如 { \"required\": true }" };
	const o = raw as Record<string, unknown>;
	for (const k of Object.keys(o)) if (k !== "required" && k !== "app") return { error: `verify 不認得 ${k}（可用：required、app）` };
	if (o.required !== undefined && typeof o.required !== "boolean") return { error: "verify.required 要是 true 或 false" };
	const setting: VerifySetting = { required: o.required === undefined ? true : o.required };
	if (o.app !== undefined) {
		const a = o.app as Record<string, unknown>;
		if (!a || typeof a !== "object" || Array.isArray(a)) return { error: "verify.app 要是 { \"start\": \"…\", \"url\": \"…\" }" };
		for (const k of Object.keys(a)) if (k !== "start" && k !== "url") return { error: `verify.app 不認得 ${k}（可用：start、url）` };
		if (typeof a.start !== "string" || !a.start.trim()) return { error: "verify.app.start 要是啟動服務的指令" };
		if (typeof a.url !== "string" || !/^https?:\/\/\S+$/.test(a.url)) return { error: "verify.app.url 要是 http(s) 網址" };
		setting.app = { start: a.start.trim(), url: a.url };
	}
	return { setting };
}

/** Why a report cannot be recorded, or undefined. done = spec.done. */
export function reportError(done: string[], verdict: string, items: AcceptanceItem[]): string | undefined {
	if (verdict !== "pass" && verdict !== "fail") return `verdict 要是 pass 或 fail，不是 ${verdict}。`;
	if (!done.length) return "這個需求的完成定義是空的，沒有東西可以驗收。請負責人用 req_define 補上。";
	const seen = new Set<number>();
	for (const it of items) {
		if (!Number.isInteger(it.done) || it.done < 1 || it.done > done.length) return `done=${it.done} 不對：完成定義有 ${done.length} 條，編號 1 到 ${done.length}。`;
		if (seen.has(it.done)) return `完成定義第 ${it.done} 條報了兩次。`;
		seen.add(it.done);
		if (!it.how?.trim()) return `第 ${it.done} 條沒有寫怎麼驗（how）。`;
		if (it.pass && !(it.evidence ?? []).some((e) => e.trim())) return `第 ${it.done} 條標 pass，但沒有證據（evidence）。沒有證據就是 fail。`;
	}
	const missing = done.map((_, i) => i + 1).filter((n) => !seen.has(n));
	if (missing.length) return `完成定義第 ${missing.join("、")} 條沒有驗收結果。每一條都要驗，驗不了就標 fail 並說明。`;
	const failed = items.filter((it) => !it.pass).length;
	if (verdict === "pass" && failed) return `verdict 是 pass，但有 ${failed} 條沒過。有任何一條沒過就是 fail。`;
	if (verdict === "fail" && !failed) return "verdict 是 fail，但每一條都過了。請寫出沒過的那一條。";
	return undefined;
}

/** Why the requirement is not accepted at `head`, or undefined when it is (or acceptance is off). */
export function notAccepted(r: AcceptanceReq, head: string | undefined, required: boolean): string | undefined {
	if (!required) return undefined;
	const a = r.acceptance;
	if (!a) return "還沒有驗收。請用 verifier_start 派驗收員，逐條驗完成定義。";
	if (a.verdict !== "pass") return `上一次驗收沒過（第 ${a.round} 輪，${a.items.filter((i) => !i.pass).map((i) => `第 ${i.done} 條`).join("、")}）。派 worker 修好後，再用 verifier_start 重新驗收。`;
	if (head && a.commit !== head) return `驗收通過的是 ${a.commit.slice(0, 12)}，現在的 HEAD 是 ${head.slice(0, 12)}：程式改過了，請用 verifier_start 重新驗收。`;
	return undefined;
}

/** Record a report on the requirement (mutates r). Returns the stored acceptance. */
export function recordAcceptance(r: AcceptanceReq, report: { verdict: Verdict; items: AcceptanceItem[]; notes?: string }, at: string, commit: string, by: string): Acceptance {
	const round = (r.acceptance?.round ?? 0) + 1;
	const items = [...report.items].sort((a, b) => a.done - b.done).map((i) => ({ done: i.done, pass: i.pass, how: i.how.trim(), evidence: (i.evidence ?? []).map((e) => e.trim()).filter(Boolean) }));
	const a: Acceptance = { at, commit, verdict: report.verdict, items, by, round, ...(report.notes?.trim() ? { notes: report.notes.trim() } : {}) };
	r.acceptance = a;
	r.acceptanceFails = report.verdict === "pass" ? 0 : (r.acceptanceFails ?? 0) + 1;
	return a;
}

/** .pi-task/VERIFY.md */
export function renderVerifyMd(r: AcceptanceReq, a: Acceptance): string {
	const done = r.spec?.done ?? [];
	const lines = [
		`# 驗收：${r.project}/${r.id}「${r.title}」`,
		"",
		`結論：${a.verdict === "pass" ? "通過" : "沒過"}　第 ${a.round} 輪　commit ${a.commit.slice(0, 12)}　${a.at}`,
		"",
		"## 完成定義逐條",
	];
	for (const it of a.items) {
		lines.push("", `### ${it.pass ? "PASS" : "FAIL"} ${it.done}. ${done[it.done - 1] ?? ""}`, `- 怎麼驗：${it.how}`);
		if (it.evidence.length) lines.push("- 證據：", ...it.evidence.map((e) => `  - ${e.replace(/\n/g, "\n    ")}`));
	}
	if (a.notes) lines.push("", "## 備註", a.notes);
	if (a.verdict === "fail") lines.push("", "## 給 worker", "修好上面標 FAIL 的每一條，commit 之後回報負責人；負責人會重新驗收。");
	return `${lines.join("\n")}\n`;
}

/** The PR footer's acceptance section ("" when there is nothing to say). */
export function footerSection(r: AcceptanceReq, required: boolean): string {
	const a = r.acceptance;
	if (!required) return "\n### 驗收\n- 這個專案關閉了驗收（project.json verify.required=false）\n";
	if (!a) return "";
	return `\n### 驗收\n- 結論：${a.verdict === "pass" ? "通過" : "沒過"}（第 ${a.round} 輪，commit ${a.commit.slice(0, 12)}）\n${a.items.map((i) => `- ${i.pass ? "✅" : "❌"} 第 ${i.done} 條：${i.how}`).join("\n")}\n`;
}

/** What the owner is told after a report; `by`: the verifier ("verifier - Mina · add-cart (t3p)"). */
export function ownerMessage(r: AcceptanceReq, a: Acceptance, verifyMd: string, by?: string): string {
	const head = `[驗收${by ? ` · ${by}` : ""}]`;
	if (a.verdict === "pass") return `${head} ${r.project}/${r.id}：通過（${a.items.length} 條，第 ${a.round} 輪，commit ${a.commit.slice(0, 12)}）。紀錄：${verifyMd}`;
	const failed = a.items.filter((i) => !i.pass).map((i) => i.done);
	const fails = r.acceptanceFails ?? 1;
	const next =
		fails >= MAX_FAILS
			? `已經連續 ${fails} 輪沒過：請用 req_update（status=blocked）把沒過的項目和你的判斷告訴使用者，由使用者決定。`
			: "請用 worker_start 派回 worker（brief 附上 VERIFY.md 的路徑），修好後再用 verifier_start 重新驗收。";
	return `${head} ${r.project}/${r.id}：沒過，第 ${failed.join("、")} 條（第 ${a.round} 輪）。紀錄：${verifyMd}。${next}`;
}

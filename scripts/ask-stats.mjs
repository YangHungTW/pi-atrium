#!/usr/bin/env node
// How many permission asks a ledger holds, and which of them the current rules would still ask.
//
//   node scripts/ask-stats.mjs <ledger.jsonl> [--json] [--details <file>]
//
// Reads the ledger only. Every asked bash command is read again as a string by the current rules
// (extensions/lib/rules.ts, routine.ts, and relax.ts when it is there): nothing in the ledger is run. The summary
// shows rules, roles, requirements and de-identified command shapes (program names only), never a command;
// --details writes the commands themselves to a file of your choosing (keep it out of the repo: .pi-task/).
import { readFileSync, writeFileSync } from "node:fs";

/** Decisions of an ask the person saw (or would have: no UI). */
export const ASKED = new Set(["allowed", "denied", "blocked-no-ui"]);
/** Roles that run in a requirement's worktree: their commands are read again as if there. */
const IN_WORKTREE = new Set(["worker", "reviewer", "verifier"]);
/** The relaxations the person approved, by the reason the gate records. */
export const APPROVED = { "fake-home": "B1", "read-config": "B2", "exists-only": "B5" };
/** hc-remote's ssh before B4: an ask under it that the rule no longer hits is B4's. */
const OLD_SSH = /\bssh\s+(?!-V\b)\S/;
const WAIT_NOTE =
	"估計值：gate 紀錄只在決定之後寫（ts 是決定的時間），視窗出現的時間沒有記，ask-dialog、ask-relay 只有 askId 對不到 gate。這裡用同一個終端上一筆紀錄（多半是發出這個指令的那一輪 usage）到決定的時間，是上限";
const minutes = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 6000) / 10;

const inc = (o, k, n = 1) => ((o[k] = (o[k] ?? 0) + n), o);

/** Requirement of each terminal (hc), where the ledger shows one: req, a worker's id, or a req-<id> folder. */
export function requirementsByTerminal(records) {
	const out = {};
	for (const r of records) {
		if (!r.hc || out[r.hc]) continue;
		const fromDir = typeof r.dir === "string" ? /req-(\d{8}-[\w.-]+)/.exec(r.dir)?.[1] : undefined;
		const id = r.req ?? (IN_WORKTREE.has(r.role) ? r.id : undefined) ?? fromDir;
		if (typeof id === "string") out[r.hc] = id.replace(/^req:[^/]*\//, "");
	}
	return out;
}

/** A command's shape with nothing of its own: the programs of its first line, and what makes it hard to read. */
export function shapeOf(command, simpleCommands) {
	const first = command.split("\n")[0];
	const programs = simpleCommands(first)
		.map((w) => w.find((x) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(x)) ?? "")
		.map((p) => p.split("/").at(-1))
		.filter((p) => p && !/^\d+$/.test(p))
		.map((p) => (/^[\w.[-]{1,24}$/.test(p) ? p : "?"));
	const marks = [/<</.test(command) && "heredoc", /\$\(|`/.test(command) && "$()", /\$[A-Za-z_{]/.test(command) && "$var"].filter(Boolean);
	return [...new Set(programs)].slice(0, 6).join(" ; ") + (marks.length ? ` [${marks.join(",")}]` : "");
}

/**
 * The current rules as a judge: (command, role, askedRule) → { asks: rules still asked, passes: rule:reason that
 * pass without asking }. Loaded on call, so a test can point HOME elsewhere first.
 */
export async function defaultJudge() {
	const { BASH_RULES } = await import("../extensions/lib/rules.ts");
	const { routineReason, envListing } = await import("../extensions/lib/routine.ts");
	const relax = await import("../extensions/lib/relax.ts").catch(() => undefined);
	const ctx = { cwd: "/worktree", top: "/worktree", services: new Set() };
	return (command, role) => {
		const wt = IN_WORKTREE.has(role) ? ctx : undefined;
		const asks = [];
		const passes = [];
		for (const r of BASH_RULES.filter((x) => x.pattern.test(command))) {
			const why =
				(wt && routineReason(r.id, command, wt)) ||
				relax?.relaxReason(r.id, command, wt) ||
				(r.id === "secrets" && envListing(command) ? "env-listing" : undefined);
			if (why) passes.push(`${r.id}:${why}`);
			else asks.push(r.id);
		}
		return { asks, passes };
	};
}

/** Programs that make a line unreadable to the relaxations: the ask stays. */
const OPAQUE = new Set(["cd", "pushd", ".", "source", "eval", "sh", "bash", "zsh", "xargs", "find", "python", "python3", "node", "perl", "env"]);

/**
 * Where an ask goes (the report's classes): "b B1…" an approved relaxation takes it; "a …" a requirement in progress
 * (rm-real-only reads rm; B3 the search text, after it); "now …" the rules already in place take it; "c …" asked as before,
 * with why; "? …" cut at 300 characters with nothing in view that keeps it.
 */
function categoryOf(rule, command, asks, passes, labels, cut, simpleCommands) {
	if (labels.length) return `b ${labels.join(",")}`;
	if (!asks.length && !cut) return passes.length ? `now ${passes.join(",")}` : "now 規則已不命中";
	const programs = simpleCommands(command.split("\n")[0]).map((w) => (w[0] ?? "").split("/").at(-1));
	const why = [
		/<</.test(command) && "heredoc",
		/\$[A-Za-z_{(]|`/.test(command) && "變數或 $()",
		...programs.filter((p) => OPAQUE.has(p)),
		/(>|\btee\b)\s*\/tmp\//.test(command) && "寫到 /tmp",
	].filter(Boolean);
	if (asks.includes("rm-recursive") || (!asks.length && rule === "rm-recursive")) return "a rm-real-only";
	if (asks.includes("protected-config") && /^(grep|rg)$/.test(programs[0] ?? "") && !why.length) return "a B3（搜尋文字）";
	if (why.length) return `c ${[...new Set(why)].join(",")}`;
	return asks.length ? "c 其他" : "? 截斷";
}

/** The numbers. `judge` reads a command again (defaultJudge); `simpleCommands` splits one (rules.ts). */
export function analyze(records, { judge, simpleCommands }) {
	const reqOf = requirementsByTerminal(records);
	const s = {
		decisions: {},
		autoAllowed: {},
		asks: 0,
		byRule: {},
		byRole: {},
		byReq: {},
		byRuleDecision: {},
		wait: { note: WAIT_NOTE, known: 0, medianMin: 0, maxMin: 0, over10Min: 0 },
		shapes: {},
		recheck: { stillAsks: 0, passes: 0, noLongerHits: 0, notBash: 0, truncated: 0, byOutcome: {} },
		savings: { B1: 0, B2: 0, B4: 0, B5: 0 },
		maybe: {},
		categories: {},
		stalled: [],
	};
	const asked = [];
	const lastBefore = {}; // hc → ts of its latest record so far (the ledger is in time order)
	for (const r of records) {
		const g = r;
		const prev = r.hc ? lastBefore[r.hc] : undefined;
		if (r.hc && r.type !== "ask-dialog" && r.type !== "gate") lastBefore[r.hc] = r.ts;
		if (r.type !== "gate") continue;
		inc(s.decisions, g.decision);
		if (g.decision === "auto-allowed") inc(s.autoAllowed, g.reason ?? g.by ?? "?");
		if (!ASKED.has(g.decision)) continue;
		s.asks++;
		inc(s.byRule, g.rule);
		inc(s.byRole, g.role ?? "?");
		inc(s.byReq, reqOf[g.hc] ?? "（不明）");
		inc(s.byRuleDecision, `${g.rule} ${g.decision}`);
		const item = { ts: g.ts, from: prev, waitMin: prev ? minutes(prev, g.ts) : undefined, rule: g.rule, role: g.role, hc: g.hc, req: reqOf[g.hc], detail: g.detail ?? "" };
		asked.push(item);
		if (g.rule === "secrets-read" || g.rule === "secrets-file" || g.rule === "outside-cwd") {
			s.recheck.notBash++;
			item.outcome = "不是 bash（路徑）";
			continue;
		}
		const command = item.detail;
		const cut = command.length >= 300; // the gate keeps 300 characters: what follows may hold another hit
		inc(s.shapes, `${g.rule}: ${shapeOf(command, simpleCommands)}`);
		const { asks, passes } = judge(command, g.role, g.rule);
		const labels = [...new Set(passes.map((p) => APPROVED[p.split(":")[1]]).filter(Boolean))];
		if (g.rule === "hc-remote" && OLD_SSH.test(command) && !asks.includes("hc-remote") && !passes.some((p) => p.startsWith("hc-remote:"))) labels.push("B4");
		if (asks.length) {
			s.recheck.stillAsks++;
			item.outcome = `還會問：${asks.join(",")}`;
		} else if (cut) {
			s.recheck.truncated++;
			for (const l of labels) inc(s.maybe, l);
			item.outcome = `不確定（截在 300 字；前段${passes.length ? `：${passes.join(",")}` : "不命中"}）`;
		} else {
			if (passes.length) s.recheck.passes++;
			else s.recheck.noLongerHits++;
			for (const l of labels) s.savings[l]++;
			item.outcome = passes.length ? `不問：${passes.join(",")}` : labels.length ? `不問：${labels.join(",")}` : "不問：規則已不命中";
		}
		item.labels = labels;
		item.category = categoryOf(g.rule, command, asks, passes, labels, cut, simpleCommands);
		inc(s.recheck.byOutcome, `${g.rule} → ${item.outcome}`);
		inc(s.categories, `${item.category} | ${g.rule}`);
	}
	// the watchdog's stalled requirements: asks of their terminals between the last update and the watchdog's note
	const waits = asked.map((a) => a.waitMin).filter((m) => m !== undefined).sort((a, b) => a - b);
	if (waits.length) Object.assign(s.wait, { known: waits.length, medianMin: waits[waits.length >> 1], maxMin: waits.at(-1), over10Min: waits.filter((m) => m > 10).length });
	// the watchdog's stalled requirements: asks of their terminals open (estimated start to decision) while it stood still
	for (const w of records.filter((r) => r.type === "watchdog" && r.kind === "stalled")) {
		const during = asked.filter((a) => a.req === w.id && (a.from ?? a.ts) <= w.ts && a.ts >= (w.updated ?? ""));
		s.stalled.push({ req: w.id, at: w.ts, since: w.updated, asks: during.length, longestMin: Math.max(0, ...during.map((a) => a.waitMin ?? 0)) });
	}
	return { stats: s, asked };
}

/** The summary as Markdown (no command text). */
export function render(s, file) {
	const table = (o, head) => [`| ${head} | 次數 |`, `|${" --- |".repeat(head.split("|").length + 1)}`, ...Object.entries(o).sort((a, b) => b[1] - a[1]).map(([k, v]) => `| ${k} | ${v} |`)].join("\n");
	const top = Object.fromEntries(Object.entries(s.shapes).sort((a, b) => b[1] - a[1]).slice(0, 15));
	return [
		`# 權限確認統計：${file}`,
		`被問 ${s.asks} 次（同意、拒絕、沒有 UI 擋下）。`,
		table(s.decisions, "決定"),
		table(s.autoAllowed, "自動放行的原因"),
		table(s.byRuleDecision, "規則與決定"),
		table(s.byRole, "角色"),
		table(s.byReq, "需求"),
		`等待時間（${s.wait.note}）：${s.wait.known} 筆算得出，中位數 ${s.wait.medianMin} 分、最長 ${s.wait.maxMin} 分、超過 10 分 ${s.wait.over10Min} 筆。`,
		table(top, "最常見的指令型態（只有程式名稱）"),
		`現在重判：還會問 ${s.recheck.stillAsks}、放行 ${s.recheck.passes}、規則已不命中 ${s.recheck.noLongerHits}、不是 bash ${s.recheck.notBash}、不確定 ${s.recheck.truncated}（指令被截在 300 字，前段不再問，後段看不到）。`,
		table(s.categories, "分類 | 被問的規則"),
		table(s.savings, "核准的放行少問（完整指令）"),
		table(s.maybe, "核准的放行：截斷指令前段會放行"),
		table(Object.fromEntries(s.stalled.map((x) => [`${x.req}（${x.since} → ${x.at}） | ${x.longestMin}`, x.asks])), "看門狗：需求停住期間開著的確認 | 最久等待（分）"),
	].join("\n\n");
}

async function main(argv) {
	const file = argv.find((a) => !a.startsWith("--"));
	if (!file) {
		console.error("用法：node scripts/ask-stats.mjs <ledger.jsonl> [--json] [--details <file>]");
		process.exit(2);
	}
	const records = readFileSync(file, "utf8").split("\n").filter((l) => l.trim()).flatMap((l) => {
		try {
			return [JSON.parse(l)];
		} catch {
			return [];
		}
	});
	const { simpleCommands } = await import("../extensions/lib/rules.ts");
	const { stats, asked } = analyze(records, { judge: await defaultJudge(), simpleCommands });
	const details = argv.indexOf("--details");
	if (details >= 0 && argv[details + 1]) {
		const body = asked.map((a) => `## ${a.ts} ${a.role} ${a.hc} ${a.req ?? ""} ${a.rule}\n${a.outcome}${a.labels?.length ? `（${a.labels.join(",")}）` : ""}\n\n~~~\n${a.detail}\n~~~\n`);
		writeFileSync(argv[details + 1], `# 被問的指令明細（含原文，不 commit）\n\n${body.join("\n")}`);
	}
	console.log(argv.includes("--json") ? JSON.stringify(stats, null, 2) : render(stats, file.split("/").at(-1)));
}

if (import.meta.url === `file://${process.argv[1]}`) await main(process.argv.slice(2));

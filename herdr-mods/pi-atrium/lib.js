// The atrium panel's logic, with no Herdr or GPUI import, so node tests can load it (test/herdr-mod.test.mjs).
// Input is `pi-atrium status` (docs/engine-protocol.md 〈status〉); unknown kinds and fields are shown by their text.

import { agentLabel, agentRole, withTerminal } from "./names.js";


const KIND_LABEL = {
	permission: "Permission",
	question: "Question",
	verify: "Verify",
	overdue_experiment: "Experiment overdue",
	accept: "Accept delivery",
	approve: "Approve gate",
	plan_review: "Plan review",
	blocked: "Blocked",
};
/** Most urgent first: an agent stopped at a dialog waits on you right now. */
const KIND_ORDER = ["permission", "question", "verify", "plan_review", "approve", "accept", "blocked", "overdue_experiment"];

export const kindLabel = (kind) => KIND_LABEL[kind] ?? kind;

/** A requirement's status by its code (the board's statusLabel is in the engine's language). */
const STATUS_WORD = {
	queued: "Queued",
	planning: "Planning",
	plan_review: "Plan review",
	implementing: "Implementing",
	verifying: "Verifying",
	in_pr: "In PR",
	delivered: "Delivered",
	blocked: "Blocked",
	done: "Done",
	killed: "Killed",
	cancelled: "Cancelled",
};

/** A requirement's status as the panel shows it: the word for its code (waiting on another one says which); an unknown code, the board's own label. */
export function statusWord(r) {
	if (r?.status === "blocked" && r.blocked?.needsPerson === false && r.blocked.waitsOn) return `Waiting on ${r.blocked.waitsOn}`;
	return STATUS_WORD[r?.status] ?? r?.statusLabel ?? r?.status ?? "";
}

/**
 * The terminal that waits, from a permission ask's first detail line: "worker - Mina · x (t1k)　規則 …" (the id in
 * parentheses before the rule), or as asks were written before display names, "w-x（worker，終端 t1k）　規則 …".
 */
export function askTerminal(detail) {
	const line = String(detail ?? "").split("\n")[0];
	const m = /^[a-z]+(?: - [^　]*?)? \(([A-Za-z0-9][\w:./-]*)\)　規則 /.exec(line) ?? /終端\s+([A-Za-z0-9/_.:-]+)/.exec(line);
	return m ? m[1] : null;
}

const where = (project, id) =>
	project === "_tasks" ? `Task ${id}` : project === "_engine" ? "" : id === "_project" ? project : `${project} / ${id}`;

/** Everything waiting on the person, most urgent first. Each: { key, kind, title, where, detail, command?, url?, terminal?, toDispatcher? } */
export function needsYou(status) {
	if (!status || typeof status !== "object") return [];
	const out = [];
	for (const it of status.awaiting?.items ?? []) {
		if (it.kind === "verify") {
			out.push({ key: `verify:${it.project}/${it.id}/${it.env}`, kind: "verify", title: it.title, where: [where(it.project, it.id), it.env].filter(Boolean).join(" · "), detail: "", url: it.url ?? null });
		} else if (it.kind === "question") {
			const detail = it.question?.detail ?? "";
			const lines = detail.split("\n");
			if (it.confirmKind === "permission") {
				out.push({
					key: `ask:${it.askId}`,
					kind: "permission",
					title: String(it.title ?? "").replace(/^需要確認：/, ""),
					where: lines[0] ?? "",
					detail: "",
					command: lines.slice(1).join("\n").trim(),
					terminal: askTerminal(detail),
				});
			} else {
				out.push({ key: `ask:${it.askId}`, kind: "question", title: it.title, where: where(it.project, it.id), detail, toDispatcher: true });
			}
		}
	}
	// the other kinds only come in attention; verify and question are already listed from awaiting, with more fields
	for (const group of status.attention ?? []) {
		if (group.kind === "verify" || group.kind === "question") continue;
		for (const it of group.items ?? []) {
			out.push({ key: `${group.kind}:${it.project}/${it.id}`, kind: group.kind, title: it.title, where: where(it.project, it.id), detail: it.detail ?? "", toDispatcher: true });
		}
	}
	const rank = (k) => (KIND_ORDER.indexOf(k) + 1 || KIND_ORDER.length + 1);
	return out.map((x, i) => [x, i]).sort((a, b) => rank(a[0].kind) - rank(b[0].kind) || a[1] - b[1]).map(([x]) => x);
}

/** The Dock badge: how many things wait on the person, or null for none. */
export function badgeText(status) {
	const n = needsYou(status).length;
	return n ? String(n) : null;
}

/** Open requirements and tasks by project, the projects in name order (tasks last). */
export function activeByProject(status) {
	const groups = new Map();
	for (const r of status?.requirements ?? []) {
		if (!r.open) continue;
		const key = r.project;
		if (!groups.has(key)) groups.set(key, []);
		const progress = r.total ? `${Math.min((r.index ?? r.total) + 1, r.total)}/${r.total}` : "";
		groups.get(key).push({
			key: `${r.project}/${r.id}`,
			id: r.id,
			title: r.title,
			status: r.status,
			statusLabel: r.statusLabel,
			statusWord: statusWord(r),
			stage: r.stage?.name ?? null,
			progress,
			owner: r.owner ?? null,
			updated: r.updated ?? null,
		});
	}
	const names = [...groups.keys()].sort((a, b) => (a === "_tasks") - (b === "_tasks") || a.localeCompare(b));
	return names.map((name) => ({ project: name, label: name === "_tasks" ? "Tasks" : name, reqs: groups.get(name) }));
}

/** Requirements only waiting on another one: nothing for the person to do. */
export const onHold = (status) => status?.onHold ?? [];

/**
 * Herdr's agents() (the ones shown in panes) with status "exited" for each whose terminal has finished: Herdr keeps
 * a pane after its program ends, so its last screen can be read, and agents() keeps listing it. `terminals`:
 * Herdr's terminals(), any state.
 */
export function markExited(shown, terminals) {
	const ended = new Set((terminals ?? []).filter((t) => t?.state && t.state !== "live").map((t) => t.address));
	return (shown ?? []).map((a) => (ended.has(a.address) ? { ...a, status: "exited" } : a));
}

/** A terminal by address or by name ("owner-shop", "w-<id>"), among `terminals()`; null when it is gone. */
export function findTerminal(terminals, ref) {
	if (!ref) return null;
	const live = (terminals ?? []).filter((t) => t.state === undefined || t.state === "live");
	return live.find((t) => t.address === ref) ?? live.find((t) => t.name === ref) ?? null;
}

/** The dispatcher's address from atrium-state/dispatcher.json, when it is a live terminal now. */
export function dispatcherAddress(fileText, terminals) {
	let rec;
	try {
		rec = JSON.parse(fileText ?? "");
	} catch {
		return null;
	}
	return findTerminal(terminals, rec?.address)?.address ?? null;
}

// The pin is one line of the layout file, written by hand so the panel can change it without touching anything else
// (`layout.set` would also write the window's saved clicks into the file):
//   { "id": "dispatcher-pin", "type": "block", "content": { "mod": "pi-atrium", "props": { "part": "pin-empty" } } }
//   { "id": "dispatcher-pin", "type": "block", "content": { "terminal": "t1j" } }
// install.sh and uninstall.sh compare layouts with unpinText, so a pinned copy is still the one pi-atrium installed.
const EMPTY_TEXT = '{ "mod": "pi-atrium", "props": { "part": "pin-empty" } }';
// "atrium" too: the mod's name before it was pi-atrium (a layout an older install wrote still reads as pi-atrium's).
const PIN_RE = /("id": "dispatcher-pin", "type": "block", "content": )(\{ "mod": "(?:pi-)?atrium", "props": \{ "part": "pin-empty" \} \}|\{ "terminal": "([A-Za-z0-9/_.-]+)" \})/;
const ADDRESS_RE = /^[A-Za-z0-9/_.-]+$/;

/** What the pin shows: an address, null for the placeholder, undefined when the text has no pin line (or two). */
export function pinnedAddress(text) {
	const s = String(text ?? "");
	const m = PIN_RE.exec(s);
	if (!m || PIN_RE.test(s.slice(m.index + m[0].length))) return undefined;
	return m[3] ?? null;
}

/** The layout text with the pin showing `address` (null: the placeholder); null when nothing changes or there is no pin. */
export function pinText(text, address) {
	const now = pinnedAddress(text);
	const want = address && ADDRESS_RE.test(address) ? address : null;
	if (now === undefined || now === want) return null;
	return String(text).replace(PIN_RE, (_all, head) => head + (want ? `{ "terminal": "${want}" }` : EMPTY_TEXT));
}

/**
 * The text with the pin back on its placeholder, written as this version writes it (an older layout's, with the
 * mod named atrium, too): what install.sh compares.
 */
export const unpinText = (text) => {
	const s = String(text ?? "");
	return pinnedAddress(s) === undefined ? s : s.replace(PIN_RE, (_all, head) => head + EMPTY_TEXT);
};

/**
 * Should the pin be shown: the person wants it, the dispatcher runs, and the shown tab does not already have it
 * (one terminal in two places would be drawn twice at two sizes).
 */
export function pinVisible({ want, address, panes, tab }) {
	if (!want || !address) return false;
	return !(panes ?? []).some((p) => p.terminal === address && p.tab === tab);
}

/** "3m", "2h", "5d" since an ISO time. */
export function ago(iso, now = Date.now()) {
	const t = Date.parse(iso ?? "");
	if (!Number.isFinite(t)) return "";
	const m = Math.max(0, Math.floor((now - t) / 60000));
	if (m < 1) return "now";
	if (m < 60) return `${m}m`;
	const h = Math.floor(m / 60);
	return h < 24 ? `${h}h` : `${Math.floor(h / 24)}d`;
}

// --- Changes: the list in the side panel, the diff in the main area -----------------------------------------

/** Where the side panel's list and the diff pane meet: { root, on, path } of the file to show. */
export const DIFF_KEY = "atrium.diff";

/**
 * Files from `git status --porcelain=v1 -z --no-renames --untracked-files=all` and `git diff --numstat -z`:
 * [{ path, status: "M" | "A" | "D" | "U", fresh, add, del, binary }], in status order.
 */
export function parseChanges(statusZ, numstatZ = "") {
	const stats = {};
	for (const entry of String(numstatZ).split("\0")) {
		const [a, d, ...parts] = entry.split("\t");
		if (!parts.length) continue;
		stats[parts.join("\t")] = { add: Number(a) || 0, del: Number(d) || 0, binary: a === "-" };
	}
	const files = [];
	for (const entry of String(statusZ).split("\0").filter(Boolean)) {
		const xy = entry.slice(0, 2);
		const path = entry.slice(3);
		const fresh = xy === "??";
		const conflict = xy.includes("U") || xy === "AA" || xy === "DD";
		const status = conflict ? "U" : xy.includes("D") ? "D" : fresh || xy.includes("A") ? "A" : "M";
		files.push({ path, status, fresh, add: 0, del: 0, binary: false, ...stats[path] });
	}
	return files;
}

/**
 * A unified diff as rows to draw: { kind: "@" | "+" | "-" | " ", old, new, text }, both sides numbered, from the
 * first hunk on (git's header lines are left out). "\ No newline at end of file" is kept as a note row ("\\").
 */
export function diffRows(text) {
	const rows = [];
	let o = 0;
	let n = 0;
	let inHunk = false;
	for (const line of String(text).split("\n")) {
		const h = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/.exec(line);
		if (h) {
			o = Number(h[1]);
			n = Number(h[2]);
			inHunk = true;
			rows.push({ kind: "@", text: h[3].trim() });
			continue;
		}
		if (!inHunk) continue;
		if (line.startsWith("+")) rows.push({ kind: "+", old: null, new: n++, text: line.slice(1) });
		else if (line.startsWith("-")) rows.push({ kind: "-", old: o++, new: null, text: line.slice(1) });
		else if (line.startsWith("\\")) rows.push({ kind: "\\", text: line.slice(2) });
		else if (line.startsWith(" ")) rows.push({ kind: " ", old: o++, new: n++, text: line.slice(1) });
		// git writes no bare empty line inside a hunk: the one after the last newline is split's
	}
	return rows;
}

/** How a diff opens: beside the terminal, over it (the pane zoomed), or over the whole window. The layout's diff_open option. */
export const DIFF_MODES = ["cover", "split", "fullscreen"];
export const diffMode = (v) => (DIFF_MODES.includes(v) ? v : "cover");

/** Rows a..b (either order) of diffRows, hunk headers left out. */
export function selectedRows(rows, sel) {
	if (!sel) return [];
	const [a, b] = sel.a <= sel.b ? [sel.a, sel.b] : [sel.b, sel.a];
	return rows.slice(a, b + 1).filter((r) => r.kind !== "@");
}

/** "old 12–14 / new 12–15": the lines a selection covers on each side ("" for a side it has none of), in `words`. */
export function lineSpan(rows, words = ["old", "new"]) {
	const side = (key, word) => {
		const ns = rows.map((r) => r[key]).filter((n) => typeof n === "number");
		if (!ns.length) return "";
		const lo = Math.min(...ns);
		const hi = Math.max(...ns);
		return `${word} ${lo === hi ? lo : `${lo}–${hi}`}`;
	};
	return [side("old", words[0]), side("new", words[1])].filter(Boolean).join(" / ");
}

export const ASK_MAX_LINES = 200;

/**
 * What is sent to the agent: where the lines are, the lines as a diff block, the question. Long selections are cut at
 * ASK_MAX_LINES (said in the text), so a paste never floods the agent's input.
 */
export function askText({ root, path }, rows, question) {
	const lines = rows.slice(0, ASK_MAX_LINES).map((r) => (r.kind === "\\" ? `\\ ${r.text}` : `${r.kind}${r.text}`));
	const cut = rows.length > ASK_MAX_LINES ? `\n（只附前 ${ASK_MAX_LINES} 行，共 ${rows.length} 行）` : "";
	const span = lineSpan(rows, ["舊", "新"]); // sent to the agent: askText stays Chinese
	return `關於 ${root}/${path}${span ? `（${span} 行）` : ""}這段還沒 commit 的變更：\n\`\`\`diff\n${lines.join("\n")}\n\`\`\`${cut}\n${question.trim()}`;
}

// --- Agents: grouped by project and role ------------------------------------------------------------------

const NAME_MAX = 32; // HERDR_NAME_MAX in extensions/lib/common.ts
export const ROLE_LABEL = { w: "Worker", r: "Reviewer", v: "Verifier" };
const ROLE_ORDER = ["w", "r", "v"];

/**
 * Whether a terminal name is pi-atrium's agentName(`${base}`) (office prefix included): the name itself, or, past
 * 32 characters, its first part and a hash (which a mod cannot recompute, so the first part has to do).
 */
export function isAgentName(name, base, office = "") {
	if (typeof name !== "string") return false;
	const full = `${office}${base}`;
	if (full.length <= NAME_MAX) return name === full;
	const head = full.slice(0, NAME_MAX - 9).replace(/-+$/, "");
	return name.startsWith(`${head}-`) && name.length === head.length + 9;
}

/**
 * The project of a main checkout, as pi-atrium names it (extensions/lib/common.ts slug of the folder's name):
 * "/p/My Shop" → "my-shop".
 */
export function projectOf(folder) {
	const name = String(folder).replace(/\/+$/, "").split("/").pop() ?? "";
	return (
		name
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, "-")
			.replace(/^-+|-+$/g, "")
			.slice(0, 48) || "project"
	);
}

/**
 * The agents as the sidebar shows them:
 *   { dispatcher, projects: [{ project, owner, reqs: [{ id, title, open, members: [{ role, label, agent }] }] }], others }
 * `agents`: Herdr's agents() (address, status, …); `names`: address → terminal name; `reqs`: pi-atrium status's
 * requirements, open or not (a finished one's agents may still run: they stay under it, `open: false`); `dispatcher`:
 * its address. A project shows when it has an owner or a requirement row. An open requirement with a worktree is listed
 * even with nobody on it (a click opens its space), with its `worktree`; other requirements without a running member
 * are left out; open ones first. A researcher (q-<id>, no requirement) goes under the project whose main checkout it
 * runs in (`cwds`: address → the terminal's cwd; its project is projectOf that folder, as research_start names it),
 * in `research`: [{ id, agent }]. pi-atrium's agents no project took go to `helpers` (shown under the dispatcher),
 * everything not pi-atrium's to `others`.
 */
export function groupAgents({ agents, names, reqs, dispatcher, office = "", cwds = new Map() }) {
	const left = new Map(agents.map((a) => [a.address, a]));
	const take = (pred) => {
		for (const [addr, a] of left) {
			if (pred(names.get(addr), a)) {
				left.delete(addr);
				return a;
			}
		}
		return undefined;
	};
	const out = { dispatcher: dispatcher ? take((_n, a) => a.address === dispatcher) : undefined, projects: [], helpers: [], others: [] };
	const all = [...(reqs ?? [])].sort((a, b) => (a.open === false) - (b.open === false));
	// researchers: q-<id> by their name, their project by the folder they run in
	const isResearcher = (n) => typeof n === "string" && n.startsWith(`${office}q-`) && n.length > `${office}q-`.length;
	const researchProject = (addr) => (typeof cwds.get(addr) === "string" && cwds.get(addr) ? projectOf(cwds.get(addr)) : null);
	const researching = [...left.keys()].filter((addr) => isResearcher(names.get(addr)) && researchProject(addr));
	const projects = [
		...new Set([
			...all.map((r) => r.project),
			...[...names.values()].filter((n) => n?.startsWith(`${office}owner-`)).map((n) => n.slice(`${office}owner-`.length)),
			...researching.map(researchProject),
		]),
	];
	for (const project of projects.sort()) {
		const owner = take((n) => isAgentName(n, `owner-${project}`, office));
		const research = [];
		for (const addr of researching.filter((a) => researchProject(a) === project && left.has(a))) {
			research.push({ id: names.get(addr).slice(`${office}q-`.length), agent: left.get(addr) });
			left.delete(addr);
		}
		const rows = [];
		for (const r of all.filter((x) => x.project === project)) {
			const members = [];
			for (const role of ROLE_ORDER) {
				const agent = take((n) => isAgentName(n, `${role}-${r.id}`, office));
				if (agent) members.push({ role, label: ROLE_LABEL[role], agent });
			}
			const open = r.open !== false;
			const worktree = open && typeof r.worktree === "string" && r.worktree ? r.worktree : null;
			if (members.length || worktree) rows.push({ id: r.id, title: r.title || r.id, open, worktree, members });
		}
		if (owner || rows.length || research.length) out.projects.push({ project, owner, research, reqs: rows });
	}
	// pi-atrium's agents no project took (an assistant, the admin, a researcher whose folder is unknown, a worker whose
	// requirement status did not list) belong to the dispatcher; others is what is not pi-atrium's
	const ours = (a) => {
		const n = names.get(a.address);
		return typeof n === "string" && n.startsWith(office) && agentRole(n.slice(office.length)) !== null;
	};
	out.helpers = [...left.values()].filter(ours);
	out.others = [...left.values()].filter((a) => !ours(a));
	return out;
}

/**
 * address → "worker - Mina · add-cart (t3p)" for pi-atrium's agents among `terminals` ({ address, name }), with the
 * person's name from the register (`reg`, names.js parseRegister) the extensions write: one whose name is agentName of
 * a base in it (also past 32 characters, cut with a hash), else an unshortened pi-atrium name (not named yet:
 * "worker · add-cart (t3p)"); the dispatcher by its address. brief: without the project or requirement
 * ("worker - Mina (t3p)"), for the Agents tree, where the agent already sits under them.
 */
export function agentLabels(terminals, reg = {}, { dispatcher = null, office = "", brief = false } = {}) {
	const out = new Map();
	for (const t of terminals ?? []) {
		if (!t?.address) continue;
		const own = typeof t.name === "string" && t.name.startsWith(office) ? t.name.slice(office.length) : "";
		const base = t.address === dispatcher ? "dispatcher" : (Object.keys(reg).find((b) => isAgentName(t.name, b, office)) ?? (agentRole(own) ? own : null));
		if (base) out.set(t.address, withTerminal(agentLabel(base, Object.hasOwn(reg, base) ? reg[base] : undefined, { brief }), t.address));
	}
	return out;
}

/** shared(): agentLabels as { address: label }, published by the Agents sidebar for the other parts (Changes' ask list). */
export const LABELS_KEY = "atrium.agentLabels";

/** The pinned dispatcher's heading: its label among the published ones ("dispatcher - Kai (t1j)"), else "Dispatcher". */
export const dispatcherLabel = (labels) => Object.values(labels ?? {}).find((l) => typeof l === "string" && l.startsWith("dispatcher - ")) ?? "Dispatcher";

/** An agent in Changes' "ask" list: its label from agentLabels, else its terminal name, pane name, or app and tab. */
export const targetLabel = (a, termName, labels = {}) =>
	(Object.hasOwn(labels ?? {}, a.address) && labels[a.address]) || termName || a.pane_name || `${a.app ?? "agent"} · ${a.tab_name}`;

/**
 * The pane renames for pi-atrium's agents (Herdr's panes(); `labels`: address → label): [{ pane, name }] for a pane
 * nobody named, or one still named what the panel set (`ours`: pane → that name) whose label changed. A pane someone
 * named, or whose name someone cleared after the panel set it, is left alone.
 */
export function paneRenames(panes, labels, ours = new Map()) {
	const out = [];
	for (const p of panes ?? []) {
		const want = p?.terminal ? labels.get(p.terminal) : undefined;
		if (!want || p.name === want) continue;
		if (ours.has(p.pane) ? p.name === ours.get(p.pane) : !p.name) out.push({ pane: p.pane, name: want });
	}
	return out;
}

/** The most urgent status of a group, for a folded header. */
export function topStatus(list) {
	const rank = { blocked: 4, done: 3, working: 2, idle: 1 };
	return list.reduce((top, a) => ((rank[a?.status] ?? 0) > (rank[top] ?? 0) ? a.status : top), undefined);
}

/**
 * groupAgents as tree rows, NERDTree style: each row has its `guide` (the lines before it: "│  ", "├─ ", "└─ "),
 * its kind (dispatcher, project, req, others, agent), its label, and for a branch its fold key and whether it is
 * open. An owner or a requirement's agent is labelled from `brief` (agentLabels with brief: the tree already
 * shows its project and requirement), the dispatcher, its helpers (`underDispatcher`) and Others from `labels`. Folded branches (keys in `folded`) keep their row and hide what is under them; `members` on a branch row are
 * every agent under it, for a folded branch to say what is inside.
 */
export function agentTree(g, folded = new Set(), labels = new Map(), brief = labels) {
	const rows = [];
	const named = (a, fallback) => labels.get(a?.address) ?? fallback;
	// an owner under its project, a worker under its requirement: the brief label, which leaves them out
	const under = (a, fallback) => brief.get(a?.address) ?? named(a, fallback);
	if (g.dispatcher) rows.push({ kind: "dispatcher", guide: "", label: named(g.dispatcher, "Dispatcher"), agent: g.dispatcher });
	// the dispatcher's own: pi-atrium's agents no project took, under it (also when it is not running), never folded
	(g.helpers ?? []).forEach((a, i, all) =>
		rows.push({ kind: "agent", guide: i === all.length - 1 ? "└─ " : "├─ ", label: named(a, null), agent: a, underDispatcher: true }),
	);
	const branch = (kind, key, label, members, children, extra = {}) => {
		const open = !folded.has(key);
		rows.push({ kind, guide: "", label, key, open, members, ...extra });
		if (open) place(children, "");
	};
	// children: [{ row, children? }]; `lead` is the guide of the level above
	const place = (children, lead) => {
		children.forEach((c, i) => {
			const last = i === children.length - 1;
			const guide = `${lead}${last ? "└─ " : "├─ "}`;
			const open = c.key ? !folded.has(c.key) : undefined;
			rows.push({ ...c.row, guide, ...(c.key ? { key: c.key, open } : {}) });
			if (c.children?.length && open) place(c.children, `${lead}${last ? "   " : "│  "}`);
		});
	};
	for (const p of g.projects) {
		const kids = [];
		if (p.owner) kids.push({ row: { kind: "agent", label: under(p.owner, "Owner"), agent: p.owner } });
		// its researchers, right under the owner they answer: their label keeps the question's id (not shown elsewhere)
		for (const q of p.research ?? []) kids.push({ row: { kind: "agent", label: named(q.agent, "Researcher"), agent: q.agent } });
		for (const r of p.reqs) {
			kids.push({
				key: `r:${p.project}/${r.id}`,
				row: { kind: "req", label: r.title, done: !r.open, worktree: r.worktree ?? null, members: r.members.map((m) => m.agent) },
				children: r.members.map((m) => ({ row: { kind: "agent", label: under(m.agent, m.label), agent: m.agent } })),
			});
		}
		const members = [p.owner, ...(p.research ?? []).map((q) => q.agent), ...p.reqs.flatMap((r) => r.members.map((m) => m.agent))].filter(Boolean);
		branch("project", `p:${p.project}`, p.project, members, kids);
	}
	if (g.others.length) {
		branch("others", "others", "Others", g.others, g.others.map((a) => ({ row: { kind: "agent", label: named(a, null), agent: a } })));
	}
	return rows;
}

// --- A requirement's space: opened on a click in the Agents tree, not when its worktree is made ----------------

/** Whether `path` is `folder` itself or inside it ("/wt/req-a" is not inside "/wt/req"). */
export function within(path, folder) {
	if (typeof path !== "string" || typeof folder !== "string" || !folder) return false;
	const f = folder.length > 1 ? folder.replace(/\/+$/, "") : folder;
	const p = path.length > 1 ? path.replace(/\/+$/, "") : path;
	return p === f || p.startsWith(f === "/" ? "/" : `${f}/`);
}

/**
 * The space already open on a worktree, among Herdr's spaces() and panes(): one on this machine whose folder is in the
 * worktree, else one with a terminal whose cwd is in it. null when there is none.
 */
export function worktreeSpace(spaces, panes, worktree) {
	if (!worktree) return null;
	const local = (spaces ?? []).filter((s) => !s.machine);
	const byFolder = local.find((s) => within(s.folder, worktree));
	if (byFolder) return byFolder;
	const tabs = new Set((panes ?? []).filter((p) => p.terminal && within(p.cwd, worktree)).map((p) => p.tab));
	return local.find((s) => (s.tabs ?? []).some((t) => tabs.has(t.id))) ?? null;
}

/**
 * What a click on a requirement's title runs: select its space when one is open on its worktree, else open an unnamed
 * one there (Herdr nests it under the repo). null when the requirement has no worktree (the click folds instead).
 */
export function reqSpaceAction(spaces, panes, worktree) {
	if (!worktree) return null;
	const s = worktreeSpace(spaces, panes, worktree);
	return s ? { command: "space.select", args: { id: s.id } } : { command: "space.new", args: { folder: worktree } };
}

// --- The dispatcher's space: named PI-Atrium instead of the folder it started in ("Projects") ------------------

export const DISPATCHER_SPACE_NAME = "PI-Atrium";

/** The space the dispatcher's terminal is in (a pane of one of its tabs), or null: no dispatcher, or in no space's pane. */
export function dispatcherSpace(spaces, panes, dispatcher) {
	if (!dispatcher) return null;
	const pane = (panes ?? []).find((p) => p.terminal && p.terminal === dispatcher);
	if (!pane) return null;
	return (spaces ?? []).find((s) => (s.tabs ?? []).some((t) => t.id === pane.tab)) ?? null;
}

/**
 * The rename for the space the dispatcher's terminal is in, among Herdr's spaces() and panes(): { id, name } when that
 * space has Herdr's automatic name, null when there is no dispatcher, it is in no space's pane (only pinned), or the
 * space is already called PI-Atrium or someone named it. Other spaces are never touched.
 */
export function dispatcherSpaceRename(spaces, panes, dispatcher) {
	const space = dispatcherSpace(spaces, panes, dispatcher);
	if (!space || space.named || space.name === DISPATCHER_SPACE_NAME) return null;
	return { id: space.id, name: DISPATCHER_SPACE_NAME };
}

/**
 * One read's step: `handled` is the dispatcher whose space was already dealt with (renamed, or found not to need it).
 * A new dispatcher is handled only once its space is found; until then (Herdr's layout still loading, or only pinned)
 * it stays unhandled and the next read tries again. A handled one never renames again (a person's later "" stays).
 */
export function dispatcherSpaceStep(spaces, panes, dispatcher, handled) {
	if (!dispatcher || dispatcher === handled) return { rename: null, handled };
	if (!dispatcherSpace(spaces, panes, dispatcher)) return { rename: null, handled };
	return { rename: dispatcherSpaceRename(spaces, panes, dispatcher), handled: dispatcher };
}

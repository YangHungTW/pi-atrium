// Agents in the left sidebar (part "agents"), grouped the way pi-atrium works: the dispatcher, then each project with
// its owner, its researchers (by the folder they run in) and, under each requirement, the agents working on it (Worker,
// Reviewer, Verifier). pi-atrium's agents no project took (an assistant, the admin, a researcher or worker that cannot
// be placed) sit under the dispatcher; Others has only what is not pi-atrium's.
// pi-atrium names its terminals by role (owner-<project>, w-/r-/v-<requirement>), and `pi-atrium status` gives the
// requirements' titles and worktrees. A click goes to the agent's terminal; on a requirement, to its worktree's space
// (opened then, not when the worktree is made; its chevron folds). The accent marks only what needs you.
// The dispatcher's space is renamed PI-Atrium once per dispatcher, unless someone named it (lib.js dispatcherSpaceStep).
// Agents show as "worker - Mina (t3p)" in the tree, which already shows their project and requirement (names.js, brief),
// and as "worker - Mina · add-cart (t3p)" in Others and in their panes' names, unless someone named the pane (lib.js paneRenames).

import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { agents, checking, exec, home, panes, props, readTextFile, run, setShared, settings, spaces, terminals, watchFolder, window } from "herdr";
import { agentLabels, agentTree, dispatcherAddress, dispatcherSpaceStep, groupAgents, LABELS_KEY, markExited, paneRenames, reqSpaceAction } from "./lib.js";
import { parseRegister } from "./names.js";
import { groupRule } from "./ui.js";

const WORD = { blocked: "Needs you", working: "Working", done: "Done", idle: "", exited: "Exited" };

export function initAgents(v, cx) {
	v.reqs = [];
	v.names = {}; // the register of person names (names.js), as the extensions write it
	v.dispatcher = null;
	v.namedFor = null;
	v.folded = new Set(JSON.parse(localStorage.getItem("atrium.agents.folded") ?? "[]"));
	if (checking()) return;
	const state = props()?.state ?? `${home()}/.pi/atrium-state`;
	const load = async (cx) => {
		try {
			const r = await exec(props()?.command ?? `${home()}/.local/bin/pi-atrium`, ["status"], { timeout: 20_000 });
			if (r.code === 0) v.reqs = JSON.parse(r.stdout).requirements ?? [];
		} catch {
			// keep the last list: the names alone still group the owners
		}
		v.names = parseRegister(await readTextFile(`${state}/agent-names.json`).catch(() => null));
		v.dispatcher = dispatcherAddress(await readTextFile(`${state}/dispatcher.json`).catch(() => null), terminals());
		nameDispatcherSpace(v);
		namePanes(v);
		cx.notify();
	};
	cx.spawn(async (cx) => {
		await load(cx);
		for (;;) {
			try {
				await watchFolder(state);
			} catch {
				return;
			}
			await load(cx);
		}
	});
	cx.timer.every(30_000, (cx) => {
		if (window()?.visible !== false) cx.spawn(load);
	});
}

/** Once per dispatcher, when its space is found (each read until then, never on a redraw): PI-Atrium unless named. */
function nameDispatcherSpace(v) {
	const step = dispatcherSpaceStep(spaces(), panes(), v.dispatcher, v.namedFor);
	v.namedFor = step.handled;
	if (step.rename) run("space.rename", step.rename);
}

const PANE_NAMES = "atrium.agents.paneNames";

/** Each read (never on a redraw): pi-atrium's agents' panes named by their labels, unless someone named them. */
function namePanes(v) {
	const labels = agentLabels(terminals().filter((x) => x.state === "live"), v.names, { dispatcher: v.dispatcher, office: props()?.office ?? "" });
	setShared(LABELS_KEY, Object.fromEntries(labels));
	const all = panes();
	const ours = new Map(JSON.parse(localStorage.getItem(PANE_NAMES) ?? "[]").filter(([p]) => all.some((x) => x.pane === p)));
	for (const r of paneRenames(all, labels, ours)) {
		run("pane.rename", r);
		ours.set(r.pane, r.name);
	}
	localStorage.setItem(PANE_NAMES, JSON.stringify([...ours]));
}

function goTo(address) {
	const pane = panes().find((p) => p.terminal === address);
	if (!pane) return run("terminal.peek", { terminal: address });
	const space = spaces().find((s) => s.tabs.some((x) => x.id === pane.tab));
	if (space && !space.active) run("space.select", { id: space.id });
	run("tab.select", { id: pane.tab });
	run("pane.focus", { terminal: address });
}

/** A requirement's title: its worktree's space, selected if open, else opened (lib.js reqSpaceAction). */
function openReq(r, v, cx) {
	const act = reqSpaceAction(spaces(), panes(), r.worktree);
	if (!act) return toggle(v, r.key, cx);
	run(act.command, act.args);
}

function toggle(v, key, cx) {
	if (v.folded.has(key)) v.folded.delete(key);
	else v.folded.add(key);
	localStorage.setItem("atrium.agents.folded", JSON.stringify([...v.folded]));
	cx.notify();
}

/**
 * The tree's guide drawn as lines that meet across rows: each level of the guide ("│  ", "├─ ", "└─ ", "   ")
 * is a 20 px column with a vertical line (full height, or down to the middle for the last child) and, at the
 * row's own level, a short line across to the label.
 */
function guideEl(t, guide) {
	const color = `${/^#[0-9a-f]{6}$/i.test(t.foreground ?? "") ? t.foreground : "#888888"}40`;
	const cols = [];
	for (let i = 0; i < guide.length; i += 3) {
		const part = guide.slice(i, i + 3);
		const col = div().w(20).h_full().flex_none().relative();
		if (part.startsWith("│")) cols.push(col.child(div().absolute().left(7).top_0().bottom_0().w(1).bg(color)));
		else if (part.startsWith("├")) cols.push(col.child(div().absolute().left(7).top_0().bottom_0().w(1).bg(color)).child(div().absolute().left(7).top(11).w(8).h(1).bg(color)));
		else if (part.startsWith("└")) cols.push(col.child(div().absolute().left(7).top_0().h(12).w(1).bg(color)).child(div().absolute().left(7).top(11).w(8).h(1).bg(color)));
		else cols.push(col);
	}
	return h_flex().h_full().flex_none().children(cols);
}

/** Every agent's name in one color (the dispatcher too), so an agent reads as an agent; projects and requirements are
 * the plain structure around them. Whether it needs you is the status word's job. */
const agentColor = (t, a) => (a?.status === "exited" ? t.dim : (t.ansi6 ?? t.foreground));

const STATUS_RANK = { blocked: 4, done: 3, working: 2, idle: 1 };

/** The status word on the right: the accent only for what needs you. */
function statusWord(t, status) {
	const word = WORD[status] ?? "";
	if (!word) return null;
	return div()
		.flex_none()
		.text_size(10.5)
		.text_color(status === "blocked" ? t.accent : status === "working" ? t.working : t.dim)
		.child(word);
}

/**
 * One tree row. The guide lines are drawn in the terminal font so they meet; a branch has its chevron and folds on
 * a click; an agent goes to its terminal. The weight tells the levels apart: the project is the strongest line,
 * a requirement is quieter, a role is a leaf.
 */
function treeRow(t, v, r, mono, others) {
	const a = r.agent;
	const branch = Boolean(r.key);
	const top = branch && !r.open ? r.members?.reduce((m, x) => ((STATUS_RANK[x?.status] ?? 0) > (STATUS_RANK[m] ?? 0) ? x.status : m), undefined) : undefined;
	const label =
		r.label ??
		(a.pane_name || others.names.get(a.address) || [a.program?.name ?? a.app, a.title || a.tab_name].filter(Boolean).join(" · "));
	const color =
		r.kind === "project" || r.kind === "others"
			? t.foreground
			: r.kind === "req"
				? r.done
					? t.dim
					: t.muted
				: agentColor(t, a);
	// on the right: an agent's status; a folded branch says what is inside (Needs you, else how many)
	const right = branch
		? top === "blocked"
			? statusWord(t, "blocked")
			: !r.open
				? div().flex_none().text_size(10.5).text_color(t.dim).child(String(r.members?.length ?? 0))
				: null
		: statusWord(t, a?.status);
	return h_flex()
		.id(`tr-${r.key ?? a.address}-${r.guide.length}`)
		.h(r.kind === "project" || r.kind === "others" ? 28 : 24)
		.when(r.guide.length > 0, (el) => el.items_stretch())
		.pl(10)
		.pr(12)
		.items_center()
		.flex_none()
		.cursor_pointer()
		.when(Boolean(a?.focused), (el) => el.bg(t.selected))
		.hover((s) => s.bg(t.hover))
		.on_click((_e, cx) => (r.kind === "req" ? openReq(r, v, cx) : branch ? toggle(v, r.key, cx) : goTo(a.address)))
		.when(r.guide.length > 0, (el) => el.child(guideEl(t, r.guide)))
		.when(branch, (el) =>
			el.child(
				div()
					.id(`tc-${r.key}`)
					.w(14)
					.flex_none()
					.text_size(9)
					.text_color(t.dim)
					.on_click((_e, cx) => {
						// the chevron only folds; the row's own click (a requirement's space) stays out of it
						cx.stop_propagation();
						toggle(v, r.key, cx);
					})
					.child(r.open ? "▼" : "▶"),
			),
		)
		.child(
			div()
				.flex_1()
				.min_w(0)
				.truncate()
				.text_size(r.kind === "project" || r.kind === "others" ? 12.5 : 12)
				.text_color(color)
				.when(r.kind === "project" || r.kind === "others", (el) => el.font_semibold())
				.child(r.done ? `${label} (finished)` : label),
		)
		.when(Boolean(right), (el) => el.child(right));
}

export function renderAgents(v, t, cx) {
	// agents() has the terminals shown in panes; pi-atrium's owners and workers run in the background, as live
	// core terminals (Herdr's own list nests them under the dispatcher as helpers): both count here
	const all = terminals();
	// an agent in a pane whose program ended: kept (its pane is still there), greyed, with its name to place it
	const shown = markExited(agents(), all);
	const core = all.filter((x) => x.state === "live");
	const names = new Map(all.map((x) => [x.address, x.name ?? null]));
	const inPanes = new Set(shown.map((a) => a.address));
	const word = (s) => (s === "error" ? "blocked" : s === "done" ? "idle" : s);
	const live = [...shown, ...core.filter((x) => !inPanes.has(x.address)).map((x) => ({ address: x.address, status: word(x.status), title: x.name, background: true }))];
	const cwds = new Map(core.map((x) => [x.address, x.cwd ?? null]));
	const g = groupAgents({ agents: live, names, reqs: v.reqs, dispatcher: v.dispatcher, office: props()?.office ?? "", cwds });
	// Others: agents only, not every shell that happens to be open (pi-atrium's own are in projects or under the dispatcher)
	g.others = g.others.filter((a) => !a.background);
	const count =
		live.length -
		core.filter((x) => !inPanes.has(x.address)).length +
		g.projects.reduce((n, p) => n + (p.owner?.background ? 1 : 0) + (p.research ?? []).filter((q) => q.agent.background).length + p.reqs.reduce((m, r) => m + r.members.filter((x) => x.agent.background).length, 0), 0) +
		g.helpers.filter((a) => a.background).length -
		shown.filter((a) => a.status === "exited").length; // running ones only
	const needs = live.filter((a) => a.status === "blocked").length;
	const mono = settings()?.font_family ?? "JetBrains Mono";
	const liveNames = live.map((a) => ({ address: a.address, name: names.get(a.address) }));
	const opts = { dispatcher: v.dispatcher, office: props()?.office ?? "" };
	const labels = agentLabels(liveNames, v.names, opts);
	const rows = agentTree(g, v.folded, labels, agentLabels(liveNames, v.names, { ...opts, brief: true }));
	const body = [];
	// the dispatcher's block (it, then its helpers) ends with a rule, before the projects
	let ruleDue = false;
	const endBlock = () => {
		if (ruleDue) body.push(div().px(12).pb(6).flex_none().child(groupRule(t)));
		ruleDue = false;
	};
	if (!g.dispatcher) {
		body.push(h_flex().h(38).pl(12).items_center().flex_none().text_size(12).text_color(t.dim).child("Dispatcher not running"));
		ruleDue = true;
	}
	for (const r of rows) {
		if (r.underDispatcher) {
			body.push(treeRow(t, v, r, mono, { names }));
			continue;
		}
		endBlock();
		if (r.kind === "dispatcher") {
			// the dispatcher: alone on top, the one everything goes through
			const d = r.agent;
			body.push(
				h_flex()
					.id("tr-dispatcher")
					.h(38)
					.pl(12)
					.pr(12)
					.gap(8)
					.items_center()
					.flex_none()
					.cursor_pointer()
					.when(Boolean(d.focused), (el) => el.bg(t.selected))
					.hover((s) => s.bg(t.hover))
					.on_click(() => goTo(d.address))
					.child(div().flex_none().text_size(13.5).font_semibold().text_color(agentColor(t, d)).child(r.label))
					.child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child("All work and reports go through here"))
					.when(Boolean(statusWord(t, d.status)), (el) => el.child(statusWord(t, d.status))),
			);
			ruleDue = true;
			continue;
		}
		if ((r.kind === "project" || r.kind === "others") && body.length) body.push(div().h(6).flex_none());
		body.push(treeRow(t, v, r, mono, { names }));
	}
	endBlock();
	return v_flex()
		.id("atrium-agents")
		.size_full()
		.child(
			h_flex()
				.h(30)
				.px(12)
				.gap(8)
				.items_center()
				.flex_none()
				.text_size(11.5)
				.font_medium()
				.text_color(t.dim)
				.child(div().child("Agents"))
				.child(div().opacity(0.8).child(String(count)))
				.when(needs > 0, (el) => el.child(div().text_color(t.accent).child(needs === 1 ? "1 needs you" : `${needs} need you`))),
		)
		.child(
			div()
				.id("atrium-agents-scroll")
				.flex_1()
				.min_h(0)
				.overflow_y_scrollbar()
				.pb(10)
				.child(v_flex().children(body.length ? body : [div().px(12).text_size(12).text_color(t.dim).child("No agents running")])),
		);
}

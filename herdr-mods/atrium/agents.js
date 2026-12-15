// Agents in the left sidebar (part "agents"), grouped the way pi-atrium works: the dispatcher, then each project with
// its owner and, under each requirement, the agents working on it (實作, 審查, 驗收); everything else under 「其他」.
// pi-atrium names its terminals by role (owner-<project>, w-/r-/v-<requirement>), and `pi-atrium status` gives the
// requirements' titles. A click goes to the agent's terminal. The accent marks only what needs you.

import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { agents, checking, exec, home, panes, props, readTextFile, run, spaces, terminals, watchFolder, window } from "herdr";
import { dispatcherAddress, groupAgents, topStatus } from "./lib.js";
import { groupRule, itemRule } from "./ui.js";

const WORD = { blocked: "需要你", working: "工作中", done: "完成", idle: "" };

export function initAgents(v, cx) {
	v.reqs = [];
	v.dispatcher = null;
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
		v.dispatcher = dispatcherAddress(await readTextFile(`${state}/dispatcher.json`).catch(() => null), terminals());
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

function goTo(address) {
	const pane = panes().find((p) => p.terminal === address);
	if (!pane) return run("terminal.peek", { terminal: address });
	const space = spaces().find((s) => s.tabs.some((x) => x.id === pane.tab));
	if (space && !space.active) run("space.select", { id: space.id });
	run("tab.select", { id: pane.tab });
	run("pane.focus", { terminal: address });
}

function toggle(v, key, cx) {
	if (v.folded.has(key)) v.folded.delete(key);
	else v.folded.add(key);
	localStorage.setItem("atrium.agents.folded", JSON.stringify([...v.folded]));
	cx.notify();
}

/** One agent: its name for this place, and its status as a word (the accent only when it needs you). */
function row(t, a, name, indent, { strong = false } = {}) {
	const focused = a.focused;
	const word = WORD[a.status] ?? "";
	return h_flex()
		.id(`ag-${a.address}`)
		.h(26)
		.pl(12 + indent)
		.pr(12)
		.gap(8)
		.items_center()
		.flex_none()
		.cursor_pointer()
		.when(focused, (el) => el.bg(t.selected))
		.hover((s) => s.bg(t.hover))
		.on_click(() => goTo(a.address))
		.child(
			div()
				.flex_1()
				.min_w(0)
				.truncate()
				.text_size(12.5)
				.text_color(a.status === "blocked" ? t.accent : a.status === "idle" ? t.muted : t.foreground)
				.when(strong, (el) => el.font_medium())
				.child(name),
		)
		.when(Boolean(word), (el) =>
			el.child(
				div()
					.flex_none()
					.text_size(10.5)
					.text_color(a.status === "blocked" ? t.accent : a.status === "working" ? t.working : t.dim)
					.child(word),
			),
		);
}

/** A group's heading: small and quiet; folded, it says the most urgent status inside. */
function heading(t, v, key, text, members, cx, indent = 0) {
	const folded = v.folded.has(key);
	const top = folded ? topStatus(members) : undefined;
	return h_flex()
		.id(`agh-${key}`)
		.h(26)
		.pl(12 + indent)
		.pr(12)
		.gap(6)
		.items_center()
		.flex_none()
		.cursor_pointer()
		.on_click((_e, cx) => toggle(v, key, cx))
		.child(div().flex_1().min_w(0).truncate().text_size(11).font_semibold().text_color(t.muted).child(text))
		.when(folded, (el) =>
			el.child(
				div()
					.flex_none()
					.text_size(10.5)
					.text_color(top === "blocked" ? t.accent : t.dim)
					.child(top === "blocked" ? "需要你" : String(members.length)),
			),
		);
}

export function renderAgents(v, t, cx) {
	// agents() has the terminals shown in panes; pi-atrium's owners and workers run in the background, as live
	// core terminals (Herdr's own list nests them under the dispatcher as helpers): both count here
	const shown = agents();
	const core = terminals().filter((x) => x.state === "live");
	const names = new Map(core.map((x) => [x.address, x.name ?? null]));
	const inPanes = new Set(shown.map((a) => a.address));
	const word = (s) => (s === "error" ? "blocked" : s === "done" ? "idle" : s);
	const live = [...shown, ...core.filter((x) => !inPanes.has(x.address)).map((x) => ({ address: x.address, status: word(x.status), title: x.name, background: true }))];
	const g = groupAgents({ agents: live, names, reqs: v.reqs, dispatcher: v.dispatcher, office: props()?.office ?? "" });
	// 「其他」: agents only, not every shell that happens to be open
	g.others = g.others.filter((a) => !a.background);
	const count = live.length - core.filter((x) => !inPanes.has(x.address)).length + g.projects.reduce((n, p) => n + (p.owner?.background ? 1 : 0) + p.reqs.reduce((m, r) => m + r.members.filter((x) => x.agent.background).length, 0), 0);
	const needs = live.filter((a) => a.status === "blocked").length;
	const body = [];
	if (g.dispatcher) body.push(row(t, g.dispatcher, "總管", 0, { strong: true }));
	for (const p of g.projects) {
		const all = [p.owner, ...p.reqs.flatMap((r) => r.members.map((m) => m.agent))].filter(Boolean);
		body.push(div().px(12).pt(10).pb(4).flex_none().child(groupRule(t)));
		body.push(heading(t, v, `p:${p.project}`, p.project, all, cx));
		if (v.folded.has(`p:${p.project}`)) continue;
		if (p.owner) body.push(row(t, p.owner, "負責人", 0));
		for (const r of p.reqs) {
			body.push(div().pl(24).pr(12).pt(6).flex_none().child(itemRule(t)));
			body.push(
				div()
					.pl(12)
					.pr(12)
					.pt(6)
					.pb(1)
					.flex_none()
					.truncate()
					.text_size(11.5)
					.text_color(r.open ? t.foreground : t.dim)
					.child(r.open ? r.title : `${r.title}（已結束）`),
			);
			for (const m of r.members) body.push(row(t, m.agent, m.label, 12));
		}
	}
	if (g.others.length) {
		body.push(div().px(12).pt(10).pb(4).flex_none().child(groupRule(t)));
		body.push(heading(t, v, "others", "其他", g.others, cx));
		if (!v.folded.has("others")) {
			for (const a of g.others) body.push(row(t, a, a.pane_name || names.get(a.address) || [a.program?.name ?? a.app, a.title || a.tab_name].filter(Boolean).join(" · "), 0));
		}
	}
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
				.when(needs > 0, (el) => el.child(div().text_color(t.accent).child(`${needs} 個需要你`))),
		)
		.child(
			div()
				.id("atrium-agents-scroll")
				.flex_1()
				.min_h(0)
				.overflow_y_scrollbar()
				.pb(10)
				.child(v_flex().children(body.length ? body : [div().px(12).text_size(12).text_color(t.dim).child("沒有在跑的 agent")])),
		);
}

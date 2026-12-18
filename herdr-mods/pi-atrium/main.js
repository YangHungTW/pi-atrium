// pi-atrium in the Herdr App: what waits on you, the requirements in flight, and the dispatcher kept in view.
// Installed by pi-atrium's install.sh into ~/.config/herdr-app/mods/pi-atrium; the pi-atrium layout places it.
//
// Props { part }:
//   "panel"      (default) the side panel. It reads `pi-atrium status` when the state folder changes (at most every few
//                seconds, and every 30 s while the window is shown), puts the count on the Dock icon, keeps the layout's
//                dispatcher-pin block on the dispatcher's terminal, and shows or hides that column.
//   "pin-head"   the bar above the pinned dispatcher.
//   "pin-empty"  what the pin shows while no dispatcher runs.
//   "panel-tabs" the strip over the side panel: Atrium, Changes, Files (the panel-body stack's children).
//   "changes"    the changed files of the focused terminal's repo; a click opens the file's diff in the main area
//   "diff"       that diff, as a pane beside the terminals (changes.js)
//   "agents"     the left sidebar's agents, by project and role (agents.js)
// Optional props on "panel": command (default ~/.local/bin/pi-atrium), state (default ~/.pi/atrium-state): for an office
// with its own PI_ATRIUM_DATA, point both at it.
//
// It only reads and points: answering a dialog, opening a PR or approving stays where it is (the agent's own
// terminal, the dispatcher, GitHub). Clicking an item takes you there.

import { View, div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import {
	exec, readTextFile, writeTextFile, watchFolder, home, appHome, checking, run, notify, setBadge, shared, setShared,
	terminals, panes, spaces, focused, theme, props, window, settings, layout,
} from "herdr";
import {
	needsYou, badgeText, activeByProject, onHold, kindLabel, findTerminal, dispatcherAddress,
	pinText, pinVisible, ago, dispatcherLabel, LABELS_KEY,
} from "./lib.js";
import { closeDiffCopy, initDiff, initList, renderDiff, renderList } from "./changes.js";
import { initAgents, renderAgents } from "./agents.js";
import { groupRule, separated } from "./ui.js";

const DOCK_ID = "dispatcher-dock";
const STACK_ID = "panel-body";
const PANEL_TABS = [["atrium", "Atrium"], ["changes", "Changes"], ["files", "Files"]];
const WANT_KEY = "atrium.pin"; // shared: false when the person hid the pinned dispatcher

function findNode(node, id) {
	if (!node || typeof node !== "object") return null;
	if (node.id === id) return node;
	for (const c of node.children ?? []) {
		const hit = findNode(c, id);
		if (hit) return hit;
	}
	return null;
}

function goTo(ref) {
	const t = findTerminal(terminals(), ref);
	if (!t) {
		notify({ title: "Terminal not found", body: `${ref} has exited.`, level: "warning" });
		return;
	}
	const pane = panes().find((p) => p.terminal === t.address);
	if (pane) {
		const space = spaces().find((s) => s.tabs.some((x) => x.id === pane.tab));
		if (space && !space.active) run("space.select", { id: space.id });
		run("tab.select", { id: pane.tab });
		run("pane.focus", { terminal: t.address });
	} else {
		run("terminal.peek", { terminal: t.address }); // a helper without a pane of its own
	}
}

const PAD = 20;

/** A section heading: small, spaced, quiet. */
const label = (t, text) => div().text_size(11).text_color(t.muted).font_semibold().child(text);

/** An action as plain text: the accent only for the one that resolves the item. */
function link(t, id, text, onClick, primary = false) {
	return div()
		.id(id)
		.flex_none()
		.text_size(12)
		.text_color(primary ? t.accent : t.muted)
		.cursor_pointer()
		.hover((s) => s.text_color(t.foreground))
		.on_mouse_down("left", (_e, cx) => cx.stop_propagation())
		.on_click(onClick)
		.child(text);
}

export default class Atrium extends View {
	init(p, cx) {
		this.part = props()?.part ?? p?.part ?? "panel";
		if (this.part === "changes") return initList(this, cx);
		if (this.part === "diff") return initDiff(this, cx);
		if (this.part === "agents") return initAgents(this, cx);
		if (this.part !== "panel") return;
		this.status = null;
		this.error = null;
		this.loadedAt = null;
		this.dispatcher = null;
		this.badge = undefined;
		this.shownPin = undefined;
		this.busy = false;
		this.again = false;
		this.folded = new Set(JSON.parse(localStorage.getItem("atrium.folded") ?? "[]"));
		if (shared(WANT_KEY) === undefined || shared(WANT_KEY) === null) setShared(WANT_KEY, localStorage.getItem(WANT_KEY) !== "off");
		if (checking()) return;
		this.refresh(cx);
		// the state folder changes with every board event, ask and dispatcher start
		cx.spawn(async (cx) => {
			for (;;) {
				const w = watchFolder(this.stateDir());
				try {
					await w;
				} catch {
					return; // no such folder yet: the timer below still refreshes
				}
				this.refresh(cx);
			}
		});
		cx.timer.every(30_000, (cx) => {
			if (window()?.visible !== false) this.refresh(cx);
		});
	}

	stateDir() {
		return props()?.state ?? `${home()}/.pi/atrium-state`;
	}

	/** One read at a time; a change during a read reads once more after it. */
	refresh(cx) {
		if (this.busy) {
			this.again = true;
			return;
		}
		this.busy = true;
		cx.spawn(async (cx) => {
			try {
				do {
					this.again = false;
					await this.load();
					cx.notify();
				} while (this.again);
			} finally {
				this.busy = false;
			}
		});
	}

	async load() {
		const cmd = props()?.command ?? `${home()}/.local/bin/pi-atrium`;
		try {
			const r = await exec(cmd, ["status"], { timeout: 20_000 });
			const data = r.code === 0 ? JSON.parse(r.stdout) : null;
			if (data && data.protocol) {
				this.status = data;
				this.error = null;
			} else {
				this.error = (r.stderr || r.stdout || `exit ${r.code}`).trim().split("\n").slice(-2).join(" ");
			}
		} catch (e) {
			this.error = `Cannot read pi-atrium status (${String(e?.message ?? e)})`;
		}
		this.loadedAt = new Date().toISOString();
		const b = this.status ? badgeText(this.status) : null;
		if (b !== this.badge) setBadge((this.badge = b));
		this.dispatcher = dispatcherAddress(await readTextFile(`${this.stateDir()}/dispatcher.json`).catch(() => null), terminals());
		await this.syncPin();
	}

	/** Point the layout's pin at the dispatcher (or the placeholder): one line of the file, only when it changes. */
	async syncPin() {
		const name = shared("layout");
		if (typeof name !== "string" || !/^[A-Za-z0-9._-]+$/.test(name)) return;
		const file = `${appHome()}/layouts/${name}.json`;
		const text = await readTextFile(file).catch(() => null);
		const next = text === null ? null : pinText(text, this.dispatcher);
		if (next === null) return; // a layout without the pin, or already right
		await writeTextFile(file, next, text).catch(() => undefined); // changed meanwhile: the next read tries again
	}

	/** Show the dispatcher column unless the shown tab already has it, or the person hid it. */
	syncDock() {
		const want = shared(WANT_KEY) !== false;
		localStorage.setItem(WANT_KEY, want ? "on" : "off");
		const show = pinVisible({ want, address: this.dispatcher, panes: panes(), tab: focused()?.tab });
		if (show === this.shownPin) return;
		this.shownPin = show;
		run(show ? "layout.show" : "layout.hide", { id: DOCK_ID });
	}

	async close() {
		if (this.part === "diff") closeDiffCopy();
	}

	render(cx) {
		const t = theme();
		if (this.part === "changes") return renderList(this, t, PAD, checking() ? undefined : cx);
		if (this.part === "diff") return renderDiff(this, t, PAD, cx);
		if (this.part === "agents") return renderAgents(this, t, cx);
		if (this.part === "pin-head") return this.renderPinHead(t);
		if (this.part === "pin-empty") return this.renderPinEmpty(t);
		if (this.part === "panel-tabs") return this.renderPanelTabs(t);
		if (!checking()) this.syncDock();
		return this.renderPanel(t);
	}

	renderPinHead(t) {
		const want = shared(WANT_KEY) !== false;
		return h_flex()
			.size_full()
			.px(PAD)
			.gap(10)
			.items_center()
			.bg(t.background)
			.border_t(1)
			.border_color(t.border)
			.child(label(t, dispatcherLabel(shared(LABELS_KEY))))
			.child(div().flex_1())
			.when(want, (el) => el.child(link(t, "pin-hide", "Hide", () => setShared(WANT_KEY, false))));
	}

	renderPanelTabs(t) {
		const stack = findNode(layout(), STACK_ID);
		const active = stack?.active ?? PANEL_TABS[0][0];
		return h_flex()
			.size_full()
			.px(PAD)
			.gap(18)
			.items_end()
			.pb(7)
			.bg(t.background)
			.text_size(12)
			.children(
				PANEL_TABS.filter(([id]) => !stack || stack.children?.some((c) => c.id === id)).map(([id, name]) =>
					div()
						.id(`ptab-${id}`)
						.cursor_pointer()
						.text_color(id === active ? t.foreground : t.dim)
						.when(id === active, (el) => el.font_semibold())
						.hover((s) => s.text_color(t.foreground))
						.on_click(() => run("layout.select", { stack: STACK_ID, child: id }))
						.child(name),
				),
			);
	}

	renderPinEmpty(t) {
		return v_flex()
			.size_full()
			.justify_center()
			.px(PAD)
			.gap(4)
			.bg(t.background)
			.child(div().text_size(13).text_color(t.muted).child("The Dispatcher is not running."))
			.child(div().text_size(12).text_color(t.dim).child("Run pi-dispatcher in any terminal and it shows up here."));
	}

	section(t, id, title, count, body) {
		const folded = this.folded.has(id);
		return v_flex()
			.gap(12)
			.child(groupRule(t))
			.child(
				h_flex()
					.id(`sec-${id}`)
					.pt(2)
					.gap(8)
					.items_baseline()
					.cursor_pointer()
					.on_click((_e, cx) => {
						if (folded) this.folded.delete(id);
						else this.folded.add(id);
						localStorage.setItem("atrium.folded", JSON.stringify([...this.folded]));
						cx.notify();
					})
					.child(label(t, title))
					.child(div().text_size(11).text_color(t.dim).child(folded ? `${count}  Show` : String(count))),
			)
			.when(!folded, (el) => el.child(body));
	}

	needItem(t, it) {
		const mono = settings()?.font_family ?? "JetBrains Mono";
		const actions = [];
		if (it.kind === "permission" && it.terminal) actions.push(link(t, `go-${it.key}`, "Go to terminal", () => goTo(it.terminal), true));
		if (it.kind === "permission" && this.dispatcher) actions.push(link(t, `asks-${it.key}`, "/asks in Dispatcher", () => goTo(this.dispatcher)));
		if (it.url) actions.push(link(t, `pr-${it.key}`, "Open PR", () => exec("open", [it.url]).catch(() => undefined), true));
		if (it.toDispatcher && this.dispatcher) actions.push(link(t, `disp-${it.key}`, "Go to Dispatcher", () => goTo(this.dispatcher)));
		return v_flex()
			.id(`need-${it.key}`)
			.gap(3)
			.child(div().text_size(11).text_color(t.accent).child(kindLabel(it.kind)))
			.child(div().text_size(14).line_height(1.35).text_color(t.foreground).child(it.title ?? ""))
			.when(Boolean(it.where), (el) => el.child(div().truncate().text_size(11).text_color(t.dim).child(it.where)))
			.when(Boolean(it.command), (el) =>
				el.child(div().pt(4).font_family(mono).text_size(11).line_height(1.45).text_color(t.muted).child(it.command.slice(0, 400))),
			)
			.when(Boolean(it.detail), (el) => el.child(div().pt(2).text_size(12).line_height(1.45).text_color(t.muted).child(it.detail.slice(0, 280))))
			.when(actions.length > 0, (el) => el.child(h_flex().pt(4).gap(16).flex_wrap().children(actions)));
	}

	reqRow(t, r) {
		const owner = findTerminal(terminals(), r.owner);
		const stuck = r.status === "blocked";
		const meta = [r.stage && r.progress ? `${r.progress}  ${r.stage}` : r.stage, ago(r.updated)].filter(Boolean).join("  ·  ");
		return v_flex()
			.id(`req-${r.key}`)
			.gap(2)
			.when(Boolean(owner), (el) => el.cursor_pointer().hover((s) => s.opacity(0.75)).on_click(() => goTo(owner.address)))
			.child(div().text_size(13).line_height(1.35).text_color(t.foreground).child(r.title ?? r.id))
			.child(div().truncate().text_size(11).text_color(stuck ? t.accent : t.dim).child(r.statusWord ?? ""))
			.when(Boolean(meta), (el) => el.child(div().truncate().text_size(11).text_color(t.dim).child(meta)));
	}

	renderPanel(t) {
		const s = this.status;
		const needs = needsYou(s);
		const groups = activeByProject(s);
		const held = onHold(s);
		const want = shared(WANT_KEY) !== false;
		const active = groups.reduce((n, g) => n + g.reqs.length, 0);

		const head = v_flex()
			.gap(2)
			.child(
				h_flex()
					.items_baseline()
					.gap(10)
					.child(div().text_size(40).line_height(1).text_color(needs.length ? t.accent : t.dim).child(s ? String(needs.length) : "–"))
					.child(div().text_size(12).text_color(t.muted).child(needs.length ? (needs.length === 1 ? "thing needs you" : "things need you") : "Nothing needs you")),
			)
			.child(
				h_flex()
					.gap(14)
					.pt(6)
					.text_size(11)
					.text_color(t.dim)
					.child(div().child(`${active} in progress`))
					.when(held.length > 0, (el) => el.child(div().child(`${held.length} waiting on others`)))
					.child(div().flex_1())
					.when(Boolean(this.dispatcher), (el) => el.child(link(t, "pin-toggle", want ? "Hide Dispatcher" : "Pin Dispatcher", () => setShared(WANT_KEY, !want))))
					.child(link(t, "reload", "Refresh", (_e, cx) => this.refresh(cx))),
			);

		const parts = [];
		if (!s && !this.error) parts.push(div().text_size(12).text_color(t.dim).child("Loading…"));
		if (this.error) parts.push(div().text_size(12).line_height(1.45).text_color(t.accent).child(this.error));
		if (s) {
			if (needs.length)
				parts.push(this.section(t, "needs", "Needs you", needs.length, separated(t, needs.map((it) => this.needItem(t, it)), 14)));
			parts.push(
				this.section(
					t,
					"active",
					"In progress",
					active,
					active
						? v_flex().gap(22).children(
								groups.map((g) =>
									v_flex()
										.gap(10)
										.child(div().text_size(11).text_color(t.muted).child(g.label))
										.child(separated(t, g.reqs.map((r) => this.reqRow(t, r)), 10)),
								),
							)
						: div().text_size(12).text_color(t.dim).child("No requirements in progress."),
				),
			);
			if (held.length)
				parts.push(
					this.section(
						t,
						"held",
						"Waiting on others",
						held.length,
						separated(
							t,
							held.map((h) =>
								v_flex()
									.gap(2)
									.child(div().text_size(13).text_color(t.muted).child(h.title))
									.child(div().truncate().text_size(11).text_color(t.dim).child(h.detail ?? "")),
							),
							10,
						),
					),
				);
		}
		return v_flex()
			.id("atrium")
			.size_full()
			.bg(t.background)
			.child(div().px(PAD).pt(18).pb(22).child(head))
			.child(div().id("atrium-scroll").flex_1().min_h(0).overflow_y_scrollbar().px(PAD).pb(PAD).child(v_flex().gap(28).children(parts)))
			.child(div().px(PAD).py(8).text_size(10).text_color(t.dim).child(this.loadedAt ? `Updated ${ago(this.loadedAt)}  ·  click a requirement to go to its Owner` : ""));
	}
}

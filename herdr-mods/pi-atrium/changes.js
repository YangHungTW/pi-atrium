// Changes: the list stays in the side panel (part "changes"); a file's diff opens in the main area (part "diff"),
// as the layout's diff_open option says: "cover" (a pane beside the terminal, zoomed over it; the default),
// "split" (that pane, not zoomed) or "fullscreen" (a dialog over the whole window). One diff per tab, one dialog:
// picking another file shows it there. The repo is the focused terminal's, as Herdr's own Changes panel does.
// Lines of the diff can be selected (click, shift-click) and sent, with a question, to an agent's terminal (hc send).

import { div } from "gpui-kit";
import { h_flex, v_flex, v_virtual_list, Scrollbar, InputState, Input } from "gpui-base";
import { agents, checking, closeOverlay, exec, focused, layoutOptions, notify, openOverlay, panes, props, run, setShared, settings, shared, spaces, terminals, window } from "herdr";
import { groupRule, itemRule } from "./ui.js";
import { ASK_MAX_LINES, askText, DIFF_KEY, diffMode, diffRows, LABELS_KEY, lineSpan, parseChanges, selectedRows, targetLabel } from "./lib.js";

const READ = ["--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "diff.autoRefreshIndex=false"];
const MAX_ROWS = 4000;

function location() {
	const f = focused();
	const space = spaces().find((s) => s.id === f?.space);
	return { cwd: f?.cwd ?? null, on: space?.machine ?? null };
}

const mono = () => settings()?.font_family ?? "JetBrains Mono";

// --- the list --------------------------------------------------------------------------------------------------

export function initList(v, cx) {
	v.files = [];
	v.root = null;
	v.on = null;
	v.listError = null;
	v.where = null;
	v.loading = false;
	v.refreshList = (cx) => loadList(v, cx);
	if (checking()) return;
	cx.timer.every(5_000, (cx) => {
		if (window()?.visible !== false) loadList(v, cx);
	});
	loadList(v, cx);
}

function loadList(v, cx) {
	if (v.loading) return;
	const loc = location();
	if (!loc.cwd) return;
	v.loading = true;
	cx.spawn(async (cx) => {
		try {
			const git = (args) => exec("git", [...READ, ...args], { cwd: loc.cwd, on: loc.on, timeout: 20_000 });
			const top = await git(["rev-parse", "--show-toplevel"]);
			if (top.code !== 0) {
				Object.assign(v, { root: null, files: [], listError: "Not a git repo", where: loc });
				return;
			}
			const root = top.stdout.trim();
			const status = await git(["-C", root, "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"]);
			const hasHead = (await git(["-C", root, "rev-parse", "--verify", "-q", "HEAD"])).code === 0;
			const num = await git(["-C", root, "diff", ...(hasHead ? ["HEAD"] : ["--cached"]), "--numstat", "-z", "--no-renames"]);
			Object.assign(v, { root, on: loc.on, files: parseChanges(status.stdout, num.stdout), listError: null, where: loc, hasHead });
		} catch (e) {
			v.listError = String(e?.message ?? e);
		} finally {
			v.loading = false;
			cx.notify();
		}
	});
}

const OVERLAY_KEY = "atrium.diffOverlay";

/** Show this file's diff where the layout's diff_open option says, reusing the tab's pane or the open dialog. */
function openDiff(v, file, cx) {
	const f = focused();
	setShared(DIFF_KEY, {
		root: v.root, on: v.on, path: file.path, fresh: file.fresh, status: file.status, hasHead: v.hasHead, at: Date.now(),
		from: f?.terminal ?? null, // the agent to ask by default: the terminal you were in
	});
	const mode = diffMode(layoutOptions().diff_open);
	if (mode === "fullscreen") {
		if (shared(OVERLAY_KEY)) return;
		const id = openOverlay({ mod: "pi-atrium", props: { part: "diff", fullscreen: true }, kind: "dialog", width: 0.94, height: 0.92 });
		setShared(OVERLAY_KEY, id);
		return;
	}
	const tab = f?.tab;
	const inTab = () => panes().filter((p) => p.tab === tab);
	const zoom = () => {
		const mine = inTab().find((p) => p.mod === "pi-atrium");
		if (mine && !mine.zoomed) run("pane.zoom", { pane: mine.pane });
	};
	if (inTab().some((p) => p.mod === "pi-atrium")) {
		if (mode === "cover") zoom();
		return;
	}
	const beside = inTab().find((p) => p.focused && p.terminal) ?? inTab().find((p) => p.terminal) ?? inTab()[0];
	run("pane.split", { direction: "right", ...(beside ? { pane: beside.pane } : {}), mod: "pi-atrium", props: { part: "diff" } });
	if (mode === "cover") cx.timer.after(60, () => zoom()); // the new pane is in panes() once the split applied
}

const STATUS_WORD = { M: "Mod", A: "New", D: "Del", U: "Conflict" };

export function renderList(v, t, pad, cx) {
	// another terminal focused: its repo (Herdr re-renders on focus changes)
	const loc = location();
	if (cx && loc.cwd && (loc.cwd !== v.where?.cwd || loc.on !== v.where?.on)) loadList(v, cx);
	const open = shared(DIFF_KEY);
	const add = v.files.reduce((n, f) => n + f.add, 0);
	const del = v.files.reduce((n, f) => n + f.del, 0);
	const repo = v.root ? v.root.split("/").pop() : "";
	const head = v_flex()
		.gap(2)
		.child(
			h_flex()
				.items_baseline()
				.gap(10)
				.child(div().text_size(40).line_height(1).text_color(v.files.length ? t.foreground : t.dim).child(String(v.files.length)))
				.child(div().text_size(12).text_color(t.muted).child(v.files.length ? (v.files.length === 1 ? "file changed" : "files changed") : "No changes")),
		)
		.child(
			h_flex()
				.gap(14)
				.pt(6)
				.text_size(11)
				.text_color(t.dim)
				.child(div().child(repo))
				.when(v.files.length > 0, (el) => el.child(div().child(`+${add}  −${del}`)))
				.child(div().flex_1())
				.child(
					div()
						.id("changes-reload")
						.text_size(12)
						.text_color(t.muted)
						.cursor_pointer()
						.hover((s) => s.text_color(t.foreground))
						.on_click((_e, cx) => v.refreshList(cx))
						.child("Refresh"),
				),
		);
	const rows = v.files.map((f) => {
		// a whole new folder (git lists it once, with a trailing /): named, but there is no diff to open
		const folder = f.path.endsWith("/");
		const path = folder ? f.path.slice(0, -1) : f.path;
		const slash = path.lastIndexOf("/");
		const dir = slash >= 0 ? path.slice(0, slash + 1) : "";
		const name = path.slice(slash + 1) + (folder ? "/" : "");
		const shown = open?.root === v.root && open?.path === f.path;
		const counts = folder ? "folder" : f.binary ? "binary" : f.fresh ? "new file" : `+${f.add} −${f.del}`;
		return h_flex()
			.id(`chg-${f.path}`)
			.gap(10)
			.py(9)
			.items_baseline()
			.when(!folder, (el) => el.cursor_pointer().hover((s) => s.opacity(0.75)).on_click((_e, cx) => openDiff(v, f, cx)))
			.child(div().w(50).flex_none().text_size(11).text_color(f.status === "U" ? t.accent : t.dim).child(STATUS_WORD[f.status] ?? f.status))
			.child(
				v_flex()
					.flex_1()
					.min_w(0)
					.child(div().truncate().text_size(13).text_color(shown ? t.accent : t.foreground).child(name))
					.when(Boolean(dir), (el) => el.child(div().truncate().text_size(11).text_color(t.dim).child(dir))),
			)
			.child(div().flex_none().text_size(11).text_color(t.dim).child(counts));
	});
	return v_flex()
		.id("atrium-changes")
		.size_full()
		.bg(t.background)
		.child(div().px(pad).pt(18).pb(18).child(head))
		.child(div().px(pad).pb(4).child(groupRule(t)))
		.child(
			div()
				.id("changes-scroll")
				.flex_1()
				.min_h(0)
				.overflow_y_scrollbar()
				.px(pad)
				.pb(pad)
				.child(
					v.listError
						? div().text_size(12).text_color(t.dim).child(v.listError)
						: v_flex().children(rows.length ? rows.flatMap((r, i) => (i ? [itemRule(t), r] : [r])) : [div().text_size(12).text_color(t.dim).child(v.root ? "Working tree clean." : "Loading…")]),
				),
		)
		.child(div().px(pad).py(8).text_size(10).text_color(t.dim).child("Click a file to open its diff in the main area"));
}

// --- the diff pane ---------------------------------------------------------------------------------------------

export function initDiff(v, cx) {
	v.diff = null;
	v.rows = [];
	v.diffNote = null;
	v.diffKey = null;
	v.sel = null; // { a, b }: row indexes, a where the click started
	v.askTo = null; // the agent's address; null: the default (where the diff was opened from)
	v.question = "";
	v.ask = InputState.new({ value: "" });
	v.ask.on("change", (_e, cx) => {
		v.question = v.ask.value();
		cx.notify();
	});
	v.ask.on("submit", (_e, cx) => sendAsk(v, cx));
	v.reloadDiff = (cx) => loadDiff(v, cx, true);
	if (checking()) return;
	cx.timer.every(5_000, (cx) => {
		// not while lines are selected: the rows under the selection must stay put
		if (window()?.visible !== false && v.diff && !v.sel) loadDiff(v, cx, true);
	});
}

/** The dialog (fullscreen) closes itself; a pane closes. */
export function closeDiff(v) {
	const overlay = props()?.overlay;
	if (overlay) {
		closeOverlay(overlay);
		setShared(OVERLAY_KEY, null);
		return;
	}
	const mine = panes().find((p) => p.mod === "pi-atrium" && p.tab === focused()?.tab);
	if (mine) run("pane.close", { pane: mine.pane });
}

export function closeDiffCopy() {
	if (props()?.overlay && shared(OVERLAY_KEY) === props().overlay) setShared(OVERLAY_KEY, null);
}

function loadDiff(v, cx, again = false) {
	const want = shared(DIFF_KEY);
	if (!want?.root || !want.path) return;
	const key = JSON.stringify([want.root, want.on, want.path, want.at]);
	if (!again && key === v.diffKey) return;
	const fresh = key !== v.diffKey;
	v.diffKey = key;
	if (fresh) {
		v.sel = null;
		v.askTo = null;
	}
	cx.spawn(async (cx) => {
		const git = (args) => exec("git", [...READ, ...args], { cwd: want.root, on: want.on ?? null, timeout: 20_000 });
		let text = "";
		let note = null;
		try {
			const r = want.fresh
				? await git(["diff", "--no-index", "--no-color", "--no-ext-diff", "--", "/dev/null", want.path])
				: await git(["diff", ...(want.hasHead === false ? ["--cached"] : ["HEAD"]), "--no-color", "--no-ext-diff", "--no-textconv", "--", want.path]);
			text = r.stdout;
			if (/^Binary files /m.test(text)) note = "Binary file: no text diff";
			else if (!text.trim()) note = r.code > 1 ? (r.stderr.trim() || "Cannot read the diff") : "No diff (maybe already committed)";
		} catch (e) {
			note = `Cannot read the diff: ${String(e?.message ?? e)}`;
		}
		if (v.diffKey !== key) return;
		const rows = note ? [] : diffRows(text);
		v.diff = want;
		v.rows = rows.length > MAX_ROWS ? rows.slice(0, MAX_ROWS) : rows;
		v.diffNote = note ?? (rows.length > MAX_ROWS ? `Showing the first ${MAX_ROWS} lines` : null);
		cx.notify();
	});
}

/** Agents to ask, the default first: where the diff was opened from, else the dispatcher's tab order. */
function askTargets(v) {
	const named = new Map(terminals().map((t) => [t.address, t.name]));
	const labels = shared(LABELS_KEY) ?? {};
	const list = agents().map((a) => ({ address: a.address, label: targetLabel(a, named.get(a.address), labels), status: a.status }));
	const from = v.diff?.from;
	list.sort((x, y) => (y.address === from) - (x.address === from));
	return list;
}

function sendAsk(v, cx) {
	const rows = selectedRows(v.rows, v.sel);
	const question = v.question.trim();
	const targets = askTargets(v);
	const to = targets.find((x) => x.address === v.askTo) ?? targets[0];
	if (!rows.length || !question || !to) return;
	const text = askText(v.diff, rows, question);
	cx.spawn(async (cx) => {
		const r = await exec("hc", ["send", to.address, text], { timeout: 30_000 }).catch((e) => ({ code: 1, stderr: String(e?.message ?? e) }));
		if (r.code === 0) {
			notify({ title: `Asked ${to.label}`, body: `${lineSpan(rows)}: ${question.slice(0, 80)}`, level: "info" });
			v.sel = null;
			v.question = "";
			v.ask.set_value?.("");
		} else {
			notify({ title: "Not sent", body: (r.stderr || "").trim().slice(-200) || `${to.label} did not respond`, level: "warning" });
		}
		cx.notify();
	});
}

function link(t, id, text, onClick, primary = false) {
	return div()
		.id(id)
		.flex_none()
		.text_size(12)
		.text_color(primary ? t.accent : t.muted)
		.cursor_pointer()
		.hover((s) => s.text_color(t.foreground))
		.on_click(onClick)
		.child(text);
}

export function renderDiff(v, t, pad, cx) {
	if (!checking()) loadDiff(v, cx);
	const d = v.diff;
	const rowH = 20;
	const add = v.rows.filter((r) => r.kind === "+").length;
	const del = v.rows.filter((r) => r.kind === "-").length;
	const numW = Math.max(3, String(v.rows.reduce((m, r) => Math.max(m, r.old ?? 0, r.new ?? 0), 0)).length) * 7.5 + 8;
	const lo = v.sel ? Math.min(v.sel.a, v.sel.b) : -1;
	const hi = v.sel ? Math.max(v.sel.a, v.sel.b) : -2;
	// rows of a virtual list take no handlers of their own: the list reports the key (the index) clicked.
	// First click: that line. Second click: the range up to it. A click after that starts over.
	const pick = (key, cx) => {
		const i = Number(key);
		if (!(i >= 0 && i < v.rows.length) || v.rows[i].kind === "@") return;
		if (v.sel && v.sel.a === v.sel.b && !v.sel.done) v.sel = i === v.sel.a ? null : { a: v.sel.a, b: i, done: true };
		else v.sel = { a: i, b: i };
		if (v.sel) cx.timer.after(30, () => v.ask.focus());
		cx.notify();
	};
	const row = (r, i) => {
		const on = i >= lo && i <= hi;
		if (r.kind === "@") return div().w_full().h(rowH).px(pad).flex_none().pt(4).text_size(11).text_color(t.dim).truncate().child(r.text ? `⋯  ${r.text}` : "⋯");
		if (r.kind === "\\") return div().w_full().h(rowH).px(pad).flex_none().text_size(11).text_color(t.dim).italic().child(r.text);
		const tint = on ? t.selection : r.kind === "+" ? `${t.ansi2}14` : r.kind === "-" ? `${t.ansi1}14` : null;
		return h_flex()
			.w_full()
			.h(rowH)
			.flex_none()
			.px(pad)
			.gap(10)
			.items_center()
			.cursor_pointer()
			.when(Boolean(tint), (el) => el.bg(tint))
			.child(div().w(numW).flex_none().text_right().text_color(t.dim).child(r.old == null ? "" : String(r.old)))
			.child(div().w(numW).flex_none().text_right().text_color(t.dim).child(r.new == null ? "" : String(r.new)))
			.child(div().w(10).flex_none().text_color(r.kind === "+" ? t.ansi2 : r.kind === "-" ? t.ansi1 : t.dim).child(r.kind === " " ? "" : r.kind))
			.child(div().flex_1().min_w(0).truncate().text_color(r.kind === " " ? t.muted : t.foreground).child(r.text));
	};
	const slash = d?.path?.lastIndexOf("/") ?? -1;
	const head = v_flex()
		.px(pad)
		.pt(16)
		.pb(14)
		.gap(3)
		.child(
			h_flex()
				.items_baseline()
				.gap(14)
				.child(div().flex_1().min_w(0).text_size(15).text_color(t.foreground).truncate().child(d ? d.path.slice(slash + 1) : "No file selected"))
				.child(link(t, "diff-close", props()?.overlay ? "Close (Esc)" : "Close", () => closeDiff(v))),
		)
		.child(
			h_flex()
				.gap(14)
				.text_size(11)
				.text_color(t.dim)
				.child(div().truncate().child(d ? `${d.root.split("/").pop()}/${slash >= 0 ? d.path.slice(0, slash + 1) : ""}` : "Click a file in Changes on the right"))
				.when(Boolean(d) && !v.diffNote, (el) => el.child(div().flex_none().child(`+${add}  −${del}`)))
				.child(div().flex_1())
				.when(Boolean(d) && !v.sel, (el) => el.child(div().flex_none().child("Click a line, then another, to ask an agent about them")))
				.when(Boolean(d), (el) => el.child(link(t, "diff-reload", "Refresh", (_e, cx) => v.reloadDiff(cx)))),
		);
	const body =
		v.diffNote && !v.rows.length
			? div().flex_1().px(pad).text_size(12).text_color(t.dim).child(v.diffNote)
			: div()
					.id("diff-body")
					.flex_1()
					.min_h(0)
					.relative()
					.font_family(mono())
					.text_size(12)
					.child(
						div()
							.id("diff-frame")
							.size_full()
							.child(
								div()
									.w_full()
									.h_full()
									.child(v_virtual_list("atrium-diff-rows", v.rows.length, rowH, (i) => String(i), (range) => v.rows.slice(range.start, range.end).map((r, k) => row(r, range.start + k)))
										.size_full()
										.on_item_click((key, cx) => pick(key, cx))),
							),
					)
					.child(Scrollbar.vertical("atrium-diff-rows").viewport_from_layout().absolute().inset_0());
	return v_flex()
		.id("atrium-diff")
		.size_full()
		.bg(t.background)
		.child(head)
		.child(body)
		.when(Boolean(v.sel), (el) => el.child(askBar(v, t, pad)));
}

function askBar(v, t, pad) {
	const rows = selectedRows(v.rows, v.sel);
	const targets = askTargets(v);
	const to = targets.find((x) => x.address === v.askTo) ?? targets[0];
	const ready = rows.length > 0 && v.question.trim() && to;
	return v_flex()
		.px(pad)
		.pt(12)
		.pb(14)
		.gap(8)
		.border_t(1)
		.border_color(t.border)
		.child(
			h_flex()
				.gap(14)
				.items_baseline()
				.text_size(11)
				.text_color(t.dim)
				.child(div().flex_none().text_color(t.accent).child(`Lines ${lineSpan(rows) || "0"}`))
				.when(rows.length > ASK_MAX_LINES, (el) => el.child(div().child(`Only the first ${ASK_MAX_LINES} lines are sent`)))
				.child(div().flex_none().child("Ask"))
				.children(
					targets.slice(0, 6).map((x) =>
						div()
							.id(`ask-to-${x.address}`)
							.flex_none()
							.text_size(12)
							.text_color(x === to ? t.foreground : t.dim)
							.when(x === to, (el) => el.font_semibold())
							.cursor_pointer()
							.hover((s) => s.text_color(t.foreground))
							.on_click((_e, cx) => {
								v.askTo = x.address;
								cx.notify();
							})
							.child(x.label),
					),
				)
				.when(!targets.length, (el) => el.child(div().child("No agents running")))
				.child(div().flex_1())
				.child(link(t, "ask-cancel", "Cancel", (_e, cx) => {
					v.sel = null;
					cx.notify();
				})),
		)
		.child(
			h_flex()
				.gap(12)
				.items_center()
				.child(
					Input.new(v.ask)
						.flex_1()
						.h(34)
						.px(10)
						.rounded(6)
						.border_1()
						.border_color(t.input ?? t.border)
						.bg(t.background)
						.text_size(13)
						.text_color(t.foreground),
				)
				.child(link(t, "ask-send", "Send", (_e, cx) => sendAsk(v, cx), Boolean(ready))),
		);
}

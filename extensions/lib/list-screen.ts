/**
 * list-screen: a list to pick from, then what the picked entry opens, scrolled: one pi screen (ctx.ui.custom) for
 * /board and /agents (extensions/screens.ts). up/down move (or scroll), page up/down jump, enter opens, escape goes back
 * to the list, then closes. Keys come as named actions from pi's keybindings (tui.select.*), so they follow the
 * person's settings; the tests drive it with the same names. Lines are cut to the width given; no colors are kept in
 * state, the theme is applied while rendering.
 */
import { stripTerminalSequences, truncateToWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";

export interface Entry {
	/** The list line. */
	label: string;
	/** Dimmed after the label: a status, a stage. */
	hint?: string;
	/** What enter shows: text lines (control sequences are removed). Missing: enter does nothing. */
	open?: () => Promise<string[]> | string[];
}

export type Action = "up" | "down" | "pageUp" | "pageDown" | "confirm" | "cancel";

/** The parts of pi's theme this uses. */
export interface Paint {
	accent: (s: string) => string;
	dim: (s: string) => string;
	bold: (s: string) => string;
}

const PLAIN: Paint = { accent: (s) => s, dim: (s) => s, bold: (s) => s };

export class ListScreen {
	private index = 0;
	private top = 0;
	private detail: { title: string; lines: string[]; scroll: number } | undefined;
	private loading = false;

	private readonly title: string;
	private readonly entries: Entry[];
	private readonly done: () => void;
	private readonly requestRender: () => void;
	/** Rows the screen may use. */
	private readonly rows: () => number;
	private readonly paint: Paint;

	constructor(
		title: string,
		entries: Entry[],
		done: () => void,
		requestRender: () => void = () => {},
		rows: () => number = () => Math.max(10, (process.stdout.rows ?? 30) - 6),
		paint: Paint = PLAIN,
	) {
		this.title = title;
		this.entries = entries;
		this.done = done;
		this.requestRender = requestRender;
		this.rows = rows;
		this.paint = paint;
	}

	/** Whether an entry's content is shown (else the list). */
	get opened(): boolean {
		return this.detail !== undefined;
	}

	render(width: number): string[] {
		const rows = this.rows();
		const fit = (s: string) => truncateToWidth(s, width);
		if (this.detail) {
			const body = rows - 2;
			const wrapped = this.detail.lines.flatMap((l) => (l ? wrapTextWithAnsi(stripTerminalSequences(l), width) : [""]));
			const max = Math.max(0, wrapped.length - body);
			if (this.detail.scroll > max) this.detail.scroll = max;
			const shown = wrapped.slice(this.detail.scroll, this.detail.scroll + body);
			// where comes first: on a narrow screen the key hints are what is cut
			const where = wrapped.length > body ? `${this.detail.scroll + 1}-${this.detail.scroll + shown.length}/${wrapped.length}　` : "";
			return [fit(this.paint.bold(this.detail.title)), ...shown.map(fit), fit(this.paint.dim(`${where}↑↓ 捲動　PgUp/PgDn 翻頁　esc 回清單`))];
		}
		const body = rows - 2;
		if (this.index < this.top) this.top = this.index;
		if (this.index >= this.top + body) this.top = this.index - body + 1;
		const lines = [fit(this.paint.bold(this.title))];
		if (!this.entries.length) lines.push(this.paint.dim("（沒有東西）"));
		this.entries.slice(this.top, this.top + body).forEach((e, i) => {
			const at = this.top + i === this.index;
			const text = `${at ? "> " : "  "}${e.label}${e.hint ? ` ${this.paint.dim(e.hint)}` : ""}`;
			lines.push(fit(at ? this.paint.accent(text) : text));
		});
		lines.push(fit(this.paint.dim(this.loading ? "讀取中…" : "↑↓ 選擇　enter 打開　esc 關閉")));
		return lines;
	}

	async handle(action: Action | undefined): Promise<void> {
		if (!action) return;
		const page = Math.max(1, this.rows() - 3);
		if (this.detail) {
			if (action === "cancel") this.detail = undefined;
			else if (action === "up") this.detail.scroll = Math.max(0, this.detail.scroll - 1);
			else if (action === "down") this.detail.scroll++;
			else if (action === "pageUp") this.detail.scroll = Math.max(0, this.detail.scroll - page);
			else if (action === "pageDown") this.detail.scroll += page;
			else return;
			return this.requestRender();
		}
		const n = this.entries.length;
		if (action === "cancel") return this.done();
		if (action === "up" && n) this.index = (this.index - 1 + n) % n;
		else if (action === "down" && n) this.index = (this.index + 1) % n;
		else if (action === "pageUp") this.index = Math.max(0, this.index - page);
		else if (action === "pageDown") this.index = Math.max(0, Math.min(n - 1, this.index + page));
		else if (action === "confirm") {
			const e = this.entries[this.index];
			if (!e?.open || this.loading) return;
			this.loading = true;
			this.requestRender();
			let lines: string[];
			try {
				lines = await e.open();
			} catch (err) {
				lines = [`讀不到：${(err as Error).message}`];
			}
			this.loading = false;
			this.detail = { title: e.label, lines: lines.length ? lines : ["（空的）"], scroll: 0 };
		} else return;
		this.requestRender();
	}
}

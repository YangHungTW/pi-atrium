/**
 * pi-atrium's tool calls in the transcript, for every role (lib/tool-views.ts): the call reads as what it is about
 * ("agent_send → q-…：…", "verify_report 沒過，2/3 條成立"), the result shows its first lines, the whole when
 * expanded; verify_report shows ✓ / ✗ per item of the definition of done. Only pi-atrium's tools; a renderer the tool
 * defines itself is kept (next()). A renderer that throws falls back to pi's drawing.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { ATRIUM_TOOLS, callSummary, resultView } from "./lib/tool-views.ts";

export default function toolViews(pi: ExtensionAPI) {
	pi.registerToolRenderer((tool, next) => {
		const own = next();
		if (!ATRIUM_TOOLS.has(tool)) return own;
		return {
			...own,
			renderCall:
				own?.renderCall ??
				((args, theme) => {
					const about = callSummary(tool, (args ?? {}) as Record<string, unknown>);
					return new Text(`${theme.fg("toolTitle", theme.bold(tool))}${about ? ` ${theme.fg("muted", about)}` : ""}`, 0, 0);
				}),
			renderResult:
				own?.renderResult ??
				((result, { expanded, isPartial }, theme, context) => {
					if (isPartial) return new Text(theme.fg("dim", "…"), 0, 0);
					const text = result.content.map((c) => (c.type === "text" ? c.text : "")).join("\n");
					const v = resultView(tool, (context.args ?? {}) as Record<string, unknown>, text, context.isError, expanded);
					const more = v.hidden ? `\n${theme.fg("dim", `…還有 ${v.hidden} 行（${context.keyText("app.tools.expand") || "展開"}）`)}` : "";
					return new Text(`${v.lines.map((l) => theme.fg(v.tone, l)).join("\n")}${more}`, 0, 0);
				}),
		};
	});
}

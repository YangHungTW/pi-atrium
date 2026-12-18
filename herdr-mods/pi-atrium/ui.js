// Separation without boxes: hairlines. A group rule (the theme's border) between groups, a fainter item rule between
// the items of one list. Shared by the panel, the Changes list and the sidebar's agents.

import { div } from "gpui-kit";
import { v_flex } from "gpui-base";

// The text color, thinned: brighter than the theme's border, and it follows light and dark themes alike.
// A theme color is #rrggbb (#rgb is widened); one that is not hex falls back to the border.
function tint(t, alpha) {
	const c = String(t.foreground ?? "");
	const hex = /^#[0-9a-f]{6}$/i.test(c) ? c : /^#[0-9a-f]{3}$/i.test(c) ? `#${[...c.slice(1)].map((x) => x + x).join("")}` : null;
	return hex ? `${hex}${alpha}` : t.border;
}

/** A clear hairline: between groups. */
export const groupRule = (t) => div().h(1).w_full().flex_none().bg(tint(t, "55"));

/** A fainter hairline: between items of one list. */
export const itemRule = (t) => div().h(1).w_full().flex_none().bg(tint(t, "30"));

/** Items one under another, a faint rule between each two, `space` above and below each rule. */
export function separated(t, items, space = 12) {
	const out = [];
	items.forEach((it, i) => {
		if (i) out.push(div().py(space).flex_none().child(itemRule(t)));
		out.push(it);
	});
	return v_flex().children(out);
}

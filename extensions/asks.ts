/**
 * /asks: the person answers the agents' permission dialogs from the dispatcher's pane (lib/ask-relay.ts).
 *
 * A slash command only, and only in the dispatcher's session with the manager on (not engine mode, not
 * PI_ATRIUM_MANAGER=0): there is no tool for it, so no model, the dispatcher's included, can start it or
 * choose the answer. Without a UI it does nothing. `hc` runs through pi.exec, like every extension's.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { answerAsks } from "./lib/ask-relay.ts";
import { getRole } from "./lib/common.ts";
import { managerEnabled } from "./lib/config.ts";

export default function asks(pi: ExtensionAPI) {
	if (getRole() !== "dispatcher" || !managerEnabled()) return;
	pi.registerCommand("asks", {
		description: "Answer the agents' permission dialogs from here: each is shown, you approve, deny or skip",
		handler: async (_args, ctx) => {
			if (!ctx.hasUI) return;
			await answerAsks(ctx.ui, (args) => pi.exec("hc", args, { timeout: 30_000 }));
		},
	});
}

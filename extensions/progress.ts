/**
 * The dispatcher learns of progress without being woken for it (lib/progress.ts): when a turn starts anyway (the person
 * writes, or a report that needs the person arrives), the progress kept since the last turn goes in as a message the
 * model reads and the screen does not show. The dispatcher only: nothing is taken by another role.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { getRole } from "./lib/common.ts";
import { progressMessage, takeProgress } from "./lib/progress.ts";

export const PROGRESS_MESSAGE = "atrium-progress";

export default function progress(pi: ExtensionAPI) {
	if (getRole() !== "dispatcher") return;
	pi.on("before_agent_start", async () => {
		const entries = takeProgress();
		if (!entries.length) return undefined;
		return { message: { customType: PROGRESS_MESSAGE, content: progressMessage(entries), display: false } };
	});
}

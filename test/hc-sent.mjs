// hc sends are fire-and-forget (hcSend in extensions/lib/herdr.ts): the tool returns before hc has run, and on a
// busy Mac starting the fake hc can take many seconds (macOS checks a new program first). hcSend writes a `report`
// line to the ledger once hc has ended (or after its own 90 s), so the tests wait for that event, not a fixed time.
import { existsSync, readdirSync, readFileSync } from "node:fs";

const read = (f) => (existsSync(f) ? readFileSync(f, "utf8") : "");
const reports = (ledgerDir) =>
	existsSync(ledgerDir)
		? readdirSync(ledgerDir)
				.filter((f) => f.endsWith(".jsonl"))
				.flatMap((f) => read(`${ledgerDir}/${f}`).split("\n").filter(Boolean).map((l) => JSON.parse(l)))
				.filter((e) => e.type === "report")
		: [];

/**
 * Wait until the fake hc has logged `text` in hcLog, or hcSend has reported the send of a message with `text`
 * (then hc has ended, so whatever it logs is there). 100 s only if it hangs. Returns the log.
 */
export async function hcSent(ledgerDir, hcLog, text) {
	const reported = () => reports(ledgerDir).some((e) => `hc send ${e.to} ${e.text}`.includes(text));
	for (const end = Date.now() + 100_000; !read(hcLog).includes(text) && !reported() && Date.now() < end; ) await new Promise((r) => setTimeout(r, 50));
	return read(hcLog);
}

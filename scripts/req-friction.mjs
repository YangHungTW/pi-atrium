#!/usr/bin/env node
// What a requirement cost the person and the clock, from this machine's records (extensions/lib/friction.ts):
//   node --experimental-strip-types scripts/req-friction.mjs <project>/<requirement id> [--replay] [--budget N]
// --replay: read each interruption again with today's rules, to see which would still be asked.
// Reads ~/.pi/atrium-state (events.jsonl, flow/events.jsonl) and ~/.pi/ledger, or the folders PI_ATRIUM_STATE and
// PI_ATRIUM_LEDGER name. Writes nothing.
const args = process.argv.slice(2);
const target = args.find((a) => !a.startsWith("--"));
const m = /^([^/]+)\/(.+)$/.exec(target ?? "");
if (!m) {
	console.error("用法：node --experimental-strip-types scripts/req-friction.mjs <專案>/<需求 id> [--replay] [--budget N]");
	process.exit(2);
}
const at = args.indexOf("--budget");
const budget = at >= 0 ? Number(args[at + 1]) : 3;
if (!Number.isInteger(budget) || budget < 0) {
	console.error("--budget 要是 0 以上的整數");
	process.exit(2);
}
const { frictionReport, readRecords } = await import("../extensions/lib/friction.ts");
const { events, flow, ledger } = readRecords();
console.log(frictionReport(m[1], m[2], events, flow, ledger, { replay: args.includes("--replay"), budget }));

// Waiting for the machine before an agent is started (extensions/lib/load.ts): off by default; with a limit,
// the start waits while the load per CPU is above it, at most maxWaitMinutes, then starts anyway. Never refuses.
import "./no-real-remote.mjs"; // first: git and pi sessions kept to the test folders and local remotes
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const TMP = process.env.PIKIT_TEST_TMP ?? mkdtempSync(join(tmpdir(), "pi-atrium-load-"));
const T = `${TMP}/load`;
rmSync(T, { recursive: true, force: true });
mkdirSync(T, { recursive: true });
for (const k of Object.keys(process.env)) if (k.startsWith("PI_ATRIUM_")) delete process.env[k];

let failures = 0;
const check = (name, cond, extra = "") => {
	console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : `  ${extra}`}`);
	if (!cond) failures++;
};
const show = (x) => JSON.stringify(x);
const { waitForLoad, loadNote, loadPerCpu, POLL_MS } = await import("../extensions/lib/load.ts");
const { loadConfig, ENV_VARS } = await import("../extensions/lib/config.ts");

/** A machine whose load per CPU is the next of `loads` at each look (the last one from then on), with a clock the sleeps move. */
function machine(loads) {
	let t = 0;
	let looks = 0;
	const sleeps = [];
	return {
		deps: { load: () => loads[Math.min(looks++, loads.length - 1)], sleep: async (ms) => (sleeps.push(ms), (t += ms), undefined), now: () => t },
		sleeps,
		looks: () => looks,
	};
}
const ON = { maxPerCpu: 2, maxWaitMinutes: 5 };

let m = machine([9]);
check("off (maxPerCpu null): never waits, never even looks", show(await waitForLoad({ maxPerCpu: null, maxWaitMinutes: 5 }, m.deps)) === show({ waitedMs: 0, stillBusy: false }) && m.looks() === 0);
m = machine([1.5]);
check("below the limit: starts at once", show(await waitForLoad(ON, m.deps)) === show({ waitedMs: 0, load: 1.5, stillBusy: false }) && m.sleeps.length === 0);
m = machine([2]);
check("at the limit: not above it, starts at once", (await waitForLoad(ON, m.deps)).waitedMs === 0);
m = machine([3, 2.5, 1.9]);
let w = await waitForLoad(ON, m.deps);
check("above the limit: looks again every 15 seconds and starts once it is below", show(w) === show({ waitedMs: 2 * POLL_MS, load: 1.9, stillBusy: false }) && show(m.sleeps) === show([POLL_MS, POLL_MS]), show(w));
check("the note after such a wait says how long", loadNote(w) === "（機器負載高，等了 30 秒才啟動。）", loadNote(w));
m = machine([4]);
w = await waitForLoad(ON, m.deps);
check("still busy at maxWaitMinutes: stops waiting there and says so (the agent is started anyway)", w.waitedMs === 5 * 60_000 && w.stillBusy && w.load === 4 && m.sleeps.length === 20, show(w));
check("the note then says it started anyway and may be slow", loadNote(w).includes("等了 5 分鐘還是沒降下來") && loadNote(w).includes("每顆 CPU 4.0") && loadNote(w).includes("已經照常啟動"), loadNote(w));
m = machine([4]);
w = await waitForLoad({ maxPerCpu: 2, maxWaitMinutes: 1 }, { ...m.deps, sleep: async (ms) => m.deps.sleep(ms + 7000) });
check("never waits past the limit by more than one look", w.waitedMs <= 60_000 + POLL_MS + 7000 && w.stillBusy, show(w));
m = machine([undefined]);
check("no load average on this system: never waits", show(await waitForLoad(ON, m.deps)) === show({ waitedMs: 0, stillBusy: false }));
const aborted = new AbortController();
aborted.abort();
m = machine([4]);
check("an aborted call does not wait", (await waitForLoad(ON, { ...m.deps, signal: aborted.signal })).waitedMs === 0 && m.sleeps.length === 0);
check("no wait: no note", loadNote({ waitedMs: 0, stillBusy: false }) === "");
const real = loadPerCpu();
check("the real load per CPU: a number above 0, or none on a system without one", real === undefined || (typeof real === "number" && real > 0), String(real));

// settings
const cfg = (content, env = {}) => {
	const file = `${T}/cfg-${Math.random().toString(36).slice(2)}.json`;
	if (content !== undefined) writeFileSync(file, JSON.stringify(content));
	return loadConfig({ PI_ATRIUM_CONFIG: file, ...env });
};
check("settings: off by default, 5 minutes", cfg(undefined).config.load.maxPerCpu === null && cfg(undefined).config.load.maxWaitMinutes === 5);
const f = cfg({ load: { maxPerCpu: 1.5, maxWaitMinutes: 3 } });
check("settings: from the file", f.config.load.maxPerCpu === 1.5 && f.config.load.maxWaitMinutes === 3 && !f.error, show(f));
const e = cfg({ load: { maxPerCpu: 1.5 } }, { PI_ATRIUM_LOAD_MAX_PER_CPU: "none", PI_ATRIUM_LOAD_MAX_WAIT_MINUTES: "9" });
check("settings: the environment wins (none: off)", e.config.load.maxPerCpu === null && e.config.load.maxWaitMinutes === 9 && !e.error && ENV_VARS["load.maxPerCpu"] === "PI_ATRIUM_LOAD_MAX_PER_CPU", show(e));
check("settings: a number from the environment", cfg(undefined, { PI_ATRIUM_LOAD_MAX_PER_CPU: "2.5" }).config.load.maxPerCpu === 2.5);
check("settings: wrong values are errors", !!cfg({ load: { maxPerCpu: 0 } }).error?.includes("load.maxPerCpu") && !!cfg({ load: { maxWaitMinutes: 0 } }).error?.includes("load.maxWaitMinutes") && !!cfg({ load: { x: 1 } }).error?.includes("不認得") && !!cfg(undefined, { PI_ATRIUM_LOAD_MAX_PER_CPU: "high" }).error?.includes("PI_ATRIUM_LOAD_MAX_PER_CPU") && !!cfg(undefined, { PI_ATRIUM_LOAD_MAX_WAIT_MINUTES: "0" }).error?.includes("PI_ATRIUM_LOAD_MAX_WAIT_MINUTES"));

// the start tools wait before reaching the agent, and say so
const src = readFileSync(new URL("../extensions/dispatch.ts", import.meta.url), "utf8");
check("worker_start, reviewer_start and verifier_start wait before the agent is reached, log it and add the note to every answer", src.indexOf("await waitForLoad(config().load") > 0 && src.indexOf("await waitForLoad(config().load") < src.indexOf("const got = await reach({ name, cwd: at") && src.includes('type: "load-wait"') && (src.match(/\$\{busy\}`\);/g) ?? []).length === 3);

process.exit(failures ? 1 : 0);

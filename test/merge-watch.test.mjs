// The merge watch (extensions/lib/merge-watch.ts): the dispatcher's round finds requirements sitting on a merge wait
// whose PR the platform says is merged, finishes the stage (and the requirement when nothing is left), marks the PR
// merged so it no longer waits on the person, tells the owner, and never asks anything.
import "./no-real-remote.mjs";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const TMP = process.env.PIKIT_TEST_TMP ?? mkdtempSync(join(tmpdir(), "pi-atrium-merge-watch-"));
const T = `${TMP}/merge-watch`;
rmSync(T, { recursive: true, force: true });
mkdirSync(`${T}/state`, { recursive: true });
for (const k of Object.keys(process.env)) if (k.startsWith("PI_ATRIUM_")) delete process.env[k];
delete process.env.HC_TERMINAL_ID;
Object.assign(process.env, {
	PI_ATRIUM_STATE: `${T}/state`,
	PI_ATRIUM_BOARD: `${T}/board`,
	PI_ATRIUM_LEDGER: `${T}/ledger`,
	PI_ATRIUM_CONFIG: `${T}/atrium.json`,
	PI_ATRIUM_EVENTS: `${T}/events.jsonl`,
	PI_ATRIUM_ROLE: "dispatcher",
	PI_ATRIUM_MERGE_CHECK_MS: "0",
});
const { awaitingPrs, listReqs, readReq, writeReq } = await import("../extensions/lib/board-store.ts");
const { defaultFlow, pointTo } = await import("../extensions/lib/flow.ts");
const { mergeCheckEveryMs, resetMergeWatch, watchMerges } = await import("../extensions/lib/merge-watch.ts");

let failures = 0;
function check(name, cond, extra = "") {
	if (!cond) failures++;
	console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : `  ${extra}`}`);
}
const show = (x) => JSON.stringify(x);
const tick = () => new Promise((r) => setTimeout(r, 20));
const AT = "2026-12-14T10:00:00.000Z";
const FLOW = defaultFlow([{ name: "staging", base: "staging" }, { name: "prod", base: "main" }]);
const pr = (n) => ({ url: `https://github.com/acme/shop/pull/${n}`, base: "main", opened: AT, lines: 10, files: 1 });

/** A requirement on the default flow with the given stages done, written to the board. */
function onFlow(id, done, over = {}) {
	const r = {
		id, project: "shop", projectPath: "/p/shop", title: `T ${id}`, status: "in_pr", branch: `req/${id}`, created: AT, updated: AT,
		prs: { staging: pr(1), prod: pr(2) }, verified: { staging: AT }, history: [{ ts: AT, status: "planning", note: "開始", by: "owner" }],
		stages: Object.fromEntries(done.map((s) => [s, { at: AT, by: "owner" }])), ...over,
	};
	pointTo(r, FLOW);
	writeReq(r);
	return r;
}

let state = "OPEN";
const asked = [];
const sent = [];
let flowError;
const deps = {
	exec: async (cmd, args) => {
		if (cmd === "hc" && args[0] === "send") sent.push({ to: args[1], text: args[2] });
		return { code: 0, stdout: "", stderr: "" };
	},
	flowOf: async (r) => (flowError ? { error: flowError } : { stages: FLOW, dir: r.projectPath, provider: undefined }),
	prState: async (_dir, _p, url) => {
		asked.push(url);
		return typeof state === "string" ? { state } : state;
	},
};
const round = async () => {
	const out = await watchMerges(listReqs(), deps);
	await tick();
	return out;
};

// 1. the default: every 5 minutes; tests set 0
check("check interval: PI_ATRIUM_MERGE_CHECK_MS", mergeCheckEveryMs() === 0);

// 2. only requirements on a merge wait are looked at --------------------------------------------
onFlow("wip", ["staging-pr"], { prs: { staging: pr(1) }, verified: {} }); // at staging-verify
onFlow("prod", ["staging-pr", "staging-verify", "prod-pr"]); // at prod-merged
onFlow("task", ["staging-pr", "staging-verify", "prod-pr"], { type: "task" });
onFlow("gone", ["staging-pr", "staging-verify", "prod-pr"], { status: "killed" });
check("before: the prod PR shows as waiting on the person", awaitingPrs(listReqs()).some((a) => a.id === "prod" && a.env === "prod"), show(awaitingPrs(listReqs())));

let out = await round();
check("open PR: nothing said, nothing changed", out === "" && readReq("shop", "prod").stage?.id === "prod-merged", out);
check("only the merge wait's PR is asked about", show(asked) === show([pr(2).url]), show(asked));

// 3. merged: the stage and the requirement finish -------------------------------------------------
state = "MERGED";
asked.length = 0;
out = await round();
const done = readReq("shop", "prod");
check("merged: the requirement is done", done.status === "done", done.status);
check("merged: the stage is done, by the dispatcher", done.stages?.["prod-merged"]?.by === "dispatcher" && /自動偵測/.test(done.stages["prod-merged"].note), show(done.stages));
check("merged: the PR is marked merged", typeof done.prs.prod.merged === "string" && !done.prs.staging.merged, show(done.prs));
check("merged: history says what happened", done.history.some((h) => h.status === "done" && h.by === "dispatcher" && /自動偵測/.test(h.note)), show(done.history));
check("merged: no longer waiting on the person", !awaitingPrs(listReqs()).some((a) => a.id === "prod"), show(awaitingPrs(listReqs())));
check("merged: the dispatcher hears it", /\[shop\] prod「T prod」/.test(out) && /需求完成了/.test(out), out);
check("merged: the owner is told to clean up", sent.some((m) => m.to === "owner-shop" && /自動標記完成/.test(m.text) && /req\/prod/.test(m.text)), show(sent));
const ledger = readFileSync(`${T}/ledger/${new Date().toISOString().slice(0, 7)}.jsonl`, "utf8");
check("merged: ledger has the stage and the requirement", /"type":"stage".*"merge-watch"/.test(ledger) && /"type":"req".*"status":"done".*"merge-watch"/.test(ledger));
asked.length = 0;
await round();
check("done: not asked about again", asked.length === 0, show(asked));

// 4. a requirement that waited on it is released ----------------------------------------------------
resetMergeWatch();
onFlow("first", ["staging-pr", "staging-verify", "prod-pr"]);
writeReq({ ...onFlow("after", ["staging-pr"], { prs: { staging: pr(1) }, verified: {} }), status: "blocked", blocked: { reason: "dependency", waitsOn: "first" } });
sent.length = 0;
out = await round();
check("released: the waiting requirement's owner is told", sent.some((m) => m.to === "owner-shop" && /after/.test(m.text) && /可以繼續/.test(m.text)), show(sent));

// a blocked requirement on the merge wait is someone's decision: left alone, merged or not
resetMergeWatch();
writeReq({ ...onFlow("held", ["staging-pr", "staging-verify", "prod-pr"]), status: "blocked", blocked: { reason: "decision" } });
await round();
check("blocked: left alone even when merged", readReq("shop", "held").status === "blocked" && !readReq("shop", "held").stages?.["prod-merged"], show(readReq("shop", "held").stages));

// 5. stages left after the merge: only the stage finishes ------------------------------------------
const HOOKED = [...FLOW, { id: "deploy", type: "hook", run: "make deploy" }];
const hooked = { ...deps, flowOf: async (r) => ({ stages: HOOKED, dir: r.projectPath }) };
const r5 = { ...onFlow("hooked", []), stages: { "staging-pr": { at: AT, by: "o" }, "staging-verify": { at: AT, by: "o" }, "prod-pr": { at: AT, by: "o" } } };
pointTo(r5, HOOKED);
writeReq(r5);
sent.length = 0;
out = await watchMerges(listReqs(), hooked);
await tick();
const h = readReq("shop", "hooked");
check("stage left: still open, pointing at it", h.status === "in_pr" && h.stage?.id === "deploy", show(h.stage));
check("stage left: owner told to go on", sent.some((m) => m.to === "owner-shop" && /stage_done/.test(m.text)), show(sent));
check("stage left: the dispatcher hears the next stage", /下一個關卡/.test(out), out);

// 6. what is left alone ------------------------------------------------------------------------------
resetMergeWatch();
onFlow("closed", ["staging-pr", "staging-verify", "prod-pr"]);
state = "CLOSED";
out = await round();
check("closed unmerged: the dispatcher is told, the requirement stays", /被關掉了，沒有 merge/.test(out) && readReq("shop", "closed").status === "in_pr", out);
check("closed unmerged: told once", (await round()) === "");

resetMergeWatch();
state = { error: "gh: not logged in" };
onFlow("noauth", ["staging-pr", "staging-verify", "prod-pr"]);
out = await round();
check("platform error: nothing said, nothing changed, logged", out === "" && readReq("shop", "noauth").status === "in_pr" && /merge-watch-error/.test(readFileSync(`${T}/ledger/${new Date().toISOString().slice(0, 7)}.jsonl`, "utf8")), out);

resetMergeWatch();
state = "MERGED";
flowError = "flow not approved";
asked.length = 0;
out = await round();
check("unapproved flow: the platform is not even asked", out === "" && asked.length === 0 && readReq("shop", "noauth").status === "in_pr", show(asked));
flowError = undefined;

// the flow changed under it (req_realign's case): left alone
resetMergeWatch();
const drifted = onFlow("drifted", ["staging-pr", "staging-verify", "prod-pr"]);
drifted.flow = [{ id: "old-pr", kind: "pr", name: "old" }, { id: "prod-merged", kind: "wait", name: "merged" }];
writeReq(drifted);
asked.length = 0;
await round();
check("flow changed under it: left alone, even with the PR merged", state === "MERGED" && readReq("shop", "drifted").status === "in_pr", show(readReq("shop", "drifted").stage));

// throttling: once per interval per requirement
resetMergeWatch();
process.env.PI_ATRIUM_MERGE_CHECK_MS = "600000";
state = "OPEN";
onFlow("slow", ["staging-pr", "staging-verify", "prod-pr"]);
asked.length = 0;
await round();
const first = asked.length;
await round();
check("throttled: a second round within the interval asks nothing", first > 0 && asked.length === first, `${first} ${asked.length}`);

console.log(failures ? `\n${failures} failed` : "\nall passed");
process.exit(failures ? 1 : 0);

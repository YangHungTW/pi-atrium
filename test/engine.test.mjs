// Engine interface: bin/pi-atrium engine info / status / board / req get / events, checked against
// docs/engine.schema.json, and /status sharing lib/engine.ts.
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, chmodSync, cpSync, existsSync, linkSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { statSync } from "node:fs";
import { dirname, join } from "node:path";
import { execReady } from "./exec-ready.mjs";

const HOME = process.env.PIKIT_TEST_HOME;
const TMP = process.env.PIKIT_TEST_TMP;
const T = `${TMP}/engine`;
const BOARD = `${T}/board`;
const REPO = new URL("..", import.meta.url).pathname;

rmSync(T, { recursive: true, force: true });
mkdirSync(T, { recursive: true });
writeFileSync(`${T}/atrium.env`, "# empty: defaults\n");
for (const k of Object.keys(process.env)) if (k.startsWith("PI_ATRIUM_")) delete process.env[k];
Object.assign(process.env, {
	HOME,
	PI_ATRIUM_BOARD: BOARD,
	PI_ATRIUM_CONFIG: `${T}/atrium.json`,
	PI_ATRIUM_ENV: `${T}/atrium.env`, // an office's own: it must exist (missing: config_missing, below)
	PI_ATRIUM_LEDGER: `${T}/ledger`,
	PI_ATRIUM_EVENTS: `${T}/events.jsonl`,
});

let failures = 0;
const check = (name, cond, extra = "") => {
	console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : `  ${extra}`}`);
	if (!cond) failures++;
};
const show = (x) => JSON.stringify(x);
const readdirSafe = (d) => {
	try {
		return readdirSync(d);
	} catch {
		return [];
	}
};

// --- a small JSON Schema (2020-12) checker for the keywords docs/engine.schema.json uses ---------
const SCHEMA = JSON.parse(readFileSync(join(REPO, "docs/engine.schema.json"), "utf8"));
const KNOWN = new Set([
	"$schema", "$id", "$defs", "$ref", "title", "description", "type", "const", "enum", "required", "properties",
	"additionalProperties", "items", "minItems", "uniqueItems", "minimum", "pattern", "format", "oneOf", "anyOf", "allOf", "if", "then",
	"not",
]);
const unknownKeywords = [];
(function walk(s, at) {
	if (!s || typeof s !== "object" || Array.isArray(s)) return;
	for (const [k, v] of Object.entries(s)) {
		if (!KNOWN.has(k)) unknownKeywords.push(`${at}/${k}`);
		if (k === "properties" || k === "$defs") for (const [n, sub] of Object.entries(v)) walk(sub, `${at}/${k}/${n}`);
		else if (["oneOf", "anyOf", "allOf"].includes(k)) v.forEach((sub, i) => walk(sub, `${at}/${k}/${i}`));
		else if (["items", "additionalProperties", "if", "then", "not"].includes(k)) walk(v, `${at}/${k}`);
	}
})(SCHEMA, "#");
check("schema: the checker understands every keyword it uses", unknownKeywords.length === 0, unknownKeywords.join(", "));

const typeOf = (v) => (v === null ? "null" : Array.isArray(v) ? "array" : Number.isInteger(v) ? "integer" : typeof v);
/** Errors of value v against schema s (empty: valid). */
function validate(v, s, at = "$") {
	if (s.$ref) return validate(v, SCHEMA.$defs[s.$ref.replace("#/$defs/", "")], at);
	const errs = [];
	const types = s.type === undefined ? undefined : [s.type].flat();
	if (types && !types.some((t) => t === typeOf(v) || (t === "number" && typeOf(v) === "integer"))) return [`${at}: ${typeOf(v)}, want ${types.join("|")}`];
	if ("const" in s && v !== s.const) errs.push(`${at}: ${show(v)} != ${show(s.const)}`);
	if (s.enum && !s.enum.includes(v)) errs.push(`${at}: ${show(v)} not in ${show(s.enum)}`);
	if (typeof v === "string") {
		if (s.pattern && !new RegExp(s.pattern, "u").test(v)) errs.push(`${at}: ${show(v)} !~ ${s.pattern}`);
		if (s.format === "date-time" && !(/^\d{4}-\d{2}-\d{2}T/.test(v) && !Number.isNaN(Date.parse(v)))) errs.push(`${at}: not a date-time ${show(v)}`);
	}
	if (typeof v === "number" && s.minimum !== undefined && v < s.minimum) errs.push(`${at}: ${v} < ${s.minimum}`);
	if (Array.isArray(v)) {
		if (s.minItems !== undefined && v.length < s.minItems) errs.push(`${at}: fewer than ${s.minItems} items`);
		if (s.uniqueItems && new Set(v.map(show)).size !== v.length) errs.push(`${at}: items not unique`);
		if (s.items) v.forEach((x, i) => errs.push(...validate(x, s.items, `${at}[${i}]`)));
	}
	if (v && typeof v === "object" && !Array.isArray(v)) {
		for (const k of s.required ?? []) if (!(k in v)) errs.push(`${at}: missing ${k}`);
		for (const [k, x] of Object.entries(v)) {
			if (s.properties?.[k]) errs.push(...validate(x, s.properties[k], `${at}.${k}`));
			else if (s.additionalProperties && typeof s.additionalProperties === "object") errs.push(...validate(x, s.additionalProperties, `${at}.${k}`));
		}
	}
	if (s.allOf) for (const sub of s.allOf) errs.push(...validate(v, sub, at));
	if (s.anyOf && !s.anyOf.some((sub) => validate(v, sub, at).length === 0)) errs.push(`${at}: matches none of anyOf`);
	if (s.oneOf && s.oneOf.filter((sub) => validate(v, sub, at).length === 0).length !== 1) errs.push(`${at}: does not match exactly one of oneOf`);
	if (s.if && validate(v, s.if, at).length === 0 && s.then) errs.push(...validate(v, s.then, at));
	if (s.not && validate(v, s.not, at).length === 0) errs.push(`${at}: matches what it must not`);
	return errs;
}
const valid = (v, def) => validate(v, { $ref: `#/$defs/${def}` });
check("checker: catches a wrong output", valid({ protocol: 1, generatedAt: "x", requirements: [] }, "boardOutput").length > 0);
check("checker: catches a missing field", valid({ protocol: 1, engine: "x", version: "1", protocols: [1] }, "engineInfoOutput").some((e) => e.includes("capabilities")));

// --- the schema file itself against the JSON Schema 2020-12 meta-schema (TypeBox, not the checker above) ---
const { Check, Meta } = await import("typebox/schema");
const META = Meta["https://json-schema.org/draft/2020-12/schema"];
const ID_PATTERN = META.allOf.find((m) => m.$id.endsWith("/meta/core")).properties.$id.pattern;
check("schema: $id has no fragment (2020-12 core meta-schema pattern)", ID_PATTERN === "^[^#]*#?$" && new RegExp(ID_PATTERN).test(SCHEMA.$id), `${SCHEMA.$id} !~ ${ID_PATTERN}`);
check("schema: the file passes the 2020-12 meta-schema", Check(META, SCHEMA));
check("meta-schema check: refuses an $id with a fragment", !Check(META, { ...SCHEMA, $id: `${SCHEMA.$id}#protocol-1` }));
/** A second, independent opinion on outputs: TypeBox's own 2020-12 checker. */
const tbValid = (v, def) => Check({ $defs: SCHEMA.$defs, $ref: `#/$defs/${def}` }, v);
check("TypeBox checker: refuses a wrong output", !tbValid({ protocol: 1, generatedAt: "x" }, "boardOutput") && !tbValid({ protocol: 1, ts: "2026-12-08T00:00:00Z", type: "x" }, "event"));

// --- a board with one of everything --------------------------------------------------------------
const day = (d) => `2026-12-0${d}T10:00:00.000Z`;
function req(project, id, fields) {
	const r = {
		id, project, projectPath: `/p/${project}`, title: `T ${id}`, status: "implementing", branch: `req/${id}`,
		owner: `owner-${project}`, created: day(1), updated: day(2), prs: {}, verified: {},
		history: [{ ts: day(1), status: "planning", note: "開始", by: "owner" }],
		...fields,
	};
	mkdirSync(`${BOARD}/${project}`, { recursive: true });
	writeFileSync(`${BOARD}/${project}/${id}.json`, JSON.stringify(r, null, 2));
	return r;
}
const spec = { kind: "feature", goal: "做出購物車", guardrails: [], done: ["能結帳"], checks: ["test -f cart.rb"], constraints: [] };
const pr = (n) => ({ url: `https://github.com/acme/shop/pull/${n}`, base: "staging", opened: day(3), lines: 10, files: 2, commit: "abc123" });
req("shop", "cart-two-prs", {
	status: "in_pr", worktree: "/w/cart", spec, prs: { staging: pr(1), prod: pr(2) }, verified: {},
	evidence: { at: day(3), commit: "abc123", dir: "/w/cart", gate: true, reqChecks: { passed: 1, total: 1 } },
	stage: { id: "staging-verify", name: "驗證 staging", type: "verify", who: "person" }, stages: { "staging-pr": { at: day(3), by: "owner", note: "pr" } },
});
req("shop", "half-verified", { status: "in_pr", spec, prs: { staging: pr(3), prod: pr(4) }, verified: { staging: day(4) } });
req("shop", "plan-wait", {
	status: "plan_review", spec, stage: { id: "approve-1", name: "計畫", type: "approve", who: "person" },
	flow: [{ id: "approve-1", kind: "approve", name: "計畫" }, { id: "implement-2", kind: "implement", name: "實作" }, { id: "prod-pr", kind: "pr", name: "開 prod PR" }],
});
req("shop", "stuck-one", { status: "blocked", history: [{ ts: day(2), status: "blocked", note: "PR 太大，要拆", by: "owner" }] });
req("shop", "exp-late", { spec: { ...spec, kind: "experiment", metric: "點擊率 > 2%", scope: "5%", killBy: "2026-11-01" } });
req("shop", "gone-killed", { status: "killed", prs: { staging: pr(5) }, killed: { at: day(5), reason: "沒達標" } });
req("_tasks", "20261207-report", { type: "task", status: "delivered", worktree: "/home/pi-tasks/20261207-report", owner: "assistant-1" });
const allDone = { at: day(4), by: "owner" };
req("blog", "post-old", { status: "done", rework: 2, stages: { "staging-pr": allDone, "staging-verify": allDone, "prod-pr": allDone, "prod-merged": allDone } });

// --- the CLI -------------------------------------------------------------------------------------
function cli(...args) {
	const r = spawnSync(join(REPO, "bin/pi-atrium"), args, { encoding: "utf8", env: process.env });
	let json;
	let err;
	try {
		json = r.stdout.trim() ? JSON.parse(r.stdout) : undefined;
	} catch {}
	try {
		err = r.stderr.trim() ? JSON.parse(r.stderr) : undefined;
	} catch {}
	return { code: r.status, stdout: r.stdout, stderr: r.stderr, json, err };
}

const info = cli("engine", "info");
const pkg = JSON.parse(readFileSync(join(REPO, "package.json"), "utf8"));
check("engine info: exit 0, schema", info.code === 0 && valid(info.json, "engineInfoOutput").length === 0, info.stderr + show(valid(info.json, "engineInfoOutput")));
check(
	"engine info: engine, version, protocol 1, capabilities",
	info.json?.engine === "pi-atrium" && info.json.version === pkg.version && info.json.protocol === 1 && show(info.json.protocols) === "[1]" && show(info.json.capabilities) === show(["status", "board", "req", "events"]),
	info.stdout,
);
check("output is exactly one JSON line", info.stdout.endsWith("}\n") && info.stdout.trim().split("\n").length === 1, show(info.stdout));
const { STAGE_TYPES } = await import("../extensions/lib/flow.ts");
const head = spawnSync("git", ["-C", REPO, "rev-parse", "HEAD"], { encoding: "utf8" }).stdout.trim();
check("engine info: commit from git in a checkout", info.json?.commit === head && /^[0-9a-f]{40}$/.test(head), `${info.json?.commit} vs ${head}`);
check("engine info: stageKinds are STAGE_TYPES", show(info.json?.stageKinds) === show(STAGE_TYPES), show(info.json?.stageKinds));
check("engine info: TypeBox agrees", tbValid(info.json, "engineInfoOutput"));
{
	const doc = readFileSync(join(REPO, "docs/engine-protocol.md"), "utf8");
	const example = JSON.parse(doc.split("### `engine info`")[1].split("```json")[1].split("```")[0]);
	check(
		"engine-protocol.md's engine info example: the same fields in the same order as the output, valid, fingerprint and fingerprintProblem as an unpaired office gives them",
		show(Object.keys(example)) === show(Object.keys(info.json)) && valid(example, "engineInfoOutput").length === 0 && example.fingerprint === info.json.fingerprint && example.fingerprintProblem === info.json.fingerprintProblem,
		show({ doc: Object.keys(example), out: Object.keys(info.json ?? {}) }),
	);
}
const FAKE_PI = `${T}/fake-pi`;
writeFileSync(FAKE_PI, `#!/bin/sh\nif [ "$1" = "--version" ]; then echo "pi 9.8.7"; exit 0; fi\necho "$@" >> ${T}/fake-pi.args\n`);
chmodSync(FAKE_PI, 0o755);
await execReady(FAKE_PI);
const withPi = (bin) => spawnSync(join(REPO, "bin/pi-atrium"), ["engine", "info"], { encoding: "utf8", env: { ...process.env, PI_ATRIUM_PI_BIN: bin } });
check("engine info: pi.version from PI_ATRIUM_PI_BIN", JSON.parse(withPi(FAKE_PI).stdout).pi.version === "9.8.7", withPi(FAKE_PI).stdout);
check("engine info: pi.version null when there is no pi", JSON.parse(withPi(`${T}/no-such-pi`).stdout).pi.version === null);
// installed by install.sh (test/run.sh did, into the test HOME): the copy has no .git, install.sh wrote COMMIT
const installed = spawnSync(`${HOME}/.pi/atrium/bin/pi-atrium`, ["engine", "info"], { encoding: "utf8", env: process.env });
check(
	"engine info: commit from COMMIT when installed",
	JSON.parse(installed.stdout || "{}").commit === readFileSync(`${HOME}/.pi/atrium/COMMIT`, "utf8").trim() && JSON.parse(installed.stdout).commit === head,
	installed.stdout + installed.stderr,
);
// a plain copy (no .git of its own) inside another repo: install.sh must not write that repo's commit
const OUTER = `${T}/outer-repo`;
const COPY_HOME = `${T}/copy-home`;
mkdirSync(`${COPY_HOME}/shim`, { recursive: true });
cpSync(`${HOME}/shim/pi`, `${COPY_HOME}/shim/pi`, { verbatimSymlinks: true });
spawnSync("sh", ["-c", "git init -q -b main && git -c user.name=t -c user.email=t@t commit -q --allow-empty -m outer"], { cwd: (mkdirSync(OUTER, { recursive: true }), OUTER) });
// what install.sh copies (the test folders live inside the repo, so entry by entry)
for (const f of readdirSync(REPO)) {
	if (!["node_modules", ".git", "test"].includes(f) && !f.startsWith(".test-work-")) cpSync(join(REPO, f), `${OUTER}/pi-atrium/${f}`, { recursive: true });
}
const copyInstall = spawnSync("bash", ["./install.sh", "--yes", "--skip-herdr"], {
	cwd: `${OUTER}/pi-atrium`,
	encoding: "utf8",
	env: {
		...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("PI_ATRIUM_"))),
		HOME: COPY_HOME, PATH: `${COPY_HOME}/shim:${process.env.PATH}`,
		PI_ATRIUM_PROVIDER: "amazon-bedrock", AWS_PROFILE: "test", AWS_REGION: "us-east-1", PI_OWNER_MODEL: "test-owner", PI_WORKER_MODEL: "test-worker", PI_ATRIUM_PROJECTS_ROOT: `${T}/copy-projects`,
	},
});
const outerHead = spawnSync("git", ["-C", `${OUTER}/pi-atrium`, "rev-parse", "HEAD"], { encoding: "utf8" }).stdout.trim();
check(
	"install.sh: a copy without its own .git (inside another repo) writes no COMMIT",
	copyInstall.status === 0 && /^[0-9a-f]{40}$/.test(outerHead) && existsSync(`${COPY_HOME}/.pi/atrium/bin/pi-atrium`) && !existsSync(`${COPY_HOME}/.pi/atrium/COMMIT`),
	`${copyInstall.status} ${outerHead} ${copyInstall.stderr}${copyInstall.stdout.slice(-400)}`,
);

// PI_ATRIUM_ENV names a file that is not there: never fall back to ~/.pi's settings
const missingEnv = spawnSync(join(REPO, "bin/pi-atrium"), ["engine", "info"], { encoding: "utf8", env: { ...process.env, PI_ATRIUM_ENV: `${T}/gone.env` } });
const missingErr = (() => {
	try {
		return JSON.parse(missingEnv.stderr);
	} catch {
		return undefined;
	}
})();
check(
	"PI_ATRIUM_ENV missing: engine exits non-zero, stderr JSON config_missing, nothing on stdout",
	missingEnv.status !== 0 && missingErr?.error?.kind === "config_missing" && missingErr.error.message.includes("gone.env") && missingEnv.stdout === "" && valid(missingErr, "error").length === 0,
	`${missingEnv.status} ${missingEnv.stderr}`,
);
const owner = (env) => spawnSync(join(REPO, "bin/pi-owner"), ["hello"], { encoding: "utf8", env: { ...process.env, PI_ATRIUM_PI_BIN: FAKE_PI, ...env } });
const ownerMissing = owner({ PI_ATRIUM_ENV: `${T}/gone.env` });
check(
	"PI_ATRIUM_ENV missing: the launcher stops too, config_missing, pi never started",
	ownerMissing.status !== 0 && JSON.parse(ownerMissing.stderr || "{}").error?.kind === "config_missing" && !existsSync(`${T}/fake-pi.args`),
	`${ownerMissing.status} ${ownerMissing.stderr}`,
);

// launchers: PI_ATRIUM_PI_BIN, and sessions under PI_ATRIUM_DATA
const LAUNCH_DATA = `${T}/launch-data`;
const launched = owner({ PI_ATRIUM_DATA: LAUNCH_DATA });
const launchArgs = existsSync(`${T}/fake-pi.args`) ? readFileSync(`${T}/fake-pi.args`, "utf8").trim() : "";
check("launcher: PI_ATRIUM_DATA adds --session-dir <data>/sessions", launched.status === 0 && launchArgs === `--session-dir ${LAUNCH_DATA}/sessions hello`, `${launched.status} ${launchArgs} ${launched.stderr}`);
rmSync(`${T}/fake-pi.args`, { force: true });
const plain = owner({ PI_ATRIUM_DATA: "" });
check("launcher: no PI_ATRIUM_DATA, no --session-dir", plain.status === 0 && readFileSync(`${T}/fake-pi.args`, "utf8").trim() === "hello", readFileSync(`${T}/fake-pi.args`, "utf8"));

const st = cli("status");
const stErrs = valid(st.json, "statusOutput");
check("status: exit 0, schema", st.code === 0 && stErrs.length === 0, st.stderr + show(stErrs));
check("status: TypeBox agrees", tbValid(st.json, "statusOutput"));
check("status: eventsSeq 0 before any event", st.json?.eventsSeq === 0, `${st.json?.eventsSeq}`);
check(
	"status: awaiting items say why they wait (verify), the requirement kind (reqKind) and the title",
	st.json?.awaiting.items.length === 3 &&
		st.json.awaiting.items.every((i) => i.kind === "verify" && i.reqKind === "requirement" && i.title === `T ${i.id}` && !("askId" in i) && !("choices" in i)),
	show(st.json?.awaiting.items),
);
check(
	"schema: awaiting kind is open (other reasons allowed), a question has its ask's fields and no env or url, reqKind required for verify",
	valid({ project: "shop", id: "add-cart", kind: "question", title: "要用哪個方案？", askId: "ask-1", choices: [{ id: "a", label: "A", default: true }], confirmKind: "choice", question: { title: "要用哪個方案？" }, allowNote: false, askedAt: day(1) }, "awaitingItem").length === 0 &&
		valid({ project: "shop", id: "add-cart", kind: "question", reqKind: "task", title: "要用哪個方案？", env: "", url: "", askId: "ask-1", choices: [{ id: "a", label: "A", default: true }] }, "awaitingItem").length > 0 &&
		valid({ project: "shop", id: "add-cart", kind: "something-new", reqKind: "requirement", title: "t", env: "staging", url: "u" }, "awaitingItem").length === 0 &&
		valid({ project: "shop", id: "add-cart", kind: "verify", title: "t", env: "staging", url: "u" }, "awaitingItem").some((e) => e.includes("reqKind")) &&
		valid({ project: "shop", id: "add-cart", kind: 3, reqKind: "requirement", title: "t", env: "staging", url: "u" }, "awaitingItem").length > 0,
	show(valid({ project: "shop", id: "add-cart", kind: "question", reqKind: "task", title: "t", env: "", url: "" }, "awaitingItem")),
);
check("engine status: the same as status", show({ ...cli("engine", "status").json, generatedAt: 0 }) === show({ ...cli("status").json, generatedAt: 0 }));
check("status: awaiting counts PRs (2 + 1), with each PR", st.json?.awaiting.count === 3 && st.json.awaiting.items.map((i) => `${i.id} ${i.env}`).sort().join(",") === "cart-two-prs prod,cart-two-prs staging,half-verified prod", show(st.json?.awaiting));
check("status: no limit by default", st.json?.awaiting.limit === null, show(st.json?.awaiting));
check(
	"status: attention kinds in order",
	show(st.json?.attention.map((a) => a.kind)) === show(["verify", "overdue_experiment", "accept", "approve", "blocked"]),
	show(st.json?.attention.map((a) => a.kind)),
);
const verify = st.json?.attention.find((a) => a.kind === "verify");
check("status: verify items carry env and url", verify?.items.find((i) => i.id === "cart-two-prs")?.detail === "staging https://github.com/acme/shop/pull/1、prod https://github.com/acme/shop/pull/2", show(verify));
check("status: open requirements only", st.json?.requirements.length === 6 && st.json.requirements.every((r) => r.open), show(st.json?.requirements.map((r) => r.id)));
// blocked reasons (test/blocked.test.mjs has the rest): the new fields are there, optional, and checked by the schema
const stuckOne = st.json?.requirements.find((r) => r.id === "stuck-one");
check(
	"status: a blocked requirement with no reason on file is a decision that needs the person, labelled as before; the others have no blocked field, and there is no onHold",
	show(stuckOne?.blocked) === show({ reason: "decision", needsPerson: true }) && stuckOne.statusLabel === "卡住，需要你決定" &&
		st.json.requirements.filter((r) => r.id !== "stuck-one").every((r) => !("blocked" in r)) && !("onHold" in st.json),
	show([stuckOne?.blocked, st.json?.onHold]),
);
{
	const { blocked: _b, ...old } = stuckOne ?? {};
	const held = { project: "shop", id: "part-two", title: "t", detail: "等 part-one（實作中）", waitsOn: "part-one", waitsOnStatus: "implementing" };
	const { onHold: _h, ...oldStatus } = st.json ?? {};
	const ev = { protocol: 1, seq: 1, ts: day(1), type: "req.status", project: "shop", id: "part-two", from: "implementing", to: "blocked", note: "n" };
	check(
		"schema: blocked, onHold and the req.status reason are optional (an output without them is valid), and wrong ones are refused (both checkers)",
		[valid, (v, d) => (tbValid(v, d) ? [] : ["invalid"])].every(
			(ok) =>
				ok(old, "requirement").length === 0 && ok(oldStatus, "statusOutput").length === 0 && ok(ev, "event").length === 0 &&
				ok({ ...old, blocked: { reason: "dependency", needsPerson: false, waitsOn: "part-one", waitsOnStatus: "implementing" } }, "requirement").length === 0 &&
				ok({ ...old, blocked: { reason: "permission", needsPerson: true, terminal: "w-part-two" } }, "requirement").length === 0 &&
				ok({ ...oldStatus, onHold: [held] }, "statusOutput").length === 0 && ok({ ...ev, reason: "dependency", waitsOn: "part-one" }, "event").length === 0 &&
				ok({ ...old, blocked: { reason: "dependency" } }, "requirement").length > 0 && ok({ ...old, blocked: { reason: 1, needsPerson: true } }, "requirement").length > 0 &&
				ok({ ...old, blocked: { reason: "dependency", needsPerson: false, waitsOnStatus: "waiting" } }, "requirement").length > 0 &&
				ok({ ...oldStatus, onHold: [{ ...held, waitsOnStatus: undefined }] }, "statusOutput").length > 0 && ok({ ...ev, reason: 3 }, "event").length > 0 && ok({ ...ev, waitsOn: "X" }, "event").length > 0,
		),
	);
}
const stAll = cli("status", "--all");
check("status --all: closed ones in requirements, not in awaiting", stAll.json?.requirements.length === 8 && stAll.json.awaiting.count === 3 && valid(stAll.json, "statusOutput").length === 0, show(stAll.json?.awaiting));

process.env.PI_ATRIUM_MAX_AWAITING = "4";
check("status: a limit the person set is reported", cli("status").json?.awaiting.limit === 4);
delete process.env.PI_ATRIUM_MAX_AWAITING;

const { awaitingPrs, listReqs } = await import("../extensions/lib/board-store.ts");
check("status.awaiting.count equals the reminder's count (w2)", st.json?.awaiting.count === awaitingPrs(listReqs()).length, `${st.json?.awaiting.count} vs ${awaitingPrs(listReqs()).length}`);

const bd = cli("board");
check("board: exit 0, schema", bd.code === 0 && valid(bd.json, "boardOutput").length === 0, bd.stderr + show(valid(bd.json, "boardOutput")));
check("board: newest first", bd.json?.requirements.map((r) => r.updated).join() === [...bd.json.requirements.map((r) => r.updated)].sort().reverse().join());
const shop = cli("board", "--project", "shop", "--all");
check("board --project shop --all: that project, closed too", shop.json?.requirements.length === 6 && shop.json.requirements.every((r) => r.project === "shop"), show(shop.json?.requirements.map((r) => r.id)));
const none = cli("board", "--project", "nothing-here");
check("board --project with no requirements: empty list, not an error", none.code === 0 && show(none.json?.requirements) === "[]", none.stdout + none.stderr);

const rg = cli("req", "get", "shop/cart-two-prs");
check("req get: exit 0, schema", rg.code === 0 && valid(rg.json, "reqGetOutput").length === 0, rg.stderr + show(valid(rg.json, "reqGetOutput")));
const r1 = rg.json?.requirement;
check(
	"req get: normalized requirement",
	r1?.kind === "requirement" && r1.statusLabel === "PR 階段" && r1.open && show(r1.awaiting) === show(["staging", "prod"]) && r1.stage?.who === "person" && r1.stagesDone["staging-pr"]?.by === "owner" && r1.rework === 0 && r1.killed === null,
	show(r1),
);
check("req get: internal fields left out (evidence.dir)", r1 && !("dir" in r1.evidence) && r1.evidence.reqChecks.passed === 1, show(r1?.evidence));
check("req get: history", show(rg.json?.history) === show([{ ts: day(1), status: "planning", note: "開始", by: "owner" }]), show(rg.json?.history));
check(
	"req get: stages from the project's flow when the requirement has none of its own (index, total)",
	show(r1?.stages.map((s) => `${s.index} ${s.kind} ${s.id}`)) === show(["0 pr staging-pr", "1 verify staging-verify", "2 pr prod-pr", "3 wait prod-merged"]) && r1.index === 1 && r1.total === 4,
	show(r1 && { stages: r1.stages, index: r1.index, total: r1.total }),
);
const pw = cli("engine", "req", "get", "shop/plan-wait").json?.requirement;
check(
	"engine req get: stages from the requirement's own flow",
	show(pw?.stages) === show([{ id: "approve-1", kind: "approve", name: "計畫", index: 0 }, { id: "implement-2", kind: "implement", name: "實作", index: 1 }, { id: "prod-pr", kind: "pr", name: "開 prod PR", index: 2 }]) && pw.index === 0 && pw.total === 3,
	show(pw),
);
const done = cli("req", "get", "blog/post-old").json?.requirement;
check("req get: every stage done -> index equals total", done?.total === 4 && done.index === 4, show(done && [done.index, done.total]));
// an older requirement (no flow of its own) whose project flow changed since: its stage is gone from the flow
// (on the board only for this check, so the counts above and below stay as they are)
req("blog", "flow-changed", { stage: { id: "implement-2", name: "實作", type: "implement", who: "owner" } });
const moved = cli("engine", "req", "get", "blog/flow-changed");
rmSync(`${BOARD}/blog/flow-changed.json`);
check(
	"req get: current stage no longer in the (changed) project flow -> index null, total > 0, schema",
	moved.code === 0 && valid(moved.json, "reqGetOutput").length === 0 && moved.json.requirement.stage?.id === "implement-2" && moved.json.requirement.index === null && moved.json.requirement.total === 4 && !moved.json.requirement.stages.some((s) => s.id === "implement-2"),
	show(moved.json?.requirement && { stage: moved.json.requirement.stage, index: moved.json.requirement.index, total: moved.json.requirement.total, stages: moved.json.requirement.stages.map((s) => s.id) }),
);
const fresh = cli("req", "get", "shop/stuck-one").json?.requirement;
check("req get: not pointed at a stage yet -> the first stage not done", fresh?.index === 0 && fresh.total === 4, show(fresh && [fresh.index, fresh.total]));

// PI_ATRIUM_DATA: one office's data, nothing in ~/.pi
const OFFICE_HOME = `${T}/office-home`;
const OFFICE = `${T}/office-data`;
mkdirSync(OFFICE_HOME, { recursive: true });
mkdirSync(OFFICE, { recursive: true });
const officeEnv = {
	...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("PI_ATRIUM_"))),
	HOME: OFFICE_HOME,
	PI_ATRIUM_DATA: OFFICE,
	PI_ATRIUM_ENV: `${T}/atrium.env`,
};
const seed = spawnSync(
	process.execPath,
	["--experimental-strip-types", "--no-warnings", "--input-type=module", "-e", `const { writeReq } = await import(${show(join(REPO, "extensions/lib/board-store.ts"))});
writeReq({ id: "office-req", project: "shop", projectPath: "/p/shop", title: "辦公室的需求", status: "planning", branch: "req/office-req", created: "2026-12-08T00:00:00.000Z", updated: "2026-12-08T00:00:00.000Z", prs: {}, verified: {}, history: [] });`],
	{ encoding: "utf8", env: officeEnv },
);
const officeStatus = spawnSync(join(REPO, "bin/pi-atrium"), ["engine", "status"], { encoding: "utf8", env: officeEnv });
const filesUnder = (d) => (existsSync(d) ? readdirSync(d, { recursive: true }).map(String) : []);
check(
	"PI_ATRIUM_DATA: engine status reads that office's board and events",
	seed.status === 0 && officeStatus.status === 0 && JSON.parse(officeStatus.stdout).requirements.some((r) => r.id === "office-req") && JSON.parse(officeStatus.stdout).eventsSeq === 1,
	seed.stderr + officeStatus.stdout + officeStatus.stderr,
);
check(
	"PI_ATRIUM_DATA: the files are under it, nothing in ~/.pi",
	filesUnder(OFFICE).includes("board/shop/office-req.json") && filesUnder(OFFICE).includes("atrium-state/events.jsonl") && !existsSync(`${OFFICE_HOME}/.pi`) && filesUnder(OFFICE_HOME).length === 0,
	show({ data: filesUnder(OFFICE), home: filesUnder(OFFICE_HOME) }),
);
const before = filesUnder(OFFICE).sort().join();
spawnSync(join(REPO, "bin/pi-atrium"), ["engine", "status"], { encoding: "utf8", env: { ...officeEnv, PI_ATRIUM_DATA: `${T}/office-empty` } });
check("PI_ATRIUM_DATA: engine status on an empty office writes nothing anywhere", !existsSync(`${T}/office-empty`) && !existsSync(`${OFFICE_HOME}/.pi`) && filesUnder(OFFICE).sort().join() === before);
check("board: every requirement has stages, index and total", bd.json?.requirements.every((r) => Array.isArray(r.stages) && "index" in r && typeof r.total === "number"));
const task = cli("req", "get", "_tasks/20261207-report");
check("req get: a task has no flow (stages [], index null, total 0)", show(task.json?.requirement.stages) === "[]" && task.json.requirement.index === null && task.json.requirement.total === 0);
check("req get: tasks are kind task, missing fields null", task.json?.requirement.kind === "task" && task.json.requirement.spec === null && task.json.requirement.stage === null && valid(task.json, "reqGetOutput").length === 0, show(task.json));

// --- errors --------------------------------------------------------------------------------------
const errorCases = [
	[["req", "get", "shop/no-such-req"], "not_found", 3],
	[["req", "get", "no-slash"], "usage", 2],
	[["req", "get", "../etc/passwd"], "usage", 2],
	[["req", "show", "shop/cart-two-prs"], "usage", 2],
	[["board", "--project", "../x"], "usage", 2],
	[["board", "--project"], "usage", 2],
	[["status", "--verbose"], "usage", 2],
	[["status", "extra"], "usage", 2],
	[["engine", "info", "--all"], "usage", 2],
	[["nonsense"], "usage", 2],
	[[], "usage", 2],
	[["status", "--protocol", "2"], "protocol", 4],
	[["events", "--since", "yesterday-ish"], "usage", 2],
	[["events", "extra"], "usage", 2],
	[["events", "--all"], "usage", 2],
	[["status", "--follow"], "usage", 2],
	[["board", "--since", "2026-12-01"], "usage", 2],
	[["events", "--since-seq", "-1"], "usage", 2],
	[["events", "--since-seq", "abc"], "usage", 2],
	[["events", "--since-seq", "1", "--since", "2026-12-01"], "usage", 2],
	[["status", "--since-seq", "1"], "usage", 2],
	[["dispatch", "--project", "shop"], "unauthorized", 7], // implemented (S4b b7): the token first, and this office is not paired
	[["report"], "unsupported", 5], // not implemented (S5)
	// the token before anything else (S4b f1): with none, even flags this protocol does not know are unauthorized
	[["answer", "x", "--bogus"], "unauthorized", 7],
	[["answer", "x", "--reason", "r", "--expect", "e".repeat(64)], "unauthorized", 7],
	[["dispatch", "--project", "shop", "--key", "k-0000-0001", "--choice", "a"], "unauthorized", 7],
	[["decide", "kill", "shop/x", "--policy", "auto"], "unauthorized", 7],
	[["--protocol", "1", "answer", "x", "--bogus"], "unauthorized", 7],
	[["decide", "verify", "shop/cart-two-prs"], "unauthorized", 7], // implemented (S4b b6): the token first, and this office is not paired
];
for (const [args, kind, code] of errorCases) {
	const r = cli(...args);
	check(
		`error: ${args.join(" ") || "(nothing)"} -> ${kind}, exit ${code}, JSON on stderr, nothing on stdout`,
		r.code === code && r.stdout === "" && r.err?.protocol === 1 && r.err.error?.kind === kind && typeof r.err.error.message === "string" && r.err.error.message.length > 0 && valid(r.err, "error").length === 0,
		`exit ${r.code} stdout=${show(r.stdout)} stderr=${show(r.stderr)}`,
	);
}
check("--protocol 1 is accepted", cli("status", "--protocol", "1").code === 0);

// --- /status shares lib/engine.ts ---------------------------------------------------------------
const engine = await import("../extensions/lib/engine.ts");
const { renderAttention } = await import("../extensions/board.ts");
const text = renderAttention(listReqs());
check("/status text comes from the engine's status", text === engine.renderAttention(engine.engineStatus(listReqs())), text);
check("/status: first line is the CLI's awaiting count", text.split("\n")[0] === `等你驗證：${st.json?.awaiting.count}`, text.split("\n")[0]);
check("/status: one line per attention item", text.includes("■ 等你驗證的 PR（2）") && text.includes("[shop] stuck-one　T stuck-one：PR 太大，要拆") && text.includes("  • 20261207-report　T 20261207-report：/home/pi-tasks/20261207-report/RESULT.md"), text);
const boardSrc = readFileSync(join(REPO, "extensions/board.ts"), "utf8");
check("board.ts keeps no attention logic of its own", boardSrc.includes('from "./lib/engine.ts"') && !boardSrc.includes("已過殺掉日期的實驗"), "board.ts still builds attention itself");

// --- events: every status, stage and PR change makes exactly its events -----------------------
const { writeReq, readReq } = await import("../extensions/lib/board-store.ts");
const events = (...args) => {
	const r = cli("events", ...args);
	return { ...r, list: r.stdout.split("\n").filter(Boolean).map((l) => JSON.parse(l)) };
};
const brief = (e) => [e.type, e.project, e.id, e.from, e.to, e.env, e.count].filter((x) => x !== undefined).join(" ");
let seen = 0;
/** Change the requirement, write it, and return the events that write added. */
function step(change) {
	const r = readReq("evt", "evt-one");
	change(r);
	writeReq(r);
	const all = events().list;
	const added = all.slice(seen);
	seen = all.length;
	return added;
}
check("events: none before any write", events().code === 0 && events().list.length === 0, events().stdout + events().stderr);
writeReq({
	id: "evt-one", project: "evt", projectPath: "/p/evt", title: "事件", status: "planning", branch: "req/evt-one",
	created: day(1), updated: day(1), prs: {}, verified: {}, history: [{ ts: day(1), status: "planning", note: "開始", by: "owner" }],
});
const base = awaitingPrs(listReqs()).length; // the fake board above already has PRs waiting
const created = events().list;
seen = created.length;
const steps = [
	["create", created, ["req.created evt evt-one"]],
	[
		"status change",
		step((r) => {
			r.status = "implementing";
			r.history.push({ ts: day(2), status: "implementing", note: "開工", by: "owner" });
		}),
		["req.status evt evt-one planning implementing"],
	],
	["stage change", step((r) => (r.stage = { id: "gate", name: "閘門", type: "gate", who: "owner" })), ["req.stage evt evt-one"]],
	["nothing the protocol tracks (evidence)", step((r) => (r.evidence = { at: day(2), commit: "c", dir: "/w", gate: true })), []],
	["same stage again", step((r) => (r.updated = day(3))), []],
	[
		"PR opened (status, PR, waiting count)",
		step((r) => {
			r.status = "in_pr";
			r.history.push({ ts: day(3), status: "in_pr", note: "staging PR", by: "owner" });
			r.prs.staging = pr(10);
		}),
		["req.status evt evt-one implementing in_pr", "pr.opened evt evt-one staging", `awaiting.changed ${base + 1}`],
	],
	["PR verified", step((r) => (r.verified.staging = day(4))), ["pr.verified evt evt-one staging", `awaiting.changed ${base}`]],
	["second PR", step((r) => (r.prs.prod = pr(11))), ["pr.opened evt evt-one prod", `awaiting.changed ${base + 1}`]],
	[
		"killed with a PR open",
		step((r) => {
			r.status = "killed";
			r.stage = undefined;
			r.history.push({ ts: day(5), status: "killed", note: "不要了", by: "dispatcher" });
		}),
		["req.status evt evt-one in_pr killed", "req.stage evt evt-one", `awaiting.changed ${base}`],
	],
];
for (const [name, got, want] of steps) check(`events: ${name} -> exactly ${want.length}`, show(got.map(brief)) === show(want), show(got));
const allEvents = events().list;
const badEvents = allEvents.flatMap((e) => valid(e, "event"));
check("events: every line passes the schema", allEvents.length === 13 && badEvents.length === 0, show(badEvents));
check("events: TypeBox agrees", allEvents.every((e) => tbValid(e, "event")));
const stageEv = allEvents.find((e) => e.type === "req.stage");
check("events: req.stage carries the stage, null when it ends", stageEv?.stage?.id === "gate" && allEvents.at(-2).stage === null, show(allEvents.filter((e) => e.type === "req.stage")));
check("events: req.status carries the note", allEvents.find((e) => e.to === "killed")?.note === "不要了");
check("events: one write is one timestamp", new Set(allEvents.slice(-3).map((e) => e.ts)).size === 1, show(allEvents.slice(-3).map((e) => e.ts)));
check("events: no ledger fields", allEvents.every((e) => !("role" in e) && !("hc" in e) && !("event" in e) && e.protocol === 1));
check("events: count matches status.awaiting.count", allEvents.at(-1).count === cli("status").json?.awaiting.count, `${allEvents.at(-1).count}`);

// --- seq: the resume cursor --------------------------------------------------------------------
const EVENTS = `${T}/events.jsonl`;
const fileLines = (f) => readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
check("seq: 1, 2, 3 ... with no gap", show(allEvents.map((e) => e.seq)) === show(allEvents.map((_, i) => i + 1)), show(allEvents.map((e) => e.seq)));
check("seq: is the line number in events.jsonl", fileLines(EVENTS).every((e, i) => e.seq === i + 1) && fileLines(EVENTS).length === allEvents.length);
check("status.eventsSeq is the last seq", cli("status").json?.eventsSeq === allEvents.at(-1).seq, `${cli("status").json?.eventsSeq}`);
check("--since-seq: only the events after it", show(events("--since-seq", "10").list.map((e) => e.seq)) === show([11, 12, 13]), events("--since-seq", "10").stdout);
check("--since-seq past the end: nothing, exit 0", events("--since-seq", "99").code === 0 && events("--since-seq", "99").list.length === 0);
check("events are no longer written to the ledger", !readdirSafe(`${T}/ledger`).some((f) => readFileSync(`${T}/ledger/${f}`, "utf8").includes('"event"')));

/** Run a snippet in its own node process (a separate pi process, as far as the files know). */
function proc(file, code) {
	const child = spawn(process.execPath, ["--experimental-strip-types", "--no-warnings", "--input-type=module", "-e", `import { appendEvents } from ${show(join(REPO, "extensions/lib/events.ts"))};\n${code}`], {
		env: { ...process.env, PI_ATRIUM_EVENTS: file },
		stdio: ["ignore", "ignore", "pipe"],
	});
	let err = "";
	child.stderr.on("data", (d) => (err += d));
	return new Promise((resolve) => child.on("exit", (code) => resolve({ code, err })));
}
const eventsOf = (file, ...args) => {
	const r = spawnSync(join(REPO, "bin/pi-atrium"), ["events", ...args], { encoding: "utf8", env: { ...process.env, PI_ATRIUM_EVENTS: file } });
	return { code: r.status, stderr: r.stderr, list: r.stdout.split("\n").filter(Boolean).map((l) => JSON.parse(l)) };
};

// two processes write in the same millisecond: --since <ts> loses the second, --since-seq does not
const SAME = `${T}/same-ms.jsonl`;
const MS = "2026-12-08T09:00:00.123Z";
await proc(SAME, `appendEvents([{ type: "req.created", project: "shop", id: "aaa-one", title: "A", kind: "requirement" }], new Date(${show(MS)}));`);
const resumeAt = eventsOf(SAME).list.at(-1);
await proc(SAME, `appendEvents([{ type: "req.created", project: "blog", id: "bbb-two", title: "B", kind: "requirement" }], new Date(${show(MS)}));`);
const bySeq = eventsOf(SAME, "--since-seq", String(resumeAt.seq));
check("same millisecond: --since-seq gets the other process's event", bySeq.code === 0 && show(bySeq.list.map((e) => `${e.seq} ${e.id} ${e.ts}`)) === show([`2 bbb-two ${MS}`]), show(bySeq));
check("same millisecond: --since <ts> misses it (why the docs say resume with seq)", eventsOf(SAME, "--since", resumeAt.ts).list.length === 0);
check("same millisecond: both events, seq 1 and 2", show(eventsOf(SAME).list.map((e) => e.seq)) === show([1, 2]));

// many processes at once: seq unique, consecutive, the line number
const RACE = `${T}/race.jsonl`;
const WRITERS = 6;
const ROUNDS = 40;
const runs = await Promise.all(
	Array.from({ length: WRITERS }, (_, w) =>
		proc(RACE, `for (let i = 0; i < ${ROUNDS}; i++) appendEvents(Array.from({ length: 1 + (i % 3) }, (_, k) => ({ type: "req.status", project: "race", id: "race-${w}", from: null, to: "planning", note: \`\${i}.\${k}\` })));`),
	),
);
const perWriter = Array.from({ length: ROUNDS }, (_, i) => 1 + (i % 3)).reduce((a, b) => a + b, 0);
const race = fileLines(RACE);
check("concurrent writers: all of them finished", runs.every((r) => r.code === 0), show(runs));
check("concurrent writers: every event written once", race.length === WRITERS * perWriter, `${race.length} vs ${WRITERS * perWriter}`);
check("concurrent writers: seq unique and consecutive, equal to the line number", race.every((e, i) => e.seq === i + 1), show(race.map((e) => e.seq).filter((s, i) => s !== i + 1).slice(0, 10)));
check(
	"concurrent writers: each process's events stay in its own order",
	Array.from({ length: WRITERS }, (_, w) => race.filter((e) => e.id === `race-${w}`).map((e) => e.note)).every(
		(notes) => show(notes) === show(Array.from({ length: ROUNDS }, (_, i) => Array.from({ length: 1 + (i % 3) }, (_, k) => `${i}.${k}`)).flat()),
	),
);
check("concurrent writers: no lock file left behind", !readdirSafe(T).includes("race.jsonl.lock"));
check("concurrent writers: every line passes the schema", eventsOf(RACE).list.every((e) => valid(e, "event").length === 0));

// a long note still fits in one line under 4 KB
const LONG = `${T}/long.jsonl`;
await proc(LONG, `appendEvents([{ type: "req.status", project: "shop", id: "aaa-one", from: "planning", to: "blocked", note: "很長".repeat(5000) }]);`);
const longLine = readFileSync(LONG, "utf8");
check("long note: the line is shortened under 4 KB and still parses", Buffer.byteLength(longLine) < 4096 && JSON.parse(longLine).note.endsWith("…"), `${Buffer.byteLength(longLine)}`);

// --follow, then reconnecting with the last seq: nothing lost, nothing twice
const FOLLOW = `${T}/follow.jsonl`;
function follow(...args) {
	const child = spawn(join(REPO, "bin/pi-atrium"), ["events", ...args, "--follow"], { env: { ...process.env, PI_ATRIUM_EVENTS: FOLLOW } });
	const f = { out: "", exited: new Promise((resolve) => child.on("exit", (code) => resolve(code))), child };
	child.stdout.on("data", (d) => (f.out += d));
	f.list = () => f.out.split("\n").filter(Boolean).map((l) => JSON.parse(l));
	let ended = false;
	f.exited.then(() => (ended = true));
	/** Until it has printed n events or ended (no fixed time: on a busy Mac starting it can take long; 120 s only if it hangs). */
	f.waitFor = async (n) => {
		for (const end = Date.now() + 120_000; f.list().length < n && !ended && Date.now() < end; ) await new Promise((r) => setTimeout(r, 100));
		return f.list();
	};
	return f;
}
const ev = (n) => `appendEvents([{ type: "pr.opened", project: "shop", id: "aaa-one", env: "e${n}", url: "https://x/${n}" }]);`;
await proc(FOLLOW, ev(1));
const f1 = follow("--since-seq", "0");
const first = await f1.waitFor(1);
await proc(FOLLOW, ev(2));
const both = await f1.waitFor(2);
check("--follow: what is there, then what comes", show(both.map((e) => e.env)) === show(["e1", "e2"]) && first.length >= 1, f1.out);
f1.child.kill("SIGTERM");
check("--follow: SIGTERM ends it with exit 0", (await f1.exited) === 0);
const last = both.at(-1).seq;
await proc(FOLLOW, ev(3)); // written while nobody follows
await proc(FOLLOW, ev(4));
const f2 = follow("--since-seq", String(last));
const resumed = await f2.waitFor(2);
await new Promise((r) => setTimeout(r, 500));
check("--follow resumed from the last seq: the missed events, once", show(f2.list().map((e) => `${e.seq} ${e.env}`)) === show(["3 e3", "4 e4"]), f2.out);
const half = `${JSON.stringify({ seq: 5, ts: new Date().toISOString(), type: "pr.verified", project: "shop", id: "aaa-one", env: "e4" })}\n`;
appendFileSync(FOLLOW, half.slice(0, 30)); // a line still being written
await new Promise((r) => setTimeout(r, 600));
check("--follow: a half-written line waits", f2.list().length === 2, f2.out);
appendFileSync(FOLLOW, half.slice(30));
await proc(FOLLOW, ev(6));
const all6 = await f2.waitFor(4);
check("--follow: the finished line once, then the next seq", show(all6.map((e) => e.seq)) === show([3, 4, 5, 6]), f2.out);
check("--follow output passes the schema", all6.every((e) => valid(e, "event").length === 0) && resumed.length === 2);
f2.child.kill("SIGTERM");
await f2.exited;

// --- engine pair: atrium's token, kept as its sha256 only (S4b b3) --------------------------------------------
{
	const DATA = `${T}/pair-data`;
	rmSync(DATA, { recursive: true, force: true });
	const AUTH = `${DATA}/engine-auth`;
	// everything of this office under DATA (the ledger too), so the grep below covers it all
	const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== "PI_ATRIUM_LEDGER")), PI_ATRIUM_DATA: DATA };
	const pairCli = (input, ...args) => {
		const r = spawnSync(join(REPO, "bin/pi-atrium"), ["engine", "pair", ...args], { encoding: "utf8", env, input });
		let json;
		let err;
		try {
			json = r.stdout.trim() ? JSON.parse(r.stdout) : undefined;
		} catch {}
		try {
			err = r.stderr.trim() ? JSON.parse(r.stderr) : undefined;
		} catch {}
		return { code: r.status, stdout: r.stdout, json, err };
	};
	const unauthorized = (r) => r.code === 7 && r.stdout === "" && r.err?.error?.kind === "unauthorized" && valid(r.err, "error").length === 0;
	const token = (n) => createHash("sha256").update(`token-${n}`).digest("hex"); // 64 hex, as the hub makes
	const [A, B, C] = [token(1), token(2), token(3)];
	const infoPaired = () => JSON.parse(spawnSync(join(REPO, "bin/pi-atrium"), ["engine", "info"], { encoding: "utf8", env }).stdout);

	const fp = (t) => createHash("sha256").update(t).digest("hex").slice(0, 8);
	const before = infoPaired();
	check("engine info before pairing: paired false, schema; no write subcommand in capabilities", before.paired === false && valid(before, "engineInfoOutput").length === 0 && show(before.capabilities) === show(["status", "board", "req", "events"]), show(before));
	check("engine info before pairing: fingerprint null, fingerprintProblem null", before.fingerprint === null && before.fingerprintProblem === null && tbValid(before, "engineInfoOutput"), show(before));
	const argvToken = pairCli("", A);
	check("engine pair with the token in argv: unauthorized, exit 7, nothing stored", unauthorized(argvToken) && !existsSync(`${AUTH}/token.sha256`), show(argvToken));
	const envToken = spawnSync(join(REPO, "bin/pi-atrium"), ["engine", "pair"], { encoding: "utf8", env: { ...env, PI_ATRIUM_ENGINE_TOKEN: A }, input: "" });
	check("engine pair with the token in the environment: unauthorized, exit 7", envToken.status === 7 && JSON.parse(envToken.stderr).error.kind === "unauthorized" && !existsSync(`${AUTH}/token.sha256`), envToken.stderr);
	const noToken = pairCli("");
	check("engine pair without a token on stdin: unauthorized, exit 7, nothing stored", unauthorized(noToken) && !existsSync(`${AUTH}/token.sha256`), show(noToken));
	const badToken = pairCli("not-a-token\n");
	check("engine pair with a token that is not 64 hex: usage, exit 2, nothing stored", badToken.code === 2 && badToken.err?.error?.kind === "usage" && !existsSync(`${AUTH}/token.sha256`), show(badToken));
	const first = pairCli(`${A}\n`);
	check("engine pair the first time: exit 0, paired, the token's fingerprint (8 hex)", first.code === 0 && first.json?.paired === true && first.json.fingerprint === createHash("sha256").update(A).digest("hex").slice(0, 8), show(first));
	check("engine info after pairing: paired true, the write subcommands listed (S4b b6, b7)", infoPaired().paired === true && show(infoPaired().capabilities) === show(["status", "board", "req", "events", "answer", "decide", "dispatch"]), show(infoPaired()));
	const afterPair = infoPaired();
	check(
		"engine info after pairing: fingerprint = sha256(token)'s first 8 hex = engine pair's = the hash file's first 8; no problem; schema (both checkers)",
		afterPair.fingerprint === fp(A) && afterPair.fingerprint === first.json.fingerprint && afterPair.fingerprint === readFileSync(`${AUTH}/token.sha256`, "utf8").slice(0, 8) &&
			afterPair.fingerprintProblem === null && valid(afterPair, "engineInfoOutput").length === 0 && tbValid(afterPair, "engineInfoOutput"),
		show(afterPair),
	);
	check(
		"engineInfoOutput: refuses a fingerprint that is not 8 lowercase hex, or without fingerprint / fingerprintProblem",
		!tbValid({ ...afterPair, fingerprint: "ABCDEF12" }, "engineInfoOutput") && valid({ ...afterPair, fingerprint: "abc" }, "engineInfoOutput").length > 0 &&
			valid({ ...afterPair, fingerprint: undefined }, "engineInfoOutput").length > 0 && valid({ ...afterPair, fingerprintProblem: undefined }, "engineInfoOutput").length > 0,
	);
	check("engine pair's output: pairOutput (both checkers)", valid(first.json, "pairOutput").length === 0 && tbValid(first.json, "pairOutput"), show(valid(first.json, "pairOutput")));
	check("pairOutput: refuses a fingerprint that is not 8 lowercase hex, or paired false", !tbValid({ ...first.json, fingerprint: "ABCDEF12" }, "pairOutput") && valid({ ...first.json, paired: false }, "pairOutput").length > 0);
	const second = pairCli(`${A}\n`);
	check("engine pair a second time (even with the same token): unauthorized, exit 7", unauthorized(second), show(second));
	const third = pairCli(`${B}\n`);
	check("engine pair a second time with another token: unauthorized, exit 7, the hash unchanged", unauthorized(third) && readFileSync(`${AUTH}/token.sha256`, "utf8").trim() === createHash("sha256").update(A).digest("hex"), show(third));
	const mode = (p) => (statSync(p).mode & 0o777).toString(8);
	check("the hash: the folder 0700, the file 0600", mode(AUTH) === "700" && mode(`${AUTH}/token.sha256`) === "600", `${mode(AUTH)} ${mode(`${AUTH}/token.sha256`)}`);

	const noOld = pairCli(`\n${B}\n`, "--rotate");
	check("engine pair --rotate without the token in use: unauthorized, exit 7", unauthorized(noOld), show(noOld));
	const wrongOld = pairCli(`${C}\n${B}\n`, "--rotate");
	check("engine pair --rotate with a wrong token in use: unauthorized, exit 7, the hash unchanged", unauthorized(wrongOld) && readFileSync(`${AUTH}/token.sha256`, "utf8").trim() === createHash("sha256").update(A).digest("hex"), show(wrongOld));
	const rotated = pairCli(`${A}\n${B}\n`, "--rotate");
	check("engine pair --rotate with the token in use: exit 0, the new token's fingerprint", rotated.code === 0 && rotated.json?.fingerprint === createHash("sha256").update(B).digest("hex").slice(0, 8), show(rotated));
	check("engine info after --rotate: the new token's fingerprint", infoPaired().fingerprint === fp(B) && infoPaired().fingerprintProblem === null, show(infoPaired()));
	check("engine pair --rotate's output: pairOutput (both checkers)", valid(rotated.json, "pairOutput").length === 0 && tbValid(rotated.json, "pairOutput"), show(valid(rotated.json, "pairOutput")));
	const oldAgain = pairCli(`${A}\n${C}\n`, "--rotate");
	check("after rotating, the old token no longer works (unauthorized, exit 7)", unauthorized(oldAgain), show(oldAgain));
	const newWorks = pairCli(`${B}\n${C}\n`, "--rotate");
	check("after rotating, the new token works", newWorks.code === 0 && mode(AUTH) === "700" && mode(`${AUTH}/token.sha256`) === "600", show(newWorks));
	const argvRotate = pairCli(`${C}\n${A}\n`, "--rotate", C);
	check("engine pair --rotate with a token in argv: unauthorized, exit 7", unauthorized(argvRotate), show(argvRotate));

	// the hash file replaced (as an agent could: its own token's hash, in place, still 0600): the fingerprint follows it
	const HASHFILE = `${AUTH}/token.sha256`;
	const kept = readFileSync(HASHFILE, "utf8");
	const D = token(4);
	writeFileSync(HASHFILE, `${createHash("sha256").update(D).digest("hex")}\n`);
	const swapped = infoPaired();
	check(
		"hash file replaced with another token's hash: engine info's fingerprint is that token's, not the paired one's (atrium sees the mismatch)",
		swapped.fingerprint === fp(D) && swapped.fingerprint !== fp(C) && swapped.fingerprintProblem === null && mode(HASHFILE) === "600" && valid(swapped, "engineInfoOutput").length === 0,
		show(swapped),
	);
	writeFileSync(HASHFILE, "not a sha256\n");
	const malformed = infoPaired();
	check("hash file that does not hold a sha256: fingerprint null, fingerprintProblem file_malformed, schema", malformed.fingerprint === null && malformed.fingerprintProblem === "file_malformed" && valid(malformed, "engineInfoOutput").length === 0, show(malformed));
	writeFileSync(HASHFILE, kept);
	chmodSync(AUTH, 0o755);
	const dirMode = infoPaired();
	chmodSync(AUTH, 0o700);
	check("engine-auth chmod 0755: fingerprint null, fingerprintProblem dir_mode, schema", dirMode.fingerprint === null && dirMode.fingerprintProblem === "dir_mode" && valid(dirMode, "engineInfoOutput").length === 0, show(dirMode));
	check("put back: the paired token's fingerprint again", infoPaired().fingerprint === fp(C) && infoPaired().fingerprintProblem === null, show(infoPaired()));

	const files = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)]));
	const leaked = files(DATA).filter((f) => [A, B, C].some((t) => readFileSync(f, "utf8").includes(t)));
	const grep = spawnSync("grep", ["-rl", "-e", A, "-e", B, "-e", C, DATA], { encoding: "utf8" });
	check("no file under DATA holds a token (grep -r finds none)", !leaked.length && grep.status === 1 && grep.stdout === "", show({ leaked, grep: grep.stdout }));
	const ledger = files(`${DATA}/ledger`).flatMap((f) => readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l))).filter((e) => e.type === "engine-auth");
	check(
		"the ledger: engine-auth for every pair, rotate and failure, with 8-hex fingerprints only",
		show(ledger.map((e) => [e.action, e.decision])) ===
			show([["argv", "denied"], ["env", "denied"], ["pair", "denied"], ["pair", "denied"], ["pair", "paired"], ["pair", "denied"], ["pair", "denied"], ["rotate", "denied"], ["rotate", "denied"], ["rotate", "rotated"], ["rotate", "denied"], ["rotate", "rotated"], ["argv", "denied"]]) &&
			ledger.every((e) => e.fingerprint === null || /^[0-9a-f]{8}$/.test(e.fingerprint)),
		show(ledger),
	);
	const kinds = SCHEMA.$defs.error.properties.error.properties.kind.enum ?? [];
	check("schema: the error kinds include unauthorized, conflict, refused (and the old ones)", ["usage", "not_found", "protocol", "unsupported", "config_missing", "unauthorized", "conflict", "refused", "sandbox_unavailable", "io", "internal"].every((k) => kinds.includes(k)), show(kinds));
	const doc = readFileSync(join(REPO, "docs/engine-protocol.md"), "utf8");
	check("engine-protocol.md: the exit table has unauthorized 7, conflict 8, refused 9", /^\| `unauthorized` \| 7 \|/m.test(doc) && /^\| `conflict` \| 8 \|/m.test(doc) && /^\| `refused` \| 9 \|/m.test(doc));
}

// --- questions: the open asks in status, attention and events; answers with no source (S4b b5) -------------
{
	const { FileStore } = await import("../extensions/lib/flow-store.ts");
	const { initialState, step } = await import("../packages/provenflow/src/step.ts");
	const bridge = await import("../extensions/lib/ask-bridge.ts");
	const FLOW = `${T}/q-flow`;
	const QSTATE = `${T}/q-state`;
	rmSync(FLOW, { recursive: true, force: true });
	rmSync(QSTATE, { recursive: true, force: true });
	const store = new FileStore(FLOW);
	let at = 0;
	/** One command into the flow store, as pi-atrium (or another process) commits it; the reply's data. */
	const command = async (type, by, payload) => {
		const { state, rev } = await store.load();
		const now = `2026-12-09T10:00:0${at++}.000Z`;
		const out = step(state ?? initialState(), { type, at: now, by, cmdId: `c${at}`, payload }, { now, newId: (p) => `${p}-q${at}` });
		if (!out.reply.ok || !(await store.commit({ state: out.state, events: out.events, at: now, expectRev: rev })).ok) throw new Error(show(out.reply));
		return out.reply.data;
	};
	const HOST = { kind: "host", name: "pi-atrium" };
	const choices = [{ id: "approve", label: "同意", risk: "會開 prod PR", default: true }, { id: "deny", label: "拒絕" }];
	const onReq = (await command("ask.open", HOST, { kind: "open_pr", title: "開 prod PR", detail: "shop cart-two-prs\n第二行", choices, subject: { project: "shop", req: "cart-two-prs" } })).id;
	const onProject = (await command("ask.open", HOST, { kind: "approve_flow", title: "核准 shop 的流程", choices: [{ id: "approve", label: "同意" }, { id: "deny", label: "拒絕" }], subject: { project: "shop" } })).id;
	const onEngine = (await command("ask.open", HOST, { kind: "choice", title: "要用哪個方案？", detail: "A 或 B", choices: [{ id: "a", label: "A" }, { id: "b", label: "B" }], allowNote: true })).id;
	const qEnv = { ...process.env, PI_ATRIUM_FLOW: FLOW, PI_ATRIUM_STATE: QSTATE };
	const qcli = (...args) => {
		const r = spawnSync(join(REPO, "bin/pi-atrium"), args, { encoding: "utf8", env: qEnv });
		return { code: r.status, json: r.stdout.trim() ? JSON.parse(r.stdout) : undefined, stderr: r.stderr };
	};

	const s = qcli("status");
	const items = s.json?.awaiting.items ?? [];
	const qs = items.filter((i) => i.kind === "question");
	check("status with open asks: exit 0, schema (and TypeBox agrees)", s.code === 0 && valid(s.json, "statusOutput").length === 0 && tbValid(s.json, "statusOutput"), s.stderr + show(valid(s.json, "statusOutput")));
	check("status with open asks: awaiting.count === awaiting.items.length (the PRs and the questions)", s.json.awaiting.count === items.length && qs.length === 3 && items.length === qs.length + items.filter((i) => i.kind === "verify").length, show(s.json.awaiting));
	check("status: the PRs first, then the questions, oldest ask first", show(items.map((i) => i.kind)) === show([...items.filter((i) => i.kind === "verify").map(() => "verify"), "question", "question", "question"]) && show(qs.map((q) => q.askId)) === show([onReq, onProject, onEngine]));
	const [qReq, qProject, qEngine] = qs;
	check(
		"question on a requirement: project and id are the requirement's, every field of the ask (risk and default when the choice has them)",
		show(qReq) ===
			show({
				project: "shop", id: "cart-two-prs", kind: "question", title: "開 prod PR", askId: onReq, choices, confirmKind: "open_pr",
				question: { title: "開 prod PR", detail: "shop cart-two-prs\n第二行" }, allowNote: false, askedAt: "2026-12-09T10:00:00.000Z",
			}),
		show(qReq),
	);
	check(
		"question on a project with no requirement: id _project; an ask with no detail has none (not an empty string)",
		show(qProject) ===
			show({
				project: "shop", id: "_project", kind: "question", title: "核准 shop 的流程", askId: onProject, choices: [{ id: "approve", label: "同意" }, { id: "deny", label: "拒絕" }],
				confirmKind: "approve_flow", question: { title: "核准 shop 的流程" }, allowNote: false, askedAt: "2026-12-09T10:00:01.000Z",
			}),
		show(qProject),
	);
	check("question on no project: project and id _engine; allowNote as the ask says", qEngine.project === "_engine" && qEngine.id === "_engine" && qEngine.allowNote === true && qEngine.confirmKind === "choice", show(qEngine));
	check("question items: no env, no url, no reqKind", qs.every((q) => !("env" in q) && !("url" in q) && !("reqKind" in q)), show(qs));
	check(
		"schema: a question without its ask's fields, or with env or url (even empty), is refused; a verify without env is refused",
		valid({ ...qEngine, env: "" }, "awaitingItem").length > 0 && valid({ ...qEngine, url: "u" }, "awaitingItem").length > 0 && valid({ ...qEngine, askId: undefined, confirmKind: undefined }, "awaitingItem").length > 0 &&
			!tbValid({ protocol: 1, generatedAt: day(1), eventsSeq: 0, awaiting: { count: 1, limit: null, items: [{ ...qEngine, env: "" }] }, attention: [], requirements: [] }, "statusOutput") &&
			valid({ project: "shop", id: "add-cart", kind: "verify", reqKind: "requirement", title: "t", url: "u" }, "awaitingItem").some((e) => e.includes("env")) &&
			valid({ ...qReq, id: "_nope" }, "awaitingItem").length > 0,
	);
	const qAtt = s.json.attention.find((a) => a.kind === "question");
	check(
		"attention: kind question right after verify, one item per ask, its place, title and the first line of its detail",
		s.json.attention[0]?.kind === "verify" && s.json.attention[1] === qAtt &&
			show(qAtt.items) === show([
				{ project: "shop", id: "cart-two-prs", title: "開 prod PR", detail: "shop cart-two-prs" },
				{ project: "shop", id: "_project", title: "核准 shop 的流程", detail: "" },
				{ project: "_engine", id: "_engine", title: "要用哪個方案？", detail: "A 或 B" },
			]),
		show(s.json.attention),
	);

	// answers: with a source (the dialog's ask-dialog in the ledger, the engine interface's in engine-decisions), and with none
	const { recordDecision } = await import("../extensions/lib/engine-decisions.ts");
	const ledgerLine = (r) => appendFileSync(`${T}/ledger/2026-12.jsonl`, `${show({ ts: "2026-12-09T10:00:00.000Z", ...r })}\n`);
	mkdirSync(`${T}/ledger`, { recursive: true });
	ledgerLine({ type: "ask-dialog", askId: onReq, choice: "approve" });
	await command("ask.answer", { kind: "person" }, { id: onReq, choice: "approve" });
	recordDecision({ askId: onProject, choice: "approve", fingerprint: "00000000" });
	await command("ask.answer", { kind: "person" }, { id: onProject, choice: "approve" });
	recordDecision({ askId: onEngine, choice: "a", fingerprint: "00000000" }); // a source for another choice
	ledgerLine({ type: "engine-decision", source: "atrium", askId: onEngine, choice: "b" }); // the ledger is a record, not a source
	await command("ask.answer", { kind: "person" }, { id: onEngine, choice: "b" });
	const hosted = (await command("ask.open", HOST, { kind: "open_pr", title: "開 staging PR", choices, subject: { project: "shop", req: "half-verified" }, autoPolicies: ["auto-staging-pr"] })).id;
	await command("ask.autoAnswer", HOST, { id: hosted, choice: "approve", policy: "auto-staging-pr" });
	const a = qcli("status");
	const blocked = a.json?.attention.find((x) => x.kind === "blocked");
	check(
		"an answer by the person with no source (no ask-dialog, nothing in engine-decisions for that choice; an engine-decision in the ledger does not count) is listed as blocked; answers with one, and the host's under a policy, are not",
		a.code === 0 && valid(a.json, "statusOutput").length === 0 &&
			show(blocked?.items.filter((i) => i.detail.startsWith("來源不明的回答"))) ===
				show([{ project: "_engine", id: "_engine", title: "要用哪個方案？", detail: `來源不明的回答：b（${onEngine}，2026-12-09T10:00:05.000Z）` }]),
		show(a.json?.attention),
	);
	check("after the answers: no question left, count === items.length again", a.json.awaiting.items.every((i) => i.kind === "verify") && a.json.awaiting.count === a.json.awaiting.items.length && !a.json.attention.some((x) => x.kind === "question"), show(a.json.awaiting));
	mkdirSync(QSTATE, { recursive: true });
	writeFileSync(`${QSTATE}/ask-sources-since`, "2026-12-09T10:00:06.000Z\n");
	const since = qcli("status");
	check("answers from before pi-atrium recorded sources (ask-sources-since) are not checked", !since.json.attention.some((x) => x.items.some((i) => i.detail.startsWith("來源不明的回答"))), show(since.json.attention));
	rmSync(`${QSTATE}/ask-sources-since`);

	// /status text: the first line still counts the PRs only, the questions are listed below
	process.env.PI_ATRIUM_FLOW = FLOW;
	await command("ask.open", HOST, { kind: "kill", title: "停掉 stuck-one", choices, subject: { project: "shop", req: "stuck-one" } });
	const st2 = engine.engineStatus(listReqs());
	const text2 = engine.renderAttention(st2);
	check(
		"/status text: 等你驗證 counts the PRs only; the questions are listed under their own heading",
		text2.split("\n")[0] === `等你驗證：${st2.awaiting.items.filter((i) => i.kind === "verify").length}` && text2.includes("■ 等你回答的確認（1）\n  • [shop] stuck-one　停掉 stuck-one"),
		text2,
	);
	delete process.env.PI_ATRIUM_FLOW;

	// events: awaiting.changed when an ask opens, is answered or withdrawn (engine mode), count as status counts
	const E = new FileStore(`${T}/q-flow-events`);
	const prsNow = awaitingPrs(listReqs()).length;
	const quietBefore = cli("status").json.eventsSeq;
	await bridge.confirmVia({ hasUI: true, ui: { confirm: async () => true } }, "非引擎模式", "d", { kind: "choice", store: E });
	check("not engine mode: an ask opened and answered adds no event (the events stay as before: test/fixtures/baseline)", cli("status").json.eventsSeq === quietBefore);
	process.env.PI_ATRIUM_ENGINE = "1";
	const seq0 = cli("status").json.eventsSeq;
	const answered = await bridge.confirmVia({ hasUI: true, ui: { confirm: async () => true } }, "引擎模式", "d", { kind: "choice", store: E, pollMs: 20 });
	const cancelled = await bridge.confirmVia({ hasUI: false, ui: { confirm: async () => false } }, "撤回", "d", { kind: "choice", store: E, pollMs: 20, signal: AbortSignal.timeout(100) });
	delete process.env.PI_ATRIUM_ENGINE;
	const ev = cli("events", "--since-seq", String(seq0));
	const lines = ev.stdout.trim().split("\n").map((l) => JSON.parse(l));
	check(
		"engine mode: awaiting.changed when the ask opens, is answered, opens, is withdrawn; count = PRs + open asks; the same events.jsonl, seq consecutive, schema",
		answered.ok && cancelled.ended === "cancelled" &&
			show(lines.map((e) => [e.type, e.count, e.limit])) === show([["awaiting.changed", prsNow + 1, null], ["awaiting.changed", prsNow, null], ["awaiting.changed", prsNow + 1, null], ["awaiting.changed", prsNow, null]]) &&
			lines.every((e, i) => e.seq === seq0 + i + 1 && valid(e, "event").length === 0),
		ev.stdout,
	);
	const sourced = readdirSync(`${T}/ledger`).flatMap((f) => readFileSync(`${T}/ledger/${f}`, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l))).filter((r) => r.type === "ask-dialog" && r.askId === answered.askId);
	check("the dialog's answer leaves its source in the ledger (ask-dialog, askId, choice)", sourced.length === 1 && sourced[0].choice === "approve", show(sourced));

	// the protocol doc, word for word against what status gives
	const doc = readFileSync(join(REPO, "docs/engine-protocol.md"), "utf8");
	const statusDoc = doc.slice(doc.indexOf("### `status`"));
	const example = JSON.parse(statusDoc.slice(statusDoc.indexOf("```json") + 7, statusDoc.indexOf("```", statusDoc.indexOf("```json") + 7)));
	const docQuestion = example.awaiting.items.find((i) => i.kind === "question");
	check(
		"engine-protocol.md's status example: valid (but its requirements placeholder), count === items.length, its question has the fields status gives, in the same order",
		valid({ ...example, requirements: [] }, "statusOutput").length === 0 && example.awaiting.count === example.awaiting.items.length &&
			show(Object.keys(docQuestion)) === show(Object.keys(qReq)) && show(Object.keys(docQuestion.question)) === show(Object.keys(qReq.question)) &&
			show(example.attention.map((x) => x.kind)) === show(["verify", "question"]),
		show({ doc: Object.keys(docQuestion), status: Object.keys(qReq), errs: valid({ ...example, requirements: [] }, "statusOutput") }),
	);
	const fieldTable = statusDoc.slice(statusDoc.indexOf("| 欄位 | `verify` | `question` |"), statusDoc.indexOf("提問的 `project` 和 `id`"));
	check(
		"engine-protocol.md: the field table has a row for every field of a question item, and the attention table and blocked format are the ones status gives",
		Object.keys(qReq).every((k) => fieldTable.includes(`\`${k}\``)) && statusDoc.includes("| `question` | 提問等你回答") && statusDoc.includes("`來源不明的回答：<choice>（<askId>，<回答時間>）`") &&
			statusDoc.includes('| `"_engine"` | `"_engine"` |') && statusDoc.includes('| 那個專案 | `"_project"` |') && doc.includes("**上限只算等驗證的 PR，不算提問**"),
	);
}

// --- dispatch: the front end hands a request over, once per --key (S4b b7) -------------------------------------
{
	const WD = `${T}/dispatch-data`;
	const PROJ = `${T}/dispatch-projects`;
	const HCD = `${T}/dispatch-hc`;
	for (const d of [WD, PROJ, HCD]) rmSync(d, { recursive: true, force: true });
	mkdirSync(`${PROJ}/shop/.git`, { recursive: true });
	mkdirSync(`${HCD}/bin`, { recursive: true });
	// a fake hc: send finds nobody (not_found), run does what HCD/mode says (ok, or an error kind); every call logged
	writeFileSync(
		`${HCD}/bin/hc`,
		`#!/bin/sh\nprintf '%s\\0' "$@" >> ${HCD}/log; printf '\\036' >> ${HCD}/log\nmode=$(cat ${HCD}/mode 2>/dev/null || echo ok)\ncase "$1" in\n send) echo '{"error":{"hint":"x","kind":"not_found","message":"no terminal"}}' >&2; exit 3;;\n run) [ "$mode" = ok ] && { echo '{"id":"t9"}'; exit 0; }; echo "{\\"error\\":{\\"hint\\":\\"x\\",\\"kind\\":\\"$mode\\",\\"message\\":\\"hc says $mode\\"}}" >&2; exit 4;;\nesac\n`,
	);
	chmodSync(`${HCD}/bin/hc`, 0o755);
	await execReady(`${HCD}/bin/hc`);
	const TOKEN = "7".repeat(64);
	const drop = ["PI_ATRIUM_BOARD", "PI_ATRIUM_LEDGER", "PI_ATRIUM_EVENTS", "PI_ATRIUM_FLOW", "PI_ATRIUM_STATE", "PI_ATRIUM_CONFIG"];
	const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => !drop.includes(k)));
	const env = { ...base, PI_ATRIUM_DATA: WD, PI_ATRIUM_PROJECTS_ROOT: PROJ, PI_ATRIUM_OFFICE: "office-7f3a", PATH: `${HCD}/bin:${process.env.PATH}` };
	const dcli = (args, input, extra = {}) => {
		const r = spawnSync(join(REPO, "bin/pi-atrium"), args, { encoding: "utf8", env: { ...env, ...extra }, input });
		let json;
		let err;
		try {
			json = r.stdout.trim() ? JSON.parse(r.stdout) : undefined;
		} catch {}
		try {
			err = r.stderr.trim() ? JSON.parse(r.stderr) : undefined;
		} catch {}
		return { code: r.status, stdout: r.stdout, json, err };
	};
	const hcCalls = () => (existsSync(`${HCD}/log`) ? readFileSync(`${HCD}/log`, "utf8").split("\x1e").filter(Boolean).map((l) => l.split("\0").filter(Boolean)) : []);
	const reqsOf = (project) => (existsSync(`${WD}/board/${project}`) ? readdirSync(`${WD}/board/${project}`).filter((f) => f.endsWith(".json")) : []);
	const keys = () => (existsSync(`${WD}/atrium-state/dispatch-keys`) ? readdirSync(`${WD}/atrium-state/dispatch-keys`).length : 0);
	const body = "購物車\n  要能結帳\n";

	const noToken = dcli(["dispatch", "--project", "shop", "--key", "k-0000-0001"], body);
	const wrong = dcli(["dispatch", "--project", "shop", "--key", "k-0000-0001"], `${"8".repeat(64)}\n${body}`);
	check("dispatch without the token, or not paired: unauthorized 7, nothing on stdout, nothing created, no hc call", noToken.code === 7 && wrong.code === 7 && wrong.stdout === "" && !reqsOf("shop").length && !keys() && !hcCalls().length, show([noToken, wrong]));
	dcli(["engine", "pair"], `${TOKEN}\n`);
	check("engine info: dispatch listed once paired", show(dcli(["engine", "info"]).json.capabilities) === show(["status", "board", "req", "events", "answer", "decide", "dispatch"]));

	// the same wrong arguments: unauthorized without the token (or with a wrong one), usage once it is right
	const BAD_ARGS = [
		["answer", "x", "--bogus"],
		["answer", "x", "--reason", "r", "--expect", "e".repeat(64)],
		["dispatch", "--project", "shop", "--key", "k-9999-0001", "--choice", "a"],
		["decide", "kill", "shop/x", "--policy", "auto"],
	];
	const badArgs = BAD_ARGS.map((a) => ({ a, none: dcli(a, ""), wrong: dcli(a, `${"8".repeat(64)}\nx\n`), right: dcli(a, `${TOKEN}\nx\n`) }));
	check(
		"the token before the arguments: no token or a wrong one is unauthorized 7 even with bad arguments; the right token, then usage 2",
		badArgs.every((r) => r.none.code === 7 && r.none.err?.error?.kind === "unauthorized" && r.wrong.code === 7 && r.right.code === 2 && r.right.err?.error?.kind === "usage" && r.right.stdout === "") && !keys(),
		show(badArgs.map((r) => [r.a.join(" "), r.none.code, r.wrong.code, r.right.code])),
	);
	const first = dcli(["dispatch", "--project", "shop", "--key", "k-0000-0001", "--id", "cart-one"], `${TOKEN}\n${body}`);
	const r1 = JSON.parse(readFileSync(`${WD}/board/shop/cart-one.json`, "utf8"));
	const calls1 = hcCalls();
	const run1 = calls1.find((c) => c[0] === "run");
	check(
		"dispatch: exit 0, { protocol, project, id, owner } with the office's prefix; schema",
		first.code === 0 && show(first.json) === show({ protocol: 1, project: "shop", id: "cart-one", owner: "office-7f3a-owner-shop" }) && valid(first.json, "dispatchOutput").length === 0 && tbValid(first.json, "dispatchOutput"),
		show(first),
	);
	check(
		"dispatch: the requirement queued on the board, its owner the office's owner",
		r1.status === "queued" && r1.owner === "office-7f3a-owner-shop" && r1.projectPath === `${PROJ}/shop` && r1.title === "購物車" && r1.history.length === 1 && r1.history[0].note === "atrium 交派",
		show(r1),
	);
	check(
		"dispatch: the owner told (hc send), then started with hc run … -- env PI_ATRIUM_ENGINE=1 <this office's settings> pi-owner <the request, as given>",
		calls1.length === 2 && calls1[0][0] === "send" && calls1[0][1] === "office-7f3a-owner-shop" && run1 &&
			show(run1.slice(0, 10)) === show(["run", "--json", "--bg", "--outlive-parent", "--no-parent", "--name", "office-7f3a-owner-shop", "--cwd", `${PROJ}/shop`, "--"]) &&
			run1[10] === "env" && run1[11] === "PI_ATRIUM_ENGINE=1" && run1.includes(`PI_ATRIUM_DATA=${WD}`) && run1.includes("PI_ATRIUM_OFFICE=office-7f3a") &&
			run1.at(-2) === join(REPO, "bin/pi-owner") && run1.at(-1).includes("需求 id 請用 cart-one") && run1.at(-1).endsWith(`\n\n${body.trimEnd()}`),
		show(calls1),
	);
	const again = dcli(["dispatch", "--project", "shop", "--key", "k-0000-0001", "--id", "something-else"], `${TOKEN}\n另一段內文\n`);
	check(
		"the same --key again: the same { project, id, owner }, exit 0; one requirement, the owner started once",
		again.code === 0 && show(again.json) === show(first.json) && show(reqsOf("shop")) === show(["cart-one.json"]) && hcCalls().length === calls1.length,
		show({ again, reqs: reqsOf("shop"), calls: hcCalls().length }),
	);
	const taken = dcli(["dispatch", "--project", "shop", "--key", "k-0000-0002", "--id", "cart-one", "--title", "結帳頁"], `${TOKEN}\n${body}`);
	check("--id is only a suggestion: taken, so the engine names it (the output says which)", taken.code === 0 && taken.json.id !== "cart-one" && /^\d{8}-/.test(taken.json.id) && reqsOf("shop").length === 2, show(taken));

	// the owner cannot be started: the requirement stays, exit 0, owner null and ownerError
	writeFileSync(`${HCD}/mode`, "spawn_failed");
	const failed = dcli(["dispatch", "--project", "shop", "--key", "k-0000-0003", "--title", "失敗"], `${TOKEN}\n${body}`);
	check(
		"the owner fails to start: exit 0, the requirement made, owner null, ownerError { kind as hc says, message, retryable }; schema",
		failed.code === 0 && failed.json.owner === null && show(failed.json.ownerError) === show({ kind: "spawn_failed", message: "hc says spawn_failed", retryable: true }) &&
			existsSync(`${WD}/board/shop/${failed.json.id}.json`) && valid(failed.json, "dispatchOutput").length === 0 && tbValid(failed.json, "dispatchOutput"),
		show(failed),
	);
	const n = hcCalls().length;
	const failedAgain = dcli(["dispatch", "--project", "shop", "--key", "k-0000-0003"], `${TOKEN}\n${body}`);
	check("...the same --key again: the same answer, no new requirement, hc not called again", show(failedAgain.json) === show(failed.json) && hcCalls().length === n && reqsOf("shop").length === 3, show(failedAgain));
	writeFileSync(`${HCD}/mode`, "invalid_params");
	const invalid = dcli(["dispatch", "--project", "shop", "--key", "k-0000-0004"], `${TOKEN}\n${body}`);
	const noHc = dcli(["dispatch", "--project", "shop", "--key", "k-0000-0005"], `${TOKEN}\n${body}`, { PATH: `${dirname(process.execPath)}:/usr/bin:/bin` });
	check(
		"ownerError: hc refusing what was asked is not retryable; hc not there at all is unavailable, retryable",
		invalid.json?.ownerError?.kind === "invalid_params" && invalid.json.ownerError.retryable === false && noHc.code === 0 && noHc.json?.owner === null && noHc.json.ownerError?.kind === "unavailable" && noHc.json.ownerError.retryable === true,
		show({ invalid, noHc }),
	);
	writeFileSync(`${HCD}/mode`, "ok");

	// failing before the requirement exists: an error as usual, nothing on stdout, the key let go
	const keysBefore = keys();
	const nope = dcli(["dispatch", "--project", "nope", "--key", "k-0000-0006"], `${TOKEN}\n${body}`);
	const empty = dcli(["dispatch", "--project", "shop", "--key", "k-0000-0007"], `${TOKEN}\n`);
	const noKey = dcli(["dispatch", "--project", "shop"], `${TOKEN}\n${body}`);
	const both = dcli(["dispatch", "--project", "shop", "--task", "--key", "k-0000-0008"], `${TOKEN}\n${body}`);
	check(
		"failing before the requirement exists (no such project, no request, no --key, --project and --task): the error, nothing on stdout, no key kept",
		nope.code === 3 && nope.err?.error?.kind === "not_found" && nope.stdout === "" && empty.code === 2 && empty.stdout === "" && noKey.code === 2 && both.code === 2 && keys() === keysBefore &&
			[nope, empty, noKey, both].every((x) => valid(x.err, "error").length === 0),
		show({ nope, empty, noKey, both }),
	);
	mkdirSync(`${PROJ}/nope/.git`, { recursive: true });
	const retried = dcli(["dispatch", "--project", "nope", "--key", "k-0000-0006"], `${TOKEN}\n${body}`);
	check("...the same --key once it can work: dispatched", retried.code === 0 && retried.json.project === "nope" && reqsOf("nope").length === 1, show(retried));

	// --task: a task as task_start makes it, its assistant started; a long name kept within herdr's 32 characters
	const task = dcli(["dispatch", "--task", "--key", "k-0000-0009", "--title", "nas disk usage report"], `${TOKEN}\n看一下 NAS 的磁碟\n`);
	const t = task.json && JSON.parse(readFileSync(`${WD}/board/_tasks/${task.json.id}.json`, "utf8"));
	const runT = hcCalls().filter((c) => c[0] === "run").at(-1);
	check(
		"dispatch --task: the task on the board (implementing) with its TASK.md; the assistant started with pi-assistant; a name over 32 characters shortened",
		task.code === 0 && task.json.project === "_tasks" && t.type === "task" && t.status === "implementing" && t.owner === task.json.owner && task.json.owner.length <= 32 && task.json.owner.startsWith("office-7f3a-a-") &&
			existsSync(`${WD}/tasks/${task.json.id}/TASK.md`) && runT.at(-2) === join(REPO, "bin/pi-assistant") && runT[runT.indexOf("--name") + 1] === task.json.owner,
		show({ task, t, runT }),
	);
	const dl = readdirSync(`${WD}/ledger`).flatMap((f) => readFileSync(`${WD}/ledger/${f}`, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l))).filter((e) => e.type === "engine-dispatch");
	check("the ledger: one engine-dispatch per requirement made (not for a key sent again), from atrium, with the token's fingerprint", dl.length === 7 && dl.every((e) => e.source === "atrium" && /^[0-9a-f]{8}$/.test(e.fingerprint)), show(dl));
}

// --- the token's hash and its folder as pi-atrium leaves them, or no write at all (S4b P4) -----------------------
//     a link, a second name (nlink 2), a looser mode or a folder that is a link: unauthorized 7 for answer, decide,
//     dispatch and pair --rotate, the reason in the ledger; put back, all of them work again. The same OS user can
//     still write a new hash in place: that waits for the sandbox (README, "引擎模式").
{
	const DATA = `${T}/p4-data`;
	rmSync(DATA, { recursive: true, force: true });
	const AUTH = `${DATA}/engine-auth`;
	const HASH = `${AUTH}/token.sha256`;
	const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== "PI_ATRIUM_LEDGER")), PI_ATRIUM_DATA: DATA };
	const cli = (args, input) => {
		const r = spawnSync(join(REPO, "bin/pi-atrium"), args, { encoding: "utf8", env, input });
		let err;
		try {
			err = r.stderr.trim() ? JSON.parse(r.stderr) : undefined;
		} catch {}
		return { code: r.status, stdout: r.stdout, kind: err?.error?.kind };
	};
	const tok = (n) => createHash("sha256").update(`p4-${n}`).digest("hex");
	let current = tok(0);
	check("P4: pair the first time", cli(["engine", "pair"], `${current}\n`).code === 0);
	// each write subcommand with the token in use; the one that pairs again moves the token on
	let n = 0;
	const writes = () => ({
		answer: cli(["answer", "no-such-ask", "--choice", "approve", "--expect", "e".repeat(64)], `${current}\n`),
		decide: cli(["decide", "kill", "shop/no-such-req", "--reason", "p4"], `${current}\n`),
		dispatch: cli(["dispatch", "--project", "no-such-project"], `${current}\nbody\n`),
		rotate: cli(["engine", "pair", "--rotate"], `${current}\n${tok(++n)}\n`),
	});
	const ledgerReasons = () =>
		readdirSync(`${DATA}/ledger`)
			.flatMap((f) => readFileSync(`${DATA}/ledger/${f}`, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)))
			.filter((e) => e.type === "engine-auth" && e.decision === "denied")
			.map((e) => e.reason);
	const STATES = [
		["token.sha256 a symlink", "file_symlink", () => (renameSync(HASH, `${DATA}/real.sha256`), symlinkSync(`${DATA}/real.sha256`, HASH)), () => (unlinkSync(HASH), renameSync(`${DATA}/real.sha256`, HASH))],
		["token.sha256 with a second name (nlink 2)", "file_nlink", () => linkSync(HASH, `${DATA}/second.sha256`), () => unlinkSync(`${DATA}/second.sha256`)],
		["token.sha256 chmod 0644", "file_mode", () => chmodSync(HASH, 0o644), () => chmodSync(HASH, 0o600)],
		["engine-auth a symlink to a folder", "dir_symlink", () => (renameSync(AUTH, `${DATA}/real-auth`), symlinkSync(`${DATA}/real-auth`, AUTH)), () => (unlinkSync(AUTH), renameSync(`${DATA}/real-auth`, AUTH))],
	];
	for (const [what, reason, spoil, mend] of STATES) {
		const before = ledgerReasons().filter((r) => r === reason).length;
		spoil();
		const hash = readFileSync(HASH, "utf8");
		const r = writes();
		const all7 = Object.values(r).every((x) => x.code === 7 && x.kind === "unauthorized" && x.stdout === "");
		check(`P4 ${what}: answer, decide, dispatch, pair --rotate all unauthorized 7`, all7, show(r));
		const info = JSON.parse(cli(["engine", "info"]).stdout);
		check(
			`P4 ${what}: engine info gives no fingerprint (null), fingerprintProblem ${reason}, schema (both checkers)`,
			info.fingerprint === null && info.fingerprintProblem === reason && valid(info, "engineInfoOutput").length === 0 && tbValid(info, "engineInfoOutput"),
			show(info),
		);
		check(`P4 ${what}: the hash unchanged, the reason (${reason}) in the ledger for each`, readFileSync(HASH, "utf8") === hash && ledgerReasons().filter((x) => x === reason).length - before === 4, show(ledgerReasons()));
		mend();
		const again = writes();
		const usable = again.rotate.code === 0 && ["answer", "decide", "dispatch"].every((k) => again[k].code !== 7);
		if (again.rotate.code === 0) current = tok(n);
		const mended = JSON.parse(cli(["engine", "info"]).stdout);
		check(`P4 ${what}, put back: engine info's fingerprint is the token in use's again`, mended.fingerprint === createHash("sha256").update(current).digest("hex").slice(0, 8) && mended.fingerprintProblem === null, show(mended));
		check(`P4 ${what}, put back: pair --rotate works again, answer / decide / dispatch past the token check`, usable, show(again));
	}
	check("P4: pair (not --rotate) over a folder that is a link: unauthorized 7", (() => {
		const D2 = `${T}/p4-data2`;
		rmSync(D2, { recursive: true, force: true });
		mkdirSync(`${D2}/elsewhere`, { recursive: true, mode: 0o700 });
		symlinkSync(`${D2}/elsewhere`, `${D2}/engine-auth`);
		const r = spawnSync(join(REPO, "bin/pi-atrium"), ["engine", "pair"], { encoding: "utf8", env: { ...env, PI_ATRIUM_DATA: D2 }, input: `${tok(99)}\n` });
		return r.status === 7 && !existsSync(`${D2}/elsewhere/token.sha256`);
	})());
}

process.exit(failures ? 1 : 0);

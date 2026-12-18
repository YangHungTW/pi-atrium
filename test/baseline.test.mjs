// Baseline: today's behaviour, recorded, so that moving code into the shared flow core can be
// compared against it step by step. Each scenario drives real pi sessions (scripted model, real
// git, fake gh / hc / herdr-app) with a fixed clock (PI_ATRIUM_TEST_CLOCK) and fixed git dates,
// then compares, byte for byte, with test/fixtures/baseline/<scenario>.txt:
//   - the events the scenario added to events.jsonl
//   - `pi-atrium engine status`, `engine board --all` and `engine req get` for each requirement it touched
//   - the board JSON of those requirements
//   - what each tool answered
// The only rewriting is the throwaway test folders, shown as <T> and <HOME>.
// BASELINE_UPDATE=1 writes the files again instead of comparing (review the diff before keeping it).
//
// Every scenario runs twice (lib/confirm-policy.ts):
//   legacy   atrium.json sets the 3 confirm settings to their old values: must match
//            test/fixtures/baseline/<scenario>.txt, recorded before they existed.
//   default  no atrium.json, the new defaults: compared with test/fixtures/baseline/default/<scenario>.txt
//            when the new defaults change that scenario, else with the same file as legacy.
import { execSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";
import { createAgentSession, DefaultResourceLoader, SessionManager } from "@earendil-works/pi-coding-agent";
import { execReady } from "./exec-ready.mjs";

// Without BASELINE_MODE: run this file once per mode, one after the other, and pass on what they print.
const MODES = ["legacy", "default"];
if (!process.env.BASELINE_MODE) {
	let failed = false;
	for (const mode of MODES) {
		const r = spawnSync(process.execPath, [...process.execArgv, new URL(import.meta.url).pathname], {
			env: { ...process.env, BASELINE_MODE: mode },
			encoding: "utf8",
		});
		process.stdout.write(r.stdout);
		process.stderr.write(r.stderr);
		if (r.status !== 0) failed = true;
	}
	process.exit(failed ? 1 : 0);
}
const MODE = process.env.BASELINE_MODE;
if (!MODES.includes(MODE)) throw new Error(`BASELINE_MODE=${MODE}: use ${MODES.join(" or ")}`);
/** The 3 confirm settings at their old values, and req_worktree opening a Herdr App space as it did (herdr.worktreeSpace). */
const LEGACY_CONFIRM = { confirm: { gateCmdsWithPlan: false, autoStagingPr: false, doubleConfirm: "all" }, herdr: { worktreeSpace: "auto" } };

const HOME = process.env.PIKIT_TEST_HOME;
const TMP = process.env.PIKIT_TEST_TMP;
const T = `${TMP}/baseline-${MODE}`;
const REPO = new URL("..", import.meta.url).pathname;
const FIXTURES = join(REPO, "test/fixtures/baseline");
const UPDATE = process.env.BASELINE_UPDATE === "1";
const ROOT = `${T}/projects`;
const DATA = `${T}/data`;
const WTS = `${T}/herdr-worktrees`;
const HCLOG = `${T}/hc.log`;
const GHLOG = `${T}/gh.log`;
const CLOCK = "2026-12-08T09:00:00.000Z";
const GIT_DATE = "2026-12-08T09:00:00Z";

rmSync(T, { recursive: true, force: true });
mkdirSync(`${T}/bin`, { recursive: true });
for (const k of Object.keys(process.env)) if (k.startsWith("PI_ATRIUM_")) delete process.env[k];
writeFileSync(`${T}/atrium.env`, "# baseline: defaults\n");
if (MODE === "legacy") {
	mkdirSync(`${T}/data`, { recursive: true });
	writeFileSync(`${T}/data/atrium.json`, JSON.stringify(LEGACY_CONFIRM));
}
Object.assign(process.env, {
	HOME,
	PI_ATRIUM_HOME: `${HOME}/.pi/atrium`,
	PI_ATRIUM_DATA: DATA,
	PI_ATRIUM_ENV: `${T}/atrium.env`,
	PI_ATRIUM_PROJECTS_ROOT: ROOT,
	PI_ATRIUM_TASKS_ROOT: `${T}/tasks`,
	PI_ATRIUM_TEST_CLOCK: CLOCK,
	HERDR_APP_HOME: `${T}/herdr-app-home`,
	PATH: `${T}/bin:${process.env.PATH}`,
	GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t",
	GIT_AUTHOR_DATE: GIT_DATE, GIT_COMMITTER_DATE: GIT_DATE,
});

// fake hc, gh, herdr-app
writeFileSync(`${T}/bin/hc`, `#!/bin/sh\necho "hc $*" >> ${HCLOG}\nexit 0\n`);
writeFileSync(
	`${T}/bin/gh`,
	`#!/bin/sh\necho "gh $*" >> ${GHLOG}\ncase "$1 $2" in\n "pr create") n=$(wc -l < ${GHLOG}); echo "https://github.com/acme/shop/pull/$((n))";;\n "pr view") echo "\${FAKE_GH_STATE:-OPEN}";;\nesac\nexit 0\n`,
);
writeFileSync(`${T}/bin/herdr-app`, "#!/bin/sh\nexit 0\n");
for (const b of ["hc", "gh", "herdr-app"]) chmodSync(`${T}/bin/${b}`, 0o755);
await execReady(...["hc", "gh", "herdr-app"].map((b) => `${T}/bin/${b}`));
mkdirSync(`${T}/herdr-app-home`, { recursive: true });
writeFileSync(`${T}/herdr-app-home/settings.json`, JSON.stringify({ worktrees: { directory: WTS } }));

const sh = (c, cwd) => execSync(c, { cwd, stdio: "pipe" }).toString();
/** A project with a bare remote (main and staging) and its own settings. */
function project(name, settings) {
	mkdirSync(`${T}/remotes`, { recursive: true });
	sh(`git init -q --bare -b main ${name}.git`, `${T}/remotes`);
	const dir = `${ROOT}/${name}`;
	mkdirSync(dir, { recursive: true });
	sh(`git init -q -b main && git remote add origin ${T}/remotes/${name}.git`, dir);
	writeFileSync(`${dir}/README.md`, `# ${name}\n`);
	sh("git add . && git commit -qm init && git push -q origin main && git push -q origin main:staging", dir);
	mkdirSync(`${dir}/.pi-task`, { recursive: true });
	writeFileSync(`${dir}/.pi-task/project.json`, JSON.stringify({ provider: "github", gate: { commands: ["test -f README.md"] }, ...settings }));
	return dir;
}
const SHOP = project("shop", {
	flow: [
		{ type: "approve", label: "計畫" },
		{ type: "implement" },
		{ type: "gate" },
		{ type: "pr", name: "staging", base: "staging" },
		{ type: "verify", env: "staging" },
		{ type: "pr", name: "prod", base: "main" },
		{ type: "wait", for: "merged", pr: "prod" },
	],
});
const BLOG = project("blog", { flow: [{ type: "hook", run: "git push origin HEAD:refs/heads/x" }, { type: "pr", base: "main" }] });
const WEB = project("web", {});
const DOCS = project("docs", {});
/** Commit a change in a requirement's worktree. */
function work(name, id, file, lines) {
	const wt = `${WTS}/${name}/feat-${id}`;
	writeFileSync(`${wt}/${file}`, Array.from({ length: lines }, (_, i) => `line ${i}`).join("\n") + "\n");
	sh(`git add . && git commit -qm 'work on ${id}'`, wt);
}

let failures = 0;
const check = (name, cond, extra = "") => {
	console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : `  ${extra}`}`);
	if (!cond) failures++;
};

async function run(role, cwd, steps, { answers = [], terminal } = {}) {
	process.env.PI_ATRIUM_ROLE = role;
	if (terminal) process.env.HC_TERMINAL_ID = terminal;
	else delete process.env.HC_TERMINAL_ID;
	const ui = new Proxy(
		{ notify: () => undefined },
		{ get: (t, prop) => (prop === "confirm" ? async () => answers.shift() ?? false : (t[prop] ?? (() => undefined))) },
	);
	const faux = fauxProvider({ provider: "faux", models: [{ id: "faux-1" }] });
	faux.setResponses([...steps.map((s) => async () => (typeof s === "function" ? s() : s)), fauxAssistantMessage("done")]);
	const loader = new DefaultResourceLoader({ cwd, agentDir: `${HOME}/.pi/agent`, extensionFactories: [(pi) => pi.registerProvider(faux.provider)] });
	await loader.reload();
	const { session } = await createAgentSession({ cwd, agentDir: `${HOME}/.pi/agent`, resourceLoader: loader, sessionManager: SessionManager.inMemory(), model: faux.getModel() });
	await session.bindExtensions(answers.length ? { uiContext: ui, mode: "interactive" } : {});
	const results = [];
	session.subscribe((e) => {
		if (e.type === "tool_execution_end") results.push(e.result?.content?.map((c) => c.text ?? "").join("\n") ?? JSON.stringify(e.result));
	});
	await session.prompt("go");
	session.dispose();
	return results;
}
const call = (name, args) => fauxAssistantMessage(fauxToolCall(name, args));

// --- recording -----------------------------------------------------------------------------------
const EVENTS = `${DATA}/atrium-state/events.jsonl`;
const eventLines = () => (existsSync(EVENTS) ? readFileSync(EVENTS, "utf8").split("\n").filter(Boolean) : []);
const normalize = (s) => s.split(T).join("<T>").split(HOME).join("<HOME>");
const engine = (...args) => {
	const r = spawnSync(join(REPO, "bin/pi-atrium"), ["engine", ...args], { encoding: "utf8", env: process.env });
	return `exit ${r.status}\n${r.stdout}${r.stderr}`;
};

/**
 * Run one scenario and compare what it left with its fixture. `reqs`: the requirements it touched,
 * as "<project>/<id>".
 */
async function scenario(name, reqs, body) {
	const from = eventLines().length;
	const tools = await body();
	const parts = [
		["events", eventLines().slice(from).join("\n")],
		["engine status", engine("status")],
		["engine board --all", engine("board", "--all")],
		...reqs.map((ref) => [`engine req get ${ref}`, engine("req", "get", ref)]),
		// without rev, the write counter (lib/board-store.ts writeReq): it came after the fixtures and holds no state
		...reqs.map((ref) => [`board ${ref}.json`, JSON.stringify((({ rev, ...r }) => r)(JSON.parse(readFileSync(`${DATA}/board/${ref}.json`, "utf8"))), null, 2)]),
		["tools", tools.map((t, i) => `[${i}] ${t}`).join("\n")],
	];
	const got = normalize(parts.map(([title, body]) => `## ${title}\n${body.endsWith("\n") ? body : `${body}\n`}`).join("\n"));
	const legacyFile = join(FIXTURES, `${name}.txt`);
	const ownFile = join(FIXTURES, "default", `${name}.txt`);
	const file = MODE === "default" && existsSync(ownFile) ? ownFile : legacyFile;
	if (UPDATE) {
		// default: its own file only when the new defaults change the scenario
		const target = MODE === "legacy" ? legacyFile : ownFile;
		if (MODE === "default" && existsSync(legacyFile) && readFileSync(legacyFile, "utf8") === got) rmSync(ownFile, { force: true });
		else {
			mkdirSync(join(target, ".."), { recursive: true });
			writeFileSync(target, got);
		}
		console.log(`PASS  ${MODE}: ${name}: fixture written`);
		return;
	}
	const want = existsSync(file) ? readFileSync(file, "utf8") : undefined;
	const label = `${MODE}: ${name}: same as the recorded baseline${file === ownFile ? " (default/)" : ""}`;
	if (want === got) return check(label, true);
	const a = (want ?? "").split("\n");
	const b = got.split("\n");
	const at = a.findIndex((l, i) => l !== b[i]);
	check(
		label,
		false,
		want === undefined ? `no fixture ${file} (BASELINE_UPDATE=1 writes it)` : `first difference at line ${at + 1}:\n  want ${a[at]}\n  got  ${b[at]}`,
	);
}

// 1. a requirement through the whole flow: create, define, approve, implement, gate, staging PR, verify, prod PR
const A = "20261208-cart";
await scenario("01-flow-to-pr", [`shop/${A}`], async () => [
	...(await run(
		"owner",
		SHOP,
		[
			call("req_update", { id: A, status: "planning", title: "購物車", note: "開始規劃" }),
			call("req_define", { id: A, goal: "使用者能把商品放進購物車", guardrails: ["不改結帳"], done: ["能加入與移除商品"], checks: ["test -f cart.rb"], constraints: ["真正：無"] }),
		],
		{ answers: [true], terminal: "t2" },
	)),
	...(await run("dispatcher", ROOT, [call("stage_approve", { project: "shop", id: A })], { answers: [true], terminal: "t1" })),
	...(await run(
		"owner",
		SHOP,
		[
			call("req_worktree", { id: A }),
			() => {
				work("shop", A, "cart.rb", 20);
				return call("stage_done", { id: A, note: "購物車完成" });
			},
			call("stage_done", { id: A }),
			call("open_pr", { id: A, env: "staging", title: "購物車", body: "加入購物車" }),
		],
		{ answers: [true, true, true], terminal: "t2" },
	)),
	...(await run("dispatcher", ROOT, [call("req_verify", { project: "shop", id: A, env: "staging" })], { answers: [true], terminal: "t1" })),
	...(await run("owner", SHOP, [call("open_pr", { id: A, env: "prod", title: "購物車", body: "加入購物車" })], { answers: [true], terminal: "t2" })),
]);

// 2. kill it while its prod PR is open
await scenario("02-kill", [`shop/${A}`], () =>
	run("dispatcher", ROOT, [call("req_kill", { project: "shop", id: A, reason: "改用第三方購物車" }), call("board", {})], { answers: [true], terminal: "t1" }),
);

// 3. a risky hook: the person says no, the stage stays
const H = "20261208-deploy";
await scenario("03-hook-refused", [`blog/${H}`], () =>
	run("owner", BLOG, [call("req_update", { id: H, status: "planning", title: "部署", note: "n" }), call("stage_done", { id: H })], { answers: [true, false], terminal: "t3" }),
);

// 4. two projects at once, and the dispatcher's view of both
const W = "20261208-login";
const D = "20261208-guide";
await scenario("04-multi-project", [`web/${W}`, `docs/${D}`], async () => [
	...(await run(
		"owner",
		WEB,
		[
			call("req_update", { id: W, status: "planning", title: "登入", note: "n" }),
			call("req_define", { id: W, goal: "能登入", guardrails: [], done: ["能登入"], checks: [], constraints: [] }),
			call("req_worktree", { id: W }),
			() => {
				work("web", W, "login.rb", 10);
				return call("open_pr", { id: W, env: "staging", title: "登入", body: "b" });
			},
		],
		{ answers: [true, true], terminal: "t4" },
	)),
	...(await run("owner", DOCS, [call("req_update", { id: D, status: "planning", title: "使用說明", note: "n" })], { terminal: "t5" })),
	...(await run("dispatcher", ROOT, [call("projects_list", {}), call("board", { view: "attention" })], { terminal: "t1" })),
]);

// 5. backpressure: a limit of 1, one PR already waits (web), the next one is refused; the reminder
const B = "20261208-search";
process.env.PI_ATRIUM_MAX_AWAITING = "1";
await scenario("05-backpressure", [`docs/${B}`], async () => [
	...(await run(
		"owner",
		DOCS,
		[
			call("req_update", { id: B, status: "planning", title: "搜尋", note: "n" }),
			call("req_define", { id: B, goal: "能搜尋", guardrails: [], done: ["能搜尋"], checks: [], constraints: [] }),
			call("req_worktree", { id: B }),
			() => {
				work("docs", B, "search.md", 5);
				return call("open_pr", { id: B, env: "staging", title: "搜尋", body: "b" });
			},
		],
		{ answers: [true, true], terminal: "t5" },
	)),
	...(await run("dispatcher", ROOT, [call("board", { view: "attention" })], { terminal: "t1" })),
]);
delete process.env.PI_ATRIUM_MAX_AWAITING;

// 6. a task: started, delivered, accepted
const K = "20261208-nas-report";
await scenario("06-task", [`_tasks/${K}`], async () => [
	...(await run("dispatcher", ROOT, [call("task_start", { title: "NAS 報告", brief: "查 NAS 硬碟狀態", kind: "ops", id: K })], { terminal: "t1" })),
	...(await run(
		"assistant",
		`${T}/tasks/${K}`,
		[call("write", { path: "RESULT.md", content: "# NAS 報告\n都正常\n" }), call("task_update", { status: "delivered", note: "都正常" })],
		{ terminal: "t6" },
	)),
	...(await run("dispatcher", ROOT, [call("task_accept", { id: K })], { answers: [true], terminal: "t1" })),
]);

console.log(failures ? `\n${failures} FAILED` : "\nALL PASSED");
process.exit(failures ? 1 : 0);

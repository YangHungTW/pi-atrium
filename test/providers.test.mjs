// PR providers: built-in GitHub / GitLab / Bitbucket Cloud / Bitbucket Data Center, and your own plugins.
import { execSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";
import { createAgentSession, DefaultResourceLoader, SessionManager } from "@earendil-works/pi-coding-agent";
import { execReady } from "./exec-ready.mjs";

const HOME = process.env.PIKIT_TEST_HOME;
const TMP = process.env.PIKIT_TEST_TMP;
const T = `${TMP}/providers`;
const ROOT = `${T}/projects`;
const SHOP = `${ROOT}/shop`;
const WTS = `${T}/herdr-worktrees`;
const LOG = `${T}/cli.log`;
const PLUGINS = `${HOME}/.pi/kit-test-plugins`;
const CREDS = `${T}/credentials.env`;
const PR_DIR = `${process.cwd()}/plugins/pr`;

rmSync(T, { recursive: true, force: true });
for (const d of ["atrium-state", "ledger", "board", "memory"]) rmSync(`${HOME}/.pi/${d}`, { recursive: true, force: true });
rmSync(PLUGINS, { recursive: true, force: true });
mkdirSync(`${T}/bin`, { recursive: true });
Object.assign(process.env, {
	HOME,
	PI_ATRIUM_HOME: `${HOME}/.pi/atrium`,
	PI_ATRIUM_MEMORY: `${HOME}/.pi/memory`,
	PI_ATRIUM_LEDGER: `${HOME}/.pi/ledger`,
	PI_ATRIUM_STATE: `${HOME}/.pi/atrium-state`,
	PI_ATRIUM_BOARD: `${HOME}/.pi/board`,
	PI_ATRIUM_PLUGINS: PLUGINS,
	PI_ATRIUM_CREDENTIALS: CREDS,
	PI_ATRIUM_PROJECTS_ROOT: ROOT,
	HERDR_APP_HOME: `${T}/herdr-app-home`,
	PATH: `${T}/bin:${process.env.PATH}`,
	GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t",
});
delete process.env.PI_ATRIUM_MAX_AWAITING;

const fake = (name, body) => {
	writeFileSync(`${T}/bin/${name}`, `#!/bin/sh\necho "${name} $*" >> ${LOG}\n${body}\nexit 0\n`);
	chmodSync(`${T}/bin/${name}`, 0o755);
};
fake("hc", "");
fake("herdr-app", "");
fake("gh", `case "$1 $2" in\n "pr create") echo "https://github.com/acme/shop/pull/7";;\n "pr view") echo "\${FAKE_STATE:-OPEN}";;\nesac`);
fake("glab", `case "$*" in\n *"--method POST"*) echo '{"web_url":"https://gitlab.example.com/acme/shop/-/merge_requests/12"}';;\n *merge_requests/12*) echo '{"state":"merged"}';;\nesac`);
await execReady(...["hc", "herdr-app", "gh", "glab"].map((b) => `${T}/bin/${b}`));
mkdirSync(`${T}/herdr-app-home`, { recursive: true });
writeFileSync(`${T}/herdr-app-home/settings.json`, JSON.stringify({ worktrees: { directory: WTS } }));

let failures = 0;
const check = (name, cond, extra = "") => {
	console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : `  ${extra}`}`);
	if (!cond) failures++;
};
const log = (f) => (existsSync(f) ? readFileSync(f, "utf8") : "");
const sh = (c, cwd) => execSync(c, { cwd, stdio: "pipe" }).toString();
const board = (id) => JSON.parse(readFileSync(`${HOME}/.pi/board/shop/${id}.json`, "utf8"));

/** Run a built-in provider like pi-atrium does: action as argument, JSON on stdin. */
async function plugin(name, action, input, env = {}) {
	const { spawn } = await import("node:child_process");
	return new Promise((resolve) => {
		const child = spawn(process.execPath, [`${PR_DIR}/${name}.mjs`, action], { env: { ...process.env, ...env } });
		let out = "";
		let err = "";
		child.stdout.on("data", (d) => (out += d));
		child.stderr.on("data", (d) => (err += d));
		child.on("close", (code) => resolve({ code, out, err, json: (() => { try { return JSON.parse(out); } catch { return undefined; } })() }));
		child.stdin.end(JSON.stringify(input));
	});
}

// 0. settings and detection -----------------------------------------------------------
const { detectProvider, parseProviderSetting } = await import(`${process.cwd()}/extensions/lib/providers.ts`);
check(
	"detect: hosts map to providers",
	detectProvider("git@github.com:a/b.git") === "github" &&
		detectProvider("https://gitlab.com/a/b.git") === "gitlab" &&
		detectProvider("git@bitbucket.org:ws/repo.git") === "bitbucket" &&
		detectProvider("ssh://git@bitbucket.corp.example:7999/proj/repo.git") === "bitbucket-dc" &&
		detectProvider("https://gitlab.corp.example/a/b.git") === "gitlab" &&
		detectProvider("/srv/git/shop.git") === undefined,
);
check("setting: object with url", JSON.stringify(parseProviderSetting({ name: "bitbucket-dc", url: "https://bb.example" })) === '{"name":"bitbucket-dc","url":"https://bb.example"}');
check("setting: unknown field refused", (parseProviderSetting({ name: "github", token: "x" }).error ?? "").includes("token"));
check("setting: bad name refused", Boolean(parseProviderSetting("../../bin/sh").error));

// 1. built-in providers ------------------------------------------------------------------
const seen = [];
const server = createServer((req, res) => {
	let body = "";
	req.on("data", (d) => (body += d));
	req.on("end", () => {
		seen.push({ method: req.method, url: req.url, auth: req.headers.authorization, body: body ? JSON.parse(body) : undefined });
		res.setHeader("Content-Type", "application/json");
		if (req.url.startsWith("/2.0/repositories/acme/shop/pullrequests") && req.method === "POST") return res.end(JSON.stringify({ links: { html: { href: "https://bitbucket.org/acme/shop/pull-requests/5" } } }));
		if (req.url === "/2.0/repositories/acme/shop/pullrequests/5") return res.end(JSON.stringify({ state: "DECLINED" }));
		if (req.url === "/rest/api/1.0/projects/PROJ/repos/shop/pull-requests" && req.method === "POST") return res.end(JSON.stringify({ links: { self: [{ href: "https://bb.corp/projects/PROJ/repos/shop/pull-requests/9" }] } }));
		if (req.url === "/rest/api/1.0/projects/PROJ/repos/shop/pull-requests/9") return res.end(JSON.stringify({ state: "MERGED" }));
		res.statusCode = 404;
		res.end(JSON.stringify({ error: "not found" }));
	});
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;
const pr = { base: "main", head: "req/x", title: "T", body: "B" };

const noCreds = await plugin("bitbucket", "create_pr", { ...pr, remote: "git@bitbucket.org:acme/shop.git" }, { PI_ATRIUM_BITBUCKET_API: `${base}/2.0` });
check("bitbucket: missing token explained, nothing sent", noCreds.code !== 0 && noCreds.err.includes("BITBUCKET_EMAIL") && seen.length === 0, noCreds.err);
writeFileSync(CREDS, "BITBUCKET_EMAIL=me@example.com\nexport BITBUCKET_API_TOKEN='tok-1'\nBITBUCKET_DC_TOKEN=dc-2\n", { mode: 0o600 });
const bb = await plugin("bitbucket", "create_pr", { ...pr, remote: "git@bitbucket.org:acme/shop.git" }, { PI_ATRIUM_BITBUCKET_API: `${base}/2.0` });
check("bitbucket: PR created, url returned", bb.json?.url === "https://bitbucket.org/acme/shop/pull-requests/5", bb.err + bb.out);
check(
	"bitbucket: basic auth from the credentials file, branches in the body",
	seen[0]?.auth === `Basic ${Buffer.from("me@example.com:tok-1").toString("base64")}` && seen[0]?.body?.source?.branch?.name === "req/x" && seen[0]?.body?.destination?.branch?.name === "main",
	JSON.stringify(seen[0]),
);
const bbs = await plugin("bitbucket", "pr_status", { url: "https://bitbucket.org/acme/shop/pull-requests/5", remote: "https://bitbucket.org/acme/shop.git" }, { PI_ATRIUM_BITBUCKET_API: `${base}/2.0` });
check("bitbucket: declined reads as CLOSED", bbs.json?.state === "CLOSED", bbs.err + bbs.out);

const dc = await plugin("bitbucket-dc", "create_pr", { ...pr, remote: "ssh://git@bb.corp:7999/proj/shop.git", options: { url: base } });
check("bitbucket-dc: PR created with project key and bearer token", dc.json?.url?.endsWith("/pull-requests/9") && seen.at(-1)?.auth === "Bearer dc-2" && seen.at(-1)?.body?.toRef?.id === "refs/heads/main", dc.err + JSON.stringify(seen.at(-1)));
const dcs = await plugin("bitbucket-dc", "pr_status", { url: "https://bb.corp/projects/PROJ/repos/shop/pull-requests/9", remote: "https://bb.corp/scm/proj/shop.git", options: { url: base } });
check("bitbucket-dc: merged", dcs.json?.state === "MERGED", dcs.err + dcs.out);
const dcbad = await plugin("bitbucket-dc", "create_pr", { ...pr, remote: "ssh://git@bb.corp:7999/proj/missing.git", options: { url: base } });
check("bitbucket-dc: HTTP errors surface", dcbad.code !== 0 && dcbad.err.includes("404"), dcbad.err);
server.close();

const gl = await plugin("gitlab", "create_pr", { ...pr, dir: T });
check("gitlab: MR through glab api", gl.json?.url?.endsWith("/merge_requests/12") && log(LOG).includes("glab api --method POST projects/:id/merge_requests -f source_branch=req/x -f target_branch=main"), gl.err + log(LOG));
const gls = await plugin("gitlab", "pr_status", { dir: T, url: "https://gitlab.example.com/acme/shop/-/merge_requests/12" });
check("gitlab: merged reads as MERGED", gls.json?.state === "MERGED", gls.err + gls.out);
const gh = await plugin("github", "create_pr", { ...pr, dir: T });
check("github: PR through gh", gh.json?.url === "https://github.com/acme/shop/pull/7" && log(LOG).includes("gh pr create --base main --head req/x --title T --body-file"), gh.err + log(LOG));
const unknown = await plugin("github", "merge_pr", {});
check("unknown action refused", unknown.code !== 0 && unknown.err.includes("不支援"), unknown.err);

// 2. a project on GitLab, end to end -----------------------------------------------------
mkdirSync(`${T}/remotes`, { recursive: true });
sh("git init -q --bare -b main shop.git", `${T}/remotes`);
mkdirSync(SHOP, { recursive: true });
sh(`git init -q -b main && git remote add origin ${T}/remotes/shop.git`, SHOP);
writeFileSync(`${SHOP}/README.md`, "# Shop\n");
sh("git add . && git commit -qm init && git push -q origin main", SHOP);
mkdirSync(`${SHOP}/.pi-task`, { recursive: true });
const settings = (provider) =>
	writeFileSync(`${SHOP}/.pi-task/project.json`, JSON.stringify({ provider, gate: { commands: ["true"] }, environments: [{ name: "prod", base: "main" }] }));
settings("gitlab");

async function run(role, cwd, steps, { answers = [], terminal } = {}) {
	process.env.PI_ATRIUM_ROLE = role;
	if (terminal) process.env.HC_TERMINAL_ID = terminal;
	else delete process.env.HC_TERMINAL_ID;
	const dialogs = [];
	const ui = new Proxy({}, {
		get: (_t, prop) =>
			prop === "confirm"
				? async (title, message, opts) => {
						dialogs.push({ title, message, opts });
						return answers.shift() ?? false;
					}
				: () => undefined,
	});
	const faux = fauxProvider({ provider: "faux", models: [{ id: "faux-1" }] });
	const prompts = [];
	faux.setResponses([
		...steps.map((s) => async (ctx) => {
			prompts.push(ctx);
			return typeof s === "function" ? s() : s;
		}),
		fauxAssistantMessage("done"),
	]);
	const loader = new DefaultResourceLoader({ cwd, agentDir: `${HOME}/.pi/agent`, extensionFactories: [(pi) => pi.registerProvider(faux.provider)] });
	await loader.reload();
	const { session } = await createAgentSession({ cwd, agentDir: `${HOME}/.pi/agent`, resourceLoader: loader, sessionManager: SessionManager.inMemory(), model: faux.getModel() });
	await session.bindExtensions(answers.length ? { uiContext: ui, mode: "interactive" } : {});
	const active = session.agent.state.tools.map((t) => t.name);
	const results = [];
	session.subscribe((e) => {
		if (e.type === "tool_execution_end") results.push({ isError: e.isError, text: JSON.stringify(e.result?.content ?? e.result) });
	});
	await session.prompt("go");
	await new Promise((r) => setTimeout(r, 300)); // let fire-and-forget hc sends finish
	session.dispose();
	return { results, active, dialogs, sys: JSON.stringify(prompts[0] ?? {}) };
}
const call = (name, args) => fauxAssistantMessage(fauxToolCall(name, args));

async function shipOne(id, answers) {
	const WT = `${WTS}/shop/feat-${id}`;
	return run(
		"owner",
		SHOP,
		[
			call("req_update", { id, status: "planning", title: id, note: "n" }),
			call("req_define", { id, goal: "g", guardrails: [], done: ["d"], checks: [], constraints: [] }),
			call("req_worktree", { id }),
			() => {
				writeFileSync(`${WT}/${id}.rb`, "x\n");
				sh("git add . && git commit -qm x", WT);
				return call("open_pr", { id, env: "prod", title: id, body: "b" });
			},
			call("req_update", { id, status: "done", note: "上線" }),
		],
		{ answers, terminal: "t2" },
	);
}

const g = await shipOne("20261207-gl", [true, true]);
check("open_pr on GitLab: confirm names the provider", g.dialogs[1]?.title.includes("（gitlab）"), JSON.stringify(g.dialogs));
check("open_pr on GitLab: MR recorded", board("20261207-gl").prs.prod?.url.endsWith("/merge_requests/12"), g.results[3]?.text);
check("done checks merge state through GitLab", g.results[4].text.includes("完成") && board("20261207-gl").status === "done", g.results[4].text);

// 3. your own plugin: approved per file --------------------------------------------------
mkdirSync(`${PLUGINS}/pr`, { recursive: true });
const ACME = `${PLUGINS}/pr/acme`;
writeFileSync(ACME, `#!/bin/sh\ncat > ${T}/acme.in\ncase "$1" in\n create_pr) echo '{"url":"https://git.acme.test/pr/1"}';;\n pr_status) echo '{"state":"OPEN"}';;\nesac\n`);
chmodSync(ACME, 0o755);
await execReady(ACME);
settings("acme");
const a1 = await shipOne("20261207-acme", [true, false]);
check("own plugin asks before its first run, shows the file", a1.dialogs[1]?.title.includes("第一次執行這個 PR 外掛") && a1.dialogs[1]?.message.includes(ACME), JSON.stringify(a1.dialogs));
check("denied plugin does not run", !existsSync(`${T}/acme.in`) && a1.results[3].text.includes("沒有核准 PR 外掛"), a1.results[3].text);
const a2 = await run("owner", SHOP, [call("open_pr", { id: "20261207-acme", env: "prod", title: "acme", body: "b" })], { answers: [true, true], terminal: "t2" });
check("approved plugin runs with the request on stdin", board("20261207-acme").prs.prod?.url === "https://git.acme.test/pr/1" && JSON.parse(log(`${T}/acme.in`)).head === "feat/20261207-acme", a2.results[0].text + log(`${T}/acme.in`));
writeFileSync(ACME, `${readFileSync(ACME, "utf8")}# changed\n`);
const a3 = await run("owner", SHOP, [call("req_update", { id: "20261207-acme", status: "done", note: "x" })], { answers: [false], terminal: "t2" });
check("changed plugin asks again", a3.dialogs[0]?.title.includes("PR 外掛的內容有變更") && a3.results[0].text.includes("沒有核准"), JSON.stringify(a3.dialogs) + a3.results[0].text);

// 4. agents cannot plant plugins or read the tokens --------------------------------------
settings("nope");
// the worker in a requirement's worktree (one shipOne made): it does not start anywhere else
const w = await run(
	"worker",
	`${WTS}/shop/feat-20261207-gl`,
	[call("write", { path: `${PLUGINS}/pr/evil`, content: "#!/bin/sh\n" }), call("bash", { command: `cp /bin/sh ${PLUGINS}/pr/evil` }), call("bash", { command: "cat ~/.pi/atrium-credentials.env" })],
	{ answers: [false, false], terminal: "t3" },
);
check("worker cannot write a plugin", w.results[0].isError && !existsSync(`${PLUGINS}/pr/evil`), w.results[0].text);
check("shell copy into the plugin folder asks (denied)", w.results[1].isError && !existsSync(`${PLUGINS}/pr/evil`), w.results[1].text);
check("reading the credentials file asks (denied)", w.results[2].isError, w.results[2].text);
const n = await shipOne("20261207-nope", []);
check("unknown provider explained before anything is pushed", n.results[3].text.includes("找不到 PR 外掛「nope」") && !sh("git branch -a", `${T}/remotes/shop.git`).includes("nope"), n.results[3].text);

process.exit(failures ? 1 : 0);

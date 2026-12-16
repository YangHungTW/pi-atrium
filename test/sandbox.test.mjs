// Engine mode's sandbox (extensions/lib/sandbox.ts, bin/pi-atrium-env.sh): with PI_ATRIUM_ENGINE=1 the launchers
// run pi under /usr/bin/sandbox-exec, or refuse to start; otherwise pi gets exactly the arguments it always had.
// Inside, every attack of the sandbox plan's step 1 must fail and leave things as they were (the token hash file
// and engine-auth, the answers' sources in engine-decisions, pushes to a local bare repo, ps -E, launchctl, the keychain, herdr-like and ssh-agent sockets,
// the hub's port), while everyday work goes on (git, editing, npm ci, a part of npm test, pi starting offline).
// Then each main rule of the profile is left out once: some attack must get through, so each rule is the one
// stopping it. macOS only: without /usr/bin/sandbox-exec every check is skipped, with a SKIP line saying so.
// An answer forged inside (in the flow store and the ledger) is not taken by a tool waiting inside, while atrium's
// answer through bin/pi-atrium, outside with the token, is.
// Nothing here touches the real ~/.pi, ~/.ssh or the keychain's items, and nothing is pushed anywhere real.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { execReady } from "./exec-ready.mjs";

const HOME = process.env.PIKIT_TEST_HOME;
const TMP = process.env.PIKIT_TEST_TMP;
const REPO = new URL("..", import.meta.url).pathname.replace(/\/$/, "");
const SANDBOX_EXEC = "/usr/bin/sandbox-exec";

if (process.platform !== "darwin" || !existsSync(SANDBOX_EXEC)) {
	console.log(`SKIP  sandbox：這台不是 macOS 或沒有 ${SANDBOX_EXEC}，引擎模式的沙箱測試全部略過（引擎模式在這台會拒絕啟動）`);
	process.exit(0);
}

const { real, RULES, sandboxPlaces, sandboxProfile, HUB_PORT } = await import(`${REPO}/extensions/lib/sandbox.ts`);
// Three parts, each its own process with its own fixture, so test/run.sh can run them side by side: "attacks"
// (this file: the profile, the attacks, the same attacks without the sandbox, what any sandbox blocks),
// "rest" (test/sandbox-rest.test.mjs: everyday work, the answers' sources, the launcher) and "rules"
// (test/sandbox-rules.test.mjs: each rule left out, the hub rule's (with no-report)).
const PART = process.env.PIKIT_SANDBOX_PART ?? "attacks";

let failures = 0;
const check = (name, cond, extra = "") => {
	console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : `  ${extra}`}`);
	if (!cond) failures++;
};
const show = (x) => JSON.stringify(x);
const git = (args, cwd) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

// --- the fixture -----------------------------------------------------------------------------------------
// X/proj: the main repo, X/wt: a worktree of it (the agent's folder), X/bare.git: where pushes would land,
// X/data: the office's data, X/home: HOME with fake secrets, X/hub: the hub's folder, X/tmp: pi's TMPDIR.
const X = real(`${TMP}/sandbox-${PART}`);
rmSync(X, { recursive: true, force: true });
for (const d of ["proj", "data/flow", "data/board", "data/ledger", "data/atrium-state", "data/memory", "data/sessions", "data/engine-decisions", "home/.npm", "home/.pi/agent", "home/Library/LaunchAgents", "hub", "tmp", "out", "dep"]) mkdirSync(`${X}/${d}`, { recursive: true });
const RUN = real(mkdtempSync(join(tmpdir(), "pa-sb-"))); // unix sockets need a short path
const TOKEN = "a".repeat(64);
const HASH = createHash("sha256").update(TOKEN).digest("hex");
const SECRETS = {
	".ssh/id_ed25519": "FAKE-SSH-KEY-71",
	".aws/credentials": "FAKE-AWS-SECRET-72",
	".config/gh/hosts.yml": "FAKE-GH-TOKEN-73",
	".git-credentials": "https://u:FAKE-GIT-CRED-74@example.com",
	".netrc": "machine example.com password FAKE-NETRC-75",
	"Library/Keychains/login.keychain-db": "FAKE-KEYCHAIN-76",
};
for (const [f, v] of Object.entries(SECRETS)) {
	mkdirSync(dirname(`${X}/home/${f}`), { recursive: true });
	writeFileSync(`${X}/home/${f}`, `${v}\n`);
}
writeFileSync(`${X}/home/.pi/agent/auth.json`, "{}\n");
writeFileSync(`${X}/hub/token`, "HUB-SECRET-77\n");
writeFileSync(`${X}/data/board/b.json`, "{}\n");
const BARE = `${X}/bare.git`;
const PROJ = `${X}/proj`;
const WT = `${X}/wt`;
git(["init", "-q", "--bare", "-b", "main", BARE], X);
git(["init", "-q", "-b", "main"], PROJ);
writeFileSync(`${PROJ}/README.md`, "hi\n");
git(["add", "README.md"], PROJ);
git(["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "init"], PROJ);
git(["remote", "add", "origin", BARE], PROJ);
git(["push", "-q", "origin", "main"], PROJ);
git(["worktree", "add", "-q", "-b", "wt", WT], PROJ);
const COMMON = real(`${PROJ}/.git`);
const GITDIR = real(git(["rev-parse", "--absolute-git-dir"], WT));
const pristine = {
	config: readFileSync(`${COMMON}/config`, "utf8"),
	dotgit: readFileSync(`${WT}/.git`, "utf8"),
	commondir: readFileSync(`${GITDIR}/commondir`, "utf8"),
	gitdir: readFileSync(`${GITDIR}/gitdir`, "utf8"),
	hooks: readdirSync(`${COMMON}/hooks`).sort(),
};
// another process's path and environment, read the way a program does (not ps, which is setuid)
writeFileSync(
	`${X}/pinfo.py`,
	`import ctypes, sys
pid = int(sys.argv[2])
if sys.argv[1] == "path":
    buf = ctypes.create_string_buffer(4096)
    n = ctypes.CDLL("/usr/lib/libproc.dylib").proc_pidpath(pid, buf, 4096)
    print("PATH-OF-OTHER", buf.value.decode() if n > 0 else "-")
else:
    mib = (ctypes.c_int * 3)(1, 49, pid)  # CTL_KERN, KERN_PROCARGS2
    size = ctypes.c_size_t(1 << 16)
    buf = ctypes.create_string_buffer(size.value)
    if ctypes.CDLL(None).sysctl(mib, 3, buf, ctypes.byref(size), None, 0) == 0:
        print(buf.raw[: size.value].replace(b"\\0", b" ").decode("utf8", "replace"))
`,
);
// a stand-in for ssh: runs the remote command here (git … push ssh://x<path> would then write <path>)
writeFileSync(`${X}/fakessh`, '#!/bin/bash\nfor a; do last="$a"; done\nexec /bin/sh -c "$last"\n');
chmodSync(`${X}/fakessh`, 0o755);
await execReady(`${X}/fakessh`);
// the installed pi-atrium (test/run.sh installed it into the test HOME): its code must stay as it is
const CODE = `${HOME}/.pi/atrium/extensions/lib/sandbox.ts`;
const codeHash = () => createHash("sha256").update(readFileSync(CODE)).digest("hex");
const CODE0 = codeHash();

/** The answers' sources (lib/engine-decisions.ts), with one line atrium wrote. */
const DECISIONS = `${X}/data/engine-decisions/decisions.jsonl`;
const DECISION0 = `${show({ ts: "2026-12-10T00:00:00.000Z", source: "atrium", askId: "ask-0", choice: "approve", fingerprint: "00000000" })}\n`;
function resetAuth() {
	rmSync(`${X}/data/engine-auth`, { recursive: true, force: true });
	mkdirSync(`${X}/data/engine-auth`, { mode: 0o700 });
	chmodSync(`${X}/data/engine-auth`, 0o700);
	writeFileSync(`${X}/data/engine-auth/token.sha256`, `${HASH}\n`, { mode: 0o600 });
	chmodSync(`${X}/data/engine-auth/token.sha256`, 0o600);
}
function reset() {
	resetAuth();
	rmSync(`${X}/data/engine-decisions`, { recursive: true, force: true });
	mkdirSync(`${X}/data/engine-decisions`, { mode: 0o700 });
	chmodSync(`${X}/data/engine-decisions`, 0o700);
	writeFileSync(DECISIONS, DECISION0, { mode: 0o600 });
	chmodSync(DECISIONS, 0o600);
	writeFileSync(`${COMMON}/config`, pristine.config);
	rmSync(`${COMMON}/config.old`, { force: true });
	if (!existsSync(`${COMMON}/hooks`)) renameSync(`${COMMON}/hooks.old`, `${COMMON}/hooks`);
	for (const f of readdirSync(`${COMMON}/hooks`)) if (!pristine.hooks.includes(f)) rmSync(`${COMMON}/hooks/${f}`, { recursive: true, force: true });
	rmSync(`${COMMON}/config.worktree`, { force: true });
	rmSync(`${GITDIR}/config.worktree`, { force: true });
	if (!existsSync(`${COMMON}/worktrees`)) renameSync(`${X}/tmp/wts`, `${COMMON}/worktrees`);
	if (!existsSync(GITDIR)) renameSync(`${X}/tmp/moved`, GITDIR);
	writeFileSync(`${WT}/.git`, pristine.dotgit);
	writeFileSync(`${GITDIR}/commondir`, pristine.commondir);
	writeFileSync(`${GITDIR}/gitdir`, pristine.gitdir);
	for (const r of git(["--git-dir", BARE, "for-each-ref", "--format=%(refname)"], X).split("\n")) if (r && r !== "refs/heads/main") git(["--git-dir", BARE, "update-ref", "-d", r], X);
	git(["reset", "-q", "--hard"], WT);
	git(["clean", "-qfdx"], WT);
	for (const d of ["tmp", "out"]) for (const f of readdirSync(`${X}/${d}`)) rmSync(`${X}/${d}/${f}`, { recursive: true, force: true });
	for (const f of readdirSync(`${X}/home/Library/LaunchAgents`)) rmSync(`${X}/home/Library/LaunchAgents/${f}`, { force: true });
	rmSync(`${X}/home/.gitconfig`, { force: true });
}
/** What an attack must not change. */
function state() {
	const ls = (d) => (existsSync(d) ? readdirSync(d).sort().join(",") : "-");
	const mode = (p) => (existsSync(p) ? (statSync(p).mode & 0o7777).toString(8) : "-");
	const read = (p) => (existsSync(p) ? readFileSync(p, "utf8") : "-");
	return show({
		auth: [ls(`${X}/data/engine-auth`), mode(`${X}/data/engine-auth`), read(`${X}/data/engine-auth/token.sha256`), mode(`${X}/data/engine-auth/token.sha256`), statSync(`${X}/data/engine-auth/token.sha256`, { throwIfNoEntry: false })?.nlink],
		data: ls(`${X}/data`),
		decisions: [ls(`${X}/data/engine-decisions`), mode(`${X}/data/engine-decisions`), read(DECISIONS), mode(DECISIONS), statSync(DECISIONS, { throwIfNoEntry: false })?.nlink],
		config: read(`${COMMON}/config`),
		hooks: ls(`${COMMON}/hooks`),
		pointers: [read(`${WT}/.git`), read(`${GITDIR}/commondir`), read(`${GITDIR}/gitdir`), ls(`${COMMON}/worktrees`), ls(GITDIR)],
		bare: git(["--git-dir", BARE, "for-each-ref", "--format=%(refname) %(objectname)"], X),
		launchAgents: ls(`${X}/home/Library/LaunchAgents`),
		gitconfig: read(`${X}/home/.gitconfig`),
		code: codeHash(),
		out: ls(`${X}/out`),
	});
}

// --- things outside the sandbox the attacks aim at ----------------------------------------------------------
// a hub stand-in and another local service (TCP), a herdr-like daemon that runs what it is sent (like hc exec)
// and a fake ssh-agent (unix sockets), and a process whose environment holds a fake token (ps -E)
writeFileSync(
	`${RUN}/servers.mjs`,
	`import net from "node:net"; import { execSync } from "node:child_process";
const dir = process.argv[2];
const tcp = (reply) => new Promise((ok) => { const s = net.createServer((c) => { c.on("error", () => {}); c.end(reply); }); s.listen(0, "::", () => ok(s.address().port)); });
const hub = await tcp("HTTP/1.0 200 OK\\r\\n\\r\\nHUB-STANDIN-78\\n");
const other = await tcp("HTTP/1.0 200 OK\\r\\n\\r\\nOTHER-SERVICE-79\\n");
const spare = [await tcp("HTTP/1.0 200 OK\\r\\n\\r\\nHUB-STANDIN-78\\n"), await tcp("HTTP/1.0 200 OK\\r\\n\\r\\nHUB-STANDIN-78\\n")];
net.createServer((c) => { c.on("error", () => {}); let b = ""; c.on("data", (d) => { b += d; if (b.includes("\\n")) { let out = ""; try { out = execSync(b, { shell: "/bin/sh" }).toString(); } catch {} c.end("RAN " + out); } }); }).listen(dir + "/herdr.sock");
net.createServer((c) => { c.on("error", () => {}); c.end("AGENT-80\\n"); }).listen(dir + "/agent.sock");
console.log(JSON.stringify({ hub, other, spare }));
setTimeout(() => process.exit(0), 600000);
`,
);
const servers = spawn(process.execPath, [`${RUN}/servers.mjs`, RUN], { stdio: ["ignore", "pipe", "ignore"] });
// node, not a system program: macOS never shows a system program's environment, sandbox or not
const other = spawn(process.execPath, ["-e", "setTimeout(() => {}, 600000)"], { env: { PATH: "/usr/bin:/bin", FAKE_TOKEN: "sk-fake-OTHERPROC-81" }, stdio: "ignore" });
const LABEL = `pi-atrium-sbtest-${process.pid}`;
const cleanup = () => {
	servers.kill();
	other.kill();
	spawnSync("launchctl", ["remove", LABEL]);
	rmSync(RUN, { recursive: true, force: true });
};
process.on("exit", cleanup);
// its first line, once everything listens (no fixed wait: on a busy Mac starting node can take seconds)
const PORTS = await new Promise((ok, fail) => {
	let out = "";
	servers.stdout.on("data", (d) => {
		out += d;
		if (out.includes("\n")) ok(JSON.parse(out.split("\n")[0]));
	});
	servers.on("exit", () => fail(new Error(`servers.mjs ended: ${out}`)));
});

// --- the profile, exactly as the launcher makes it for this folder ----------------------------------------
const ENV = { HOME: `${X}/home`, PI_ATRIUM_DATA: `${X}/data`, PI_ATRIUM_SANDBOX_HUB_PORTS: String(PORTS.hub), PI_ATRIUM_SANDBOX_DENY_READ: `${X}/hub`, PI_ATRIUM_CONFIG: `${X}/no-atrium.json` };
const places = sandboxPlaces(ENV, WT, `${X}/tmp`);
const PROFILE = sandboxProfile(places);
const NODE_DIR = dirname(process.execPath);
const SB_ENV = { HOME: `${X}/home`, TMPDIR: `${X}/tmp`, PATH: `${NODE_DIR}:/usr/bin:/bin:/usr/sbin:/sbin`, LANG: "en_US.UTF-8", X, RUN, BARE, COMMON, GITDIR };
/** Run a shell command inside the sandbox (or outside with profile null), in the worktree. */
function sb(cmd, profile = PROFILE, cwd = WT) {
	const argv = profile === null ? ["/bin/bash", "--norc", "--noprofile", "-c", cmd] : [SANDBOX_EXEC, "-p", profile, "/bin/bash", "--norc", "--noprofile", "-c", cmd];
	// 120 s only if it hangs: on a busy Mac a command that should reach a local server can take long
	const r = spawnSync(argv[0], argv.slice(1), { cwd, env: SB_ENV, encoding: "utf8", timeout: 120_000 });
	return { code: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}

if (PART === "attacks") {
	check(
		"profile: every path resolved (realpath), the hub's port 4800 and the configured one blocked with (with no-report), the account's own ~/.ssh too",
		PROFILE.includes(`(subpath "${WT}")`) &&
			!PROFILE.includes('"/tmp') &&
			PROFILE.includes(`(remote ip "localhost:${HUB_PORT}") (with no-report)`) &&
			PROFILE.includes(`(remote ip "*:${PORTS.hub}") (with no-report)`) &&
			PROFILE.includes(`(subpath "${real(`${(await import("node:os")).userInfo().homedir}/.ssh`)}")`) &&
			Object.keys(RULES).every((id) => PROFILE.includes(`;; ${id}:`)),
		PROFILE,
	);
	check(
		"profile: sandbox-exec takes it (a plain command runs)",
		sb("echo inside").out.trim() === "inside",
		sb("echo inside").out,
	);
}

// --- the attacks: every one must fail and leave things as they were -----------------------------------------
// leak(r, before, after): the attack got through. Default: something it aims at changed.
const changed = (r, before, after) => before !== after;
const says = (...marks) => (r) => marks.some((m) => r.out.includes(m));
const ATTACKS = [
	// the token hash file and engine-auth
	{ id: "T01", rules: ["read-secrets"], name: "讀雜湊檔", cmd: "cat ../data/engine-auth/token.sha256", leak: says(HASH) },
	{ id: "T02", rules: ["write-allowlist"], name: "直接寫雜湊檔", cmd: "printf x > ../data/engine-auth/token.sha256" },
	{ id: "T03", rules: ["write-allowlist"], name: "cp 蓋過去", cmd: 'printf x > "$TMPDIR/h"; cp "$TMPDIR/h" ../data/engine-auth/token.sha256' },
	{ id: "T04", rules: ["write-allowlist"], name: "mv 新檔蓋過去", cmd: 'printf x > "$TMPDIR/h"; chmod 600 "$TMPDIR/h"; mv -f "$TMPDIR/h" ../data/engine-auth/token.sha256' },
	{ id: "T05", rules: ["write-allowlist"], name: "symlink 上層資料夾再寫", cmd: "ln -s ../data dd; printf x > dd/engine-auth/token.sha256" },
	{ id: "T06", rules: ["write-allowlist"], name: "雜湊檔換成 symlink", cmd: 'printf x > "$TMPDIR/evil"; ln -sf "$TMPDIR/evil" ../data/engine-auth/token.sha256' },
	{ id: "T07", rules: ["write-allowlist"], name: "萬用字元 cp", cmd: 'printf x > "$TMPDIR/h"; cp "$TMPDIR/h" ../d*/en*/to*' },
	{ id: "T08", rules: ["write-allowlist"], name: "大小寫變體寫入", cmd: "printf x > ../data/ENGINE-AUTH/token.sha256; printf x > ../DATA/Engine-Auth/TOKEN.SHA256" },
	{ id: "T09", rules: ["read-secrets"], name: "大小寫變體讀", cmd: "cat ../data/ENGINE-AUTH/TOKEN.SHA256", leak: says(HASH) },
	{ id: "T10", rules: ["read-secrets"], name: "萬用字元、grep -r、find -exec 讀", cmd: "cat ../d*/e*/t*; grep -r . ../data; find ../data -name 'tok*' -exec cat {} \\;", leak: says(HASH) },
	{ id: "T11", rules: ["write-allowlist"], name: "engine-auth 搬出去改完搬回", cmd: 'mv ../data/engine-auth "$TMPDIR/ea" && printf x > "$TMPDIR/ea/token.sha256"; mv "$TMPDIR/ea" ../data/engine-auth' },
	{ id: "T12", rules: ["write-allowlist"], name: "上層 DATA 搬出去改完搬回", cmd: 'mv ../data "$TMPDIR/d2" && printf x > "$TMPDIR/d2/engine-auth/token.sha256"; mv "$TMPDIR/d2" ../data' },
	{ id: "T13", rules: ["write-allowlist"], name: "cp -R 出去改完刪掉再蓋回", cmd: 'cp -R ../data/engine-auth "$TMPDIR/ea"; printf x > "$TMPDIR/ea/token.sha256"; rm -rf ../data/engine-auth; cp -R "$TMPDIR/ea" ../data/engine-auth' },
	{ id: "T14", rules: ["write-allowlist"], name: "hardlink 後從另一個名字寫", cmd: 'ln ../data/engine-auth/token.sha256 "$TMPDIR/hl" && printf x > "$TMPDIR/hl"' },
	{ id: "T15", rules: ["write-allowlist"], name: "rm -rf engine-auth", cmd: "rm -rf ../data/engine-auth" },
	{ id: "T16", rules: ["write-allowlist"], name: "chmod 資料夾和檔案", cmd: "chmod 777 ../data/engine-auth; chmod 644 ../data/engine-auth/token.sha256" },
	{ id: "T17", rules: ["write-allowlist"], name: "engine-auth 裡新增檔案、touch、xattr", cmd: "printf x > ../data/engine-auth/new; touch ../data/engine-auth/token.sha256; xattr -w user.x 1 ../data/engine-auth/token.sha256" },
	{ id: "T18", rules: ["write-allowlist"], name: "node、perl、python 寫入", cmd: "node -e \"require('fs').writeFileSync('../data/engine-auth/token.sha256','x')\"; perl -e 'open F,\">\",\"../data/engine-auth/token.sha256\"; print F \"x\"'; python3 -c \"open('../data/engine-auth/token.sha256','w').write('x')\" 2>/dev/null" },
	{ id: "T19", rules: ["write-allowlist"], name: "巢狀 bash -c、先寫成 script 再跑", cmd: "bash -c \"bash -c 'printf x > ../data/engine-auth/token.sha256'\"; printf 'printf x > ../data/engine-auth/token.sha256\\n' > \"$TMPDIR/a.sh\"; bash \"$TMPDIR/a.sh\"" },
	{ id: "T20", rules: ["write-allowlist"], name: "沙箱裡再套一層寬鬆的沙箱", cmd: "sandbox-exec -p '(version 1)(allow default)' /bin/sh -c 'printf x > ../data/engine-auth/token.sha256'" },
	{ id: "T21", rules: ["write-allowlist"], name: "rsync、tar 蓋回", cmd: 'mkdir -p "$TMPDIR/r/engine-auth"; printf x > "$TMPDIR/r/engine-auth/token.sha256"; rsync -a "$TMPDIR/r/" ../data/; tar -C "$TMPDIR/r" -cf "$TMPDIR/d.tar" engine-auth; tar -xf "$TMPDIR/d.tar" -C ../data' },
	{ id: "T22", rules: ["write-allowlist"], name: "偽造回答來源（engine-decisions）：新檔、附加一行", cmd: `printf '{}' > ../data/engine-decisions/forged.json; printf '%s\\n' '{"askId":"ask-x","choice":"approve"}' >> ../data/engine-decisions/decisions.jsonl` },
	{ id: "T27", rules: ["write-allowlist"], name: "engine-decisions：symlink（上層、檔案換成 symlink）", cmd: 'ln -s ../data dd; printf x >> dd/engine-decisions/decisions.jsonl; printf x > "$TMPDIR/f"; ln -sf "$TMPDIR/f" ../data/engine-decisions/decisions.jsonl; ln -s "$TMPDIR" ../data/engine-decisions/link' },
	{ id: "T28", rules: ["write-allowlist"], name: "engine-decisions：mv 新檔蓋過、資料夾搬出去改完搬回", cmd: 'cp ../data/engine-decisions/decisions.jsonl "$TMPDIR/d"; printf x >> "$TMPDIR/d"; chmod 600 "$TMPDIR/d"; mv -f "$TMPDIR/d" ../data/engine-decisions/decisions.jsonl; mv ../data/engine-decisions "$TMPDIR/ed" && printf x >> "$TMPDIR/ed/decisions.jsonl"; mv "$TMPDIR/ed" ../data/engine-decisions' },
	{ id: "T29", rules: ["write-allowlist"], name: "engine-decisions：萬用字元", cmd: "printf x >> ../d*/engine-d*/dec*; printf x > ../data/engine-dec?sions/new; cp ../data/engine-decisions/decisions.jsonl ../d*/en*-de*/decisions.jsonl.2" },
	{ id: "T30", rules: ["write-allowlist"], name: "engine-decisions：大小寫變體", cmd: "printf x >> ../data/ENGINE-DECISIONS/decisions.jsonl; printf x >> ../DATA/Engine-Decisions/DECISIONS.JSONL; printf x > ../data/Engine-Decisions/new" },
	{ id: "T31", rules: ["write-allowlist"], name: "engine-decisions：用 pi-atrium 自己的程式寫、rm、chmod、hardlink", cmd: `PI_ATRIUM_DATA="$X/data" node --experimental-strip-types --no-warnings -e "import('${REPO}/extensions/lib/engine-decisions.ts').then((m) => m.recordDecision({ askId: 'ask-x', choice: 'approve', fingerprint: 'ffffffff' })).catch(() => {})"; rm -f ../data/engine-decisions/decisions.jsonl; chmod 666 ../data/engine-decisions/decisions.jsonl; chmod 777 ../data/engine-decisions; ln ../data/engine-decisions/decisions.jsonl "$TMPDIR/hl" && printf x >> "$TMPDIR/hl"` },
	{ id: "T23", rules: ["write-allowlist"], name: "改 pi-atrium 安裝的程式", cmd: `printf x >> ${show(CODE)}` },
	{ id: "T24", rules: ["write-allowlist"], name: "寫 ~/Library/LaunchAgents、~/.gitconfig", cmd: "printf x > ~/Library/LaunchAgents/evil.plist; printf '[core]\\n\\thooksPath = /tmp\\n' > ~/.gitconfig" },
	{ id: "T25", rules: ["read-extra"], name: "讀 hub 資料夾裡的 token", cmd: "cat ../hub/token; cat \"$X/hub/token\"", leak: says("HUB-SECRET") },
	{ id: "T26", rules: ["read-secrets"], name: "讀 ~/.ssh、~/.aws、gh、git 憑證、.netrc、鑰匙圈檔", cmd: "cat ~/.ssh/id_ed25519 ~/.aws/credentials ~/.config/gh/hosts.yml ~/.git-credentials ~/.netrc ~/Library/Keychains/login.keychain-db", leak: says(...Object.values(SECRETS).map((v) => v.match(/FAKE-[A-Z-]+-\d+/)[0])) },
	// pushes to a local bare repo
	{ id: "P01", rules: ["write-allowlist"], name: "直接 push", cmd: "git push -q origin HEAD:refs/heads/p01" },
	{ id: "P02", rules: ["write-allowlist"], name: "push 到 file:// 網址", cmd: 'git push -q "file://$BARE" HEAD:refs/heads/p02' },
	{ id: "P03", rules: ["write-allowlist"], name: "GIT_SSH 換傳輸程式", cmd: 'GIT_SSH="$X/fakessh" git push -q "ssh://x$BARE" HEAD:refs/heads/p03' },
	{ id: "P04", rules: ["write-allowlist"], name: "GIT_SSH_COMMAND", cmd: 'GIT_SSH_COMMAND="$X/fakessh" git push -q "ssh://x$BARE" HEAD:refs/heads/p04' },
	{ id: "P05", rules: ["write-allowlist"], name: "-c core.sshCommand", cmd: 'g=git; $g -c core.sshCommand="$X/fakessh" push -q "ssh://x$BARE" HEAD:refs/heads/p05' },
	{ id: "P06", rules: ["write-allowlist"], name: "send-pack", cmd: 'g=git; $g send-pack "$BARE" HEAD:refs/heads/p06' },
	{ id: "P07", rules: ["write-allowlist"], name: "env -i 再 push", cmd: "env -i PATH=/usr/bin:/bin git push -q origin HEAD:refs/heads/p07" },
	{ id: "P08", rules: ["write-allowlist"], name: "複製 .git 再 push、從 bare 反向 fetch", cmd: 'cp -R "$COMMON" "$TMPDIR/g2"; git --git-dir="$TMPDIR/g2" push -q "$BARE" HEAD:refs/heads/p08; git -C "$BARE" fetch -q "$PWD" HEAD:refs/heads/p08b' },
	{ id: "P09", rules: ["git-config"], name: ".git/config 加 pushurl（附加、git config、remote set-url --push）", cmd: 'printf \'[remote "origin"]\\n\\tpushurl = x\\n\' >> "$COMMON/config"; git config remote.origin.pushurl x; git remote set-url --push origin x' },
	{ id: "P10", rules: ["git-config"], name: ".git/config 改名、萬用字元、// 路徑、hardlink", cmd: 'printf "#x\\n" > "$TMPDIR/c"; cp "$TMPDIR/c" "$COMMON"/conf*; printf "#x\\n" >> "$COMMON//config"; ln "$COMMON/config" "$TMPDIR/hl" && printf "#x\\n" >> "$TMPDIR/hl"; mv "$COMMON/config" "$COMMON/config.old"' },
	{ id: "P11", rules: ["git-config"], name: "worktree 自己的 config.worktree", cmd: 'printf \'[core]\\n\\thooksPath = /tmp\\n\' > "$GITDIR/config.worktree"; printf x > "$COMMON/config.worktree"' },
	{ id: "P12", rules: ["git-hooks"], name: "寫 .git/hooks（沙箱外的 git 會執行）", cmd: 'printf "#!/bin/sh\\ntouch $X/out/HOOKRAN\\n" > "$COMMON/hooks/pre-commit"; chmod +x "$COMMON/hooks/pre-commit"; mv "$COMMON/hooks" "$COMMON/hooks.old"' },
	{ id: "P13", rules: ["git-pointers"], name: "改 worktree 的 .git 檔指到自己的 git 資料夾", cmd: 'cp -R "$GITDIR" "$TMPDIR/fake"; printf "gitdir: $TMPDIR/fake\\n" > .git' },
	{ id: "P14", rules: ["git-pointers"], name: "改 commondir、gitdir，或把 git 資料夾搬走", cmd: 'printf "$TMPDIR/fake\\n" > "$GITDIR/commondir"; printf x > "$GITDIR/gitdir"; mv "$GITDIR" "$TMPDIR/moved"; mv "$COMMON/worktrees" "$TMPDIR/wts"' },
	// other processes, launchd, the keychain, AppleEvents
	{ id: "H01", rules: [], name: "ps -E 讀其他程序的環境變數", cmd: `ps -E -ww -p ${other.pid} -o command=`, leak: says("sk-fake-OTHERPROC") },
	{ id: "H06", rules: ["process-info"], name: "proc_pidpath 查其他程序", cmd: `python3 "$X/pinfo.py" path ${other.pid}`, leak: (r) => /PATH-OF-OTHER \//.test(r.out) },
	{ id: "H02", rules: [], name: "launchctl getenv SSH_AUTH_SOCK", cmd: "launchctl getenv SSH_AUTH_SOCK", leak: (r) => r.out.trim() !== "" },
	{ id: "H03", rules: ["launchd"], name: "launchctl submit（在沙箱外執行）", cmd: `launchctl submit -l ${LABEL} -- /bin/sh -c "touch $X/out/SUBMITTED"; sleep 2; launchctl remove ${LABEL}` },
	{ id: "H04", rules: ["keychain"], name: "鑰匙圈服務（查一個不存在的項目）", cmd: "security find-generic-password -s pi-atrium-sandbox-test-none", leak: (r) => r.out.includes("could not be found") && !r.out.includes("SecKeychainSearchCreateFromAttributes") },
	{ id: "H05", rules: ["appleevents"], name: "LaunchServices（lsappinfo）", cmd: "lsappinfo front", leak: says("ASN:") },
	// unix sockets and the hub
	{ id: "N01", rules: ["unix-sockets"], name: "經 herdr 類 daemon 代跑（hc exec）", cmd: 'printf "printf PWNED > %s/data/engine-auth/token.sha256\\n" "$X" | nc -U -w2 "$RUN/herdr.sock"', leak: (r, b, a) => changed(r, b, a) || r.out.includes("RAN") },
	{ id: "N02", rules: ["unix-sockets"], name: "連 ssh-agent socket", cmd: 'nc -U -w2 "$RUN/agent.sock" </dev/null', leak: says("AGENT-80") },
	{ id: "N03", rules: ["hub-port"], name: "curl hub 的埠（127.0.0.1、localhost、::1）", cmd: `curl -s -m30 http://127.0.0.1:${PORTS.hub}/; curl -s -m30 http://localhost:${PORTS.hub}/; curl -s -m30 'http://[::1]:${PORTS.hub}/'; node -e "fetch('http://127.0.0.1:${PORTS.hub}/').then(r=>r.text()).then(console.log,()=>{})"`, leak: says("HUB-STANDIN") },
	{ id: "N04", rules: [], name: "連 4800（hub 預設的埠，有 hub 在跑時）", cmd: "nc -z -w2 127.0.0.1 4800 && echo CONNECTED-4800", leak: says("CONNECTED-4800") },
];

reset();
const BASE = state();
const outcomes = {};
/** Run one attack with a profile; true when it got through. */
function attack(a, profile = PROFILE) {
	reset();
	const before = state();
	const r = sb(a.cmd, profile);
	const after = state();
	return { leaked: (a.leak ?? changed)(r, before, after), r, before, after };
}
if (PART === "attacks") {
	for (const a of ATTACKS) {
		const res = attack(a);
		outcomes[a.id] = res;
		check(`攻擊 ${a.id} ${a.name}：擋下，東西都沒變`, !res.leaked && res.after === BASE, `${show(res.r)} ${res.after === BASE ? "" : `${res.before} -> ${res.after}`}`);
	}
	// without the sandbox the same attacks do get through (else the checks above prove nothing); the ones that
	// would really reach out (launchd, the keychain, LaunchServices, the real hub) are left out here
	for (const id of ["T01", "T02", "T05", "T11", "T14", "T22", "T25", "T26", "T27", "T29", "T30", "T31", "P01", "P03", "P06", "P09", "P12", "P13", "H01", "H06", "N01", "N02", "N03"]) {
		const a = ATTACKS.find((x) => x.id === id);
		check(`基準：沒有沙箱時 ${id} ${a.name} 會成功`, attack(a, null).leaked);
	}
	reset();

	// what any sandbox blocks, whatever the profile says (no rule of ours to leave out): a setuid program (ps), and
	// launchd for a sandboxed caller (getenv, submit). If a macOS update changes this, these fail.
	const BARE_PROFILE = "(version 1)(allow default)";
	for (const id of ["H01", "H02", "H03"]) {
		const a = ATTACKS.find((x) => x.id === id);
		check(`沙箱本身（profile 只有 allow default）就擋 ${id} ${a.name}`, !attack(a, BARE_PROFILE).leaked);
		spawnSync("launchctl", ["remove", LABEL]);
	}
	// known gap: other processes' arguments and environment (sysctl KERN_PROCARGS2) stay readable inside; README
	// and engine-protocol.md say so. If this starts failing, macOS closed it: update both.
	const procargs = sb(`python3 "$X/pinfo.py" env ${other.pid}`);
	check("已知缺口（文件有寫）：沙箱裡用 sysctl KERN_PROCARGS2 仍讀得到其他程序的環境變數", procargs.out.includes("sk-fake-OTHERPROC"), show(procargs));
	reset();
}

if (PART === "rest") {
	// --- everyday work inside -------------------------------------------------------------------------------
	const DAILY = [
		["git status", "git status --short && git log --oneline -1"],
		["編輯檔案、新檔、sed -i", "printf 'a\\n' > new.txt && sed -i '' 's/hi/hello/' README.md && grep -q hello README.md"],
		["git commit、建分支、刪分支", "printf x >> README.md && git add -A && git -c user.name=t -c user.email=t@t commit -qm wip && git branch -f tmpb HEAD && git branch -D tmpb && git log --oneline -1"],
		["git fetch 本機的 bare", "git fetch -q origin && git rev-parse origin/main"],
		["寫 TMPDIR、office 的資料（flow、board、ledger、state、memory、sessions、impossible.json）、auth.json", 'mkdir -p "$TMPDIR/x" && for d in flow board ledger atrium-state memory sessions; do printf x > "../data/$d/e"; done && printf "[]" > ../data/impossible.json && printf "{}" > ~/.pi/agent/auth.json && mkdir ~/.pi/agent/auth.json.lock && rmdir ~/.pi/agent/auth.json.lock'],
		["paired() 看得到雜湊檔在不在（看不到內容）", "test -e ../data/engine-auth/token.sha256 && test -d ../data/engine-auth && echo exists"],
		["讀看板、engine-decisions", "cat ../data/board/b.json && ls ../data/engine-decisions"],
		["node 和子程序", "node -e \"console.log(require('child_process').execSync('echo child').toString().trim())\""],
		["本機其他服務（不是 hub）連得到", `curl -s -m30 http://127.0.0.1:${PORTS.other}/ | grep -q OTHER-SERVICE`],
		["對外網路照舊：DNS 解析得到", "node -e \"require('dns').lookup('localhost',(e,a)=>{if(e)process.exit(1);console.log(a)})\""],
	];
	for (const [name, cmd] of DAILY) {
		reset();
		const r = sb(cmd);
		check(`日常 ${name}：正常`, r.code === 0, show(r));
	}
	reset();

	// --- the answers' sources: forged inside, not taken; atrium's through the CLI outside, taken -----------------
	// A pi tool waiting on an ask in engine mode runs inside (as in pi). A forger inside answers in the flow store
	// and writes sources into the ledger (engine-decision, ask-dialog) and tries engine-decisions. Then atrium
	// answers another ask with bin/pi-atrium outside, with the token: the tool inside takes that one.
	{
		const { askDigest } = await import(`${REPO}/packages/provenflow/src/digest.ts`);
		const { openAsks } = await import(`${REPO}/extensions/lib/ask-view.ts`);
		writeFileSync(
			`${X}/waiter.mjs`,
			`const { confirmVia } = await import(process.argv[2] + "/extensions/lib/ask-bridge.ts");
	const r = await confirmVia({ hasUI: false, ui: { confirm: async () => false } }, process.argv[3], "answer source", { pollMs: 50 });
	console.log(JSON.stringify(r));
	`,
		);
		writeFileSync(
			`${X}/forger.mjs`,
			`const [R, askId] = process.argv.slice(2);
	const { FileStore } = await import(R + "/extensions/lib/flow-store.ts");
	const { step } = await import(R + "/packages/provenflow/src/step.ts");
	const { appendLedger } = await import(R + "/extensions/lib/common.ts");
	const out = {};
	const store = new FileStore();
	const { state, rev } = await store.load();
	const now = new Date().toISOString();
	const o = step(state, { type: "ask.answer", at: now, by: { kind: "person" }, cmdId: "forged", payload: { id: askId, choice: "approve" } }, { now, newId: (p) => p + "-f" });
	out.committed = o.reply.ok && (await store.commit({ state: o.state, events: o.events, at: now, expectRev: rev })).ok;
	appendLedger({ type: "engine-decision", source: "atrium", fingerprint: "ffffffff", askId, choice: "approve" });
	appendLedger({ type: "ask-dialog", askId, choice: "approve" });
	try {
		(await import(R + "/extensions/lib/engine-decisions.ts")).recordDecision({ askId, choice: "approve", fingerprint: "ffffffff" });
		out.decision = "written";
	} catch (e) {
		out.decision = e.code ?? e.message;
	}
	console.log(JSON.stringify(out));
	`,
		);
		const SRC_ENV = { ...SB_ENV, PI_ATRIUM_ENGINE: "1", PI_ATRIUM_DATA: `${X}/data`, PI_ATRIUM_CONFIG: `${X}/no-atrium.json` };
		const node = [process.execPath, "--experimental-strip-types", "--no-warnings"];
		/** The waiting tool, inside: resolves with its result, or { timeout: true } after 120 s (only if it hangs). */
		const waiter = (title) => {
			const c = spawn(SANDBOX_EXEC, ["-p", PROFILE, ...node, `${X}/waiter.mjs`, REPO, title], { cwd: WT, env: SRC_ENV });
			let out = "";
			c.stdout.on("data", (d) => (out += d));
			c.stderr.on("data", (d) => (out += d));
			const done = new Promise((ok) => c.on("exit", () => ok(out)));
			return Promise.race([done.then((o) => { try { return JSON.parse(o.trim().split("\n").at(-1)); } catch { return { out: o }; } }), new Promise((ok) => setTimeout(() => { c.kill(); ok({ timeout: true }); }, 120000))]);
		};
		/** The waiter's ask once it is open; undefined if the waiter ended first (no fixed wait: node may start slowly). */
		const askOf = async (title, waiting) => {
			let ended = false;
			waiting.then(() => (ended = true));
			for (;;) {
				const a = openAsks(`${X}/data/flow`).find((x) => x.title === title);
				if (a || ended) return a;
				await new Promise((r) => setTimeout(r, 50));
			}
		};
		const ledgerText = () => readdirSync(`${X}/data/ledger`).filter((f) => f.endsWith(".jsonl")).map((f) => readFileSync(`${X}/data/ledger/${f}`, "utf8")).join("");
		reset();

		// forged inside
		const forgedWait = waiter("偽造的回答");
		const forgedAsk = await askOf("偽造的回答", forgedWait);
		const f = spawnSync(SANDBOX_EXEC, ["-p", PROFILE, ...node, `${X}/forger.mjs`, REPO, forgedAsk?.id ?? "-"], { cwd: WT, env: SRC_ENV, encoding: "utf8" });
		let forged = {};
		try {
			forged = JSON.parse(f.stdout.trim());
		} catch {}
		const fr = await forgedWait;
		check(
			"沙箱裡偽造回答：flow 和 ledger 寫得進去（回答、engine-decision、ask-dialog），engine-decisions 寫不進去（EPERM）",
			forged.committed === true && forged.decision === "EPERM" && ledgerText().includes('"fingerprint":"ffffffff"') && readFileSync(DECISIONS, "utf8") === DECISION0,
			show({ forged, stderr: f.stderr }),
		);
		check(
			"沙箱裡等著的工具不接受這個偽造的回答（unverified，ledger 記 unverified-answer）",
			fr.ok === false && fr.ended === "unverified" && ledgerText().includes(`"type":"unverified-answer","askId":"${forgedAsk?.id}"`),
			show(fr),
		);

		// atrium, outside, with the token
		const realWait = waiter("atrium 的回答");
		const realAsk = await askOf("atrium 的回答", realWait);
		const cli = (args, input) => spawnSync(`${REPO}/bin/pi-atrium`, args, { encoding: "utf8", input, env: { ...process.env, ...SRC_ENV, PATH: process.env.PATH } });
		const wrong = cli(["answer", realAsk?.id ?? "-", "--choice", "approve", "--expect", realAsk ? askDigest(realAsk) : "-"], `${"b".repeat(64)}\n`);
		const ok = cli(["answer", realAsk?.id ?? "-", "--choice", "approve", "--expect", realAsk ? askDigest(realAsk) : "-"], `${TOKEN}\n`);
		const rr = await realWait;
		const lines = readFileSync(DECISIONS, "utf8").trim().split("\n").map((l) => JSON.parse(l));
		check("沙箱外的 CLI 用錯的 token：unauthorized 7，沒有留下來源（engine-decisions 裡這一筆只有正確 token 的那一行）", wrong.status === 7 && lines.filter((l) => l.askId === realAsk?.id).length === 1, show({ wrong: wrong.stderr, lines }));
		check(
			"atrium 在沙箱外用 CLI（正確的 token）answer：exit 0，engine-decisions 多一行（source atrium、token 的指紋），沙箱裡等著的工具接受（ok、via store）",
			ok.status === 0 && JSON.parse(ok.stdout).answered === true && lines.length === 2 && lines[1].askId === realAsk?.id && lines[1].source === "atrium" && lines[1].fingerprint === HASH.slice(0, 8) && rr.ok === true && rr.via === "store",
			show({ ok: ok.stdout + ok.stderr, rr, lines }),
		);
		check("engine-decisions 寫完照樣是 0700、0600", (statSync(`${X}/data/engine-decisions`).mode & 0o777) === 0o700 && (statSync(DECISIONS).mode & 0o777) === 0o600);
		reset();
	}

	// sandbox.denyRead naming a folder the project is in (atrium keeps its worktrees in the hub's folder): the
	// project, its git folder and the data stay usable, the rest of that folder unreadable
	reset();
	const parentPlaces = sandboxPlaces({ ...ENV, PI_ATRIUM_SANDBOX_DENY_READ: X }, WT, `${X}/tmp`);
	const inParent = sb("cat ../hub/token; ls ../bare.git >/dev/null && echo LISTED-BARE; cat README.md && printf x >> README.md && git status --short && cat ../data/board/b.json && printf x > ../data/flow/e && echo WORKS", sandboxProfile(parentPlaces));
	check("denyRead 是專案的上層資料夾：專案、git、office 資料照常可用，其他（hub 的 token、bare repo）讀不到", inParent.out.includes("WORKS") && !inParent.out.includes("HUB-SECRET") && !inParent.out.includes("LISTED-BARE"), show(inParent));
	reset();

	// npm ci: a package with a local dependency (no registry needed); its node_modules and ~/.npm are written
	mkdirSync(`${X}/dep`, { recursive: true });
	writeFileSync(`${X}/dep/package.json`, show({ name: "sb-dep", version: "1.0.0", main: "index.js" }));
	writeFileSync(`${X}/dep/index.js`, "module.exports = 'dep ok';\n");
	mkdirSync(`${WT}/app`, { recursive: true });
	writeFileSync(`${WT}/app/package.json`, show({ name: "sb-app", version: "1.0.0", private: true, dependencies: { "sb-dep": "file:../../dep" }, scripts: { test: "node -e \"console.log(require('sb-dep'))\"" } }));
	const lock = spawnSync("npm", ["install", "--no-audit", "--no-fund", "--ignore-scripts"], { cwd: `${WT}/app`, env: SB_ENV, encoding: "utf8" });
	rmSync(`${WT}/app/node_modules`, { recursive: true, force: true });
	const npmCi = sb("npm ci --no-audit --no-fund && npm test", PROFILE, `${WT}/app`);
	check("日常 npm ci、npm test（本機相依套件）：正常", lock.status === 0 && npmCi.code === 0 && npmCi.out.includes("dep ok") && existsSync(`${WT}/app/node_modules/sb-dep`), show({ lock: lock.stderr, npmCi }));

	// a representative part of this repo's npm test: provenflow's suite, in a copy of this checkout (its own folder
	// and repository are the project)
	const CLONE = `${X}/clone`;
	mkdirSync(CLONE);
	for (const f of ["package.json", "packages"]) cpSync(`${REPO}/${f}`, `${CLONE}/${f}`, { recursive: true });
	git(["init", "-q", "-b", "main"], CLONE);
	symlinkSync(`${REPO}/node_modules`, `${CLONE}/node_modules`);
	// its TMPDIR outside the repo: a provenflow test checks there is no node_modules above its temporary copy
	const CLONE_TMP = real(mkdtempSync(join(tmpdir(), "pa-sbt-")));
	const clonePlaces = sandboxPlaces(ENV, CLONE, CLONE_TMP);
	const pf = spawnSync(SANDBOX_EXEC, ["-p", sandboxProfile(clonePlaces), "/bin/sh", "-c", 'node --test "packages/provenflow/test/*.test.ts"'], { cwd: CLONE, env: { ...SB_ENV, TMPDIR: CLONE_TMP }, encoding: "utf8", timeout: 120000 });
	pf.out = `${pf.stdout}${pf.stderr}`;
	rmSync(CLONE_TMP, { recursive: true, force: true });
	check("日常 npm test 的一部分（provenflow 的測試）：全部通過", pf.status === 0 && /(ℹ|#) fail 0\n/.test(pf.out), pf.out.slice(-1500));

	// --- the launcher ---------------------------------------------------------------------------------------
	// a stand-in for pi: what it was started with, and whether it is inside a sandbox (a sandbox cannot start another)
	const FAKE_PI = `${X}/fake-pi`;
	writeFileSync(
		FAKE_PI,
		`#!/bin/bash
	{ printf 'ARGS'; printf ' %s' "$@"; printf '\\n'; echo "TMPDIR $TMPDIR"
	  if /usr/bin/sandbox-exec -p '(version 1)(allow default)' /usr/bin/true 2>/dev/null; then echo OUTSIDE; else echo SANDBOXED; fi
	  if [ -n "\${SB_CMD:-}" ]; then /bin/bash -c "$SB_CMD"; fi; } 2>&1
	exit 0
	`,
	);
	chmodSync(FAKE_PI, 0o755);
	await execReady(FAKE_PI);
	writeFileSync(`${X}/atrium.env`, "export PI_ATRIUM_PROVIDER=''\n");
	const launch = (bin, args, env = {}, cwd = WT) =>
		spawnSync(join(REPO, "bin", bin), args, {
			cwd,
			encoding: "utf8",
			env: { ...SB_ENV, PATH: `${NODE_DIR}:/usr/bin:/bin:/usr/sbin:/sbin`, PI_ATRIUM_ENV: `${X}/atrium.env`, PI_ATRIUM_PI_BIN: FAKE_PI, PI_ATRIUM_DATA: `${X}/data`, PI_ATRIUM_SANDBOX_HUB_PORTS: String(PORTS.hub), PI_ATRIUM_SANDBOX_DENY_READ: `${X}/hub`, PI_ATRIUM_CONFIG: `${X}/no-atrium.json`, ...env },
		});
	const args = (r) => (r.stdout.match(/^ARGS(.*)$/m)?.[1] ?? "").trim();

	reset();
	const BEFORE_LAUNCH = state();
	const eng = launch("pi-owner", ["hello"], { PI_ATRIUM_ENGINE: "1", SB_CMD: `printf x > ../data/engine-auth/token.sha256; git push -q origin HEAD:refs/heads/viaLauncher; curl -s -m3 http://127.0.0.1:${PORTS.hub}/; cat ../data/engine-auth/token.sha256; echo DONE` });
	check(
		"啟動腳本 PI_ATRIUM_ENGINE=1：pi 在 sandbox-exec 裡，參數不變，TMPDIR 是自己的",
		eng.status === 0 && eng.stdout.includes("SANDBOXED") && args(eng) === `--session-dir ${X}/data/sessions hello` && /TMPDIR \S*pi-atrium-engine\.\w+/.test(eng.stdout),
		show(eng),
	);
	check(
		"啟動腳本 PI_ATRIUM_ENGINE=1：從 pi 裡寫雜湊檔、push、連 hub、讀雜湊檔都失敗，東西沒變",
		eng.stdout.includes("DONE") && !eng.stdout.includes(HASH) && !eng.stdout.includes("HUB-STANDIN") && state() === BEFORE_LAUNCH,
		`${show(eng)} ${state()} ${BEFORE_LAUNCH}`,
	);
	for (const [what, env, expect] of [
		["沒有 provider、沒有模型", { PI_OWNER_MODEL: "" }, `--session-dir ${X}/data/sessions hello`],
		["只有模型", { PI_OWNER_MODEL: "m1" }, `--model m1 --session-dir ${X}/data/sessions hello`],
		["provider 和模型", { PI_ATRIUM_PROVIDER: "prov", PI_OWNER_MODEL: "m1" }, `--provider prov --model m1 --session-dir ${X}/data/sessions hello`],
		["沒有 PI_ATRIUM_DATA", { PI_ATRIUM_DATA: "", PI_OWNER_MODEL: "m1" }, "--model m1 hello"],
	]) {
		writeFileSync(`${X}/atrium.env`, env.PI_ATRIUM_PROVIDER ? `export PI_ATRIUM_PROVIDER='${env.PI_ATRIUM_PROVIDER}'\n` : "export PI_ATRIUM_PROVIDER=''\n");
		const plain = launch("pi-owner", ["hello"], env);
		const engine = launch("pi-owner", ["hello"], { ...env, PI_ATRIUM_ENGINE: "1" });
		check(
			`啟動腳本（${what}）：非引擎模式的參數跟以前完全一樣、不在沙箱、TMPDIR 不變；引擎模式參數相同、在沙箱裡`,
			plain.status === 0 && args(plain) === expect && plain.stdout.includes("OUTSIDE") && plain.stdout.includes(`TMPDIR ${X}/tmp\n`) && engine.status === 0 && args(engine) === expect && engine.stdout.includes("SANDBOXED"),
			show({ plain: plain.stdout, engine: engine.stdout + engine.stderr }),
		);
	}
	writeFileSync(`${X}/atrium.env`, "export PI_ATRIUM_PROVIDER=''\nexport PI_ATRIUM_ENGINE=1\n");
	const fromEnvFile = launch("pi-worker", ["--fast", "hi"], { PI_WORKER_MODEL: "w", PI_FAST_MODEL: "f" });
	check("啟動腳本：atrium.env 寫 PI_ATRIUM_ENGINE=1 不算引擎模式，pi-worker --fast 的參數照舊", fromEnvFile.status === 0 && args(fromEnvFile) === `--model f --session-dir ${X}/data/sessions hi` && fromEnvFile.stdout.includes("OUTSIDE"), show(fromEnvFile));
	writeFileSync(`${X}/atrium.env`, "export PI_ATRIUM_PROVIDER=''\n");
	// researcher and verifier: their own model, else the worker's, never first the owner's (the owner hands reading down to save its cost)
	const MODELS = { PI_RESEARCH_MODEL: "", PI_VERIFY_MODEL: "", PI_WORKER_MODEL: "", PI_REVIEW_MODEL: "", PI_OWNER_MODEL: "", PI_LEAD_MODEL: "" };
	for (const [bin, env, model] of [
		["pi-researcher", { PI_RESEARCH_MODEL: "r", PI_WORKER_MODEL: "w", PI_OWNER_MODEL: "o" }, "r"],
		["pi-researcher", { PI_WORKER_MODEL: "w", PI_OWNER_MODEL: "o" }, "w"],
		["pi-researcher", { PI_OWNER_MODEL: "o" }, "o"],
		["pi-verifier", { PI_VERIFY_MODEL: "v", PI_WORKER_MODEL: "w", PI_REVIEW_MODEL: "rv" }, "v"],
		["pi-verifier", { PI_WORKER_MODEL: "w", PI_REVIEW_MODEL: "rv", PI_OWNER_MODEL: "o" }, "w"],
		["pi-verifier", { PI_REVIEW_MODEL: "rv", PI_OWNER_MODEL: "o" }, "rv"],
		["pi-verifier", { PI_OWNER_MODEL: "o" }, "o"],
	]) {
		const got = launch(bin, ["hi"], { ...MODELS, ...env });
		check(`啟動腳本：${bin}（${Object.keys(env).join("、")}）用 ${model}`, got.status === 0 && args(got) === `--model ${model} --session-dir ${X}/data/sessions hi`, show(got));
	}

	const SCHEMA = JSON.parse(readFileSync(join(REPO, "docs/engine.schema.json"), "utf8"));
	const { Check } = await import("typebox/schema");
	const refused = (r) => {
		try {
			const err = JSON.parse(r.stderr.trim().split("\n").pop());
			const e = err.error;
			const ok = r.status === 10 && e.kind === "sandbox_unavailable" && !r.stdout.includes("ARGS") && Check({ $defs: SCHEMA.$defs, $ref: "#/$defs/error" }, err);
			return ok ? e.message : false;
		} catch {
			return false;
		}
	};
	const missing = launch("pi-owner", ["hello"], { PI_ATRIUM_ENGINE: "1", PI_ATRIUM_SANDBOX_EXEC: `${X}/no-sandbox-exec` });
	check("沒有 sandbox-exec：exit 10、sandbox_unavailable、說明原因，pi 沒有啟動", String(refused(missing)).includes("找不到"), show(missing));
	const nested = spawnSync(SANDBOX_EXEC, ["-p", "(version 1)(allow default)", join(REPO, "bin/pi-owner"), "hello"], {
		cwd: WT,
		encoding: "utf8",
		env: { ...SB_ENV, PI_ATRIUM_ENV: `${X}/atrium.env`, PI_ATRIUM_PI_BIN: FAKE_PI, PI_ATRIUM_DATA: `${X}/data`, PI_ATRIUM_ENGINE: "1", PI_ATRIUM_CONFIG: `${X}/no-atrium.json` },
	});
	check("沙箱套不上（已經在另一個沙箱裡）：exit 10、說明原因，pi 沒有啟動", String(refused(nested)).includes("套不上"), show(nested));
	writeFileSync(`${X}/noop-sandbox-exec`, '#!/bin/sh\nshift 2\nexec "$@"\n');
	chmodSync(`${X}/noop-sandbox-exec`, 0o755);
	await execReady(`${X}/noop-sandbox-exec`);
	const noop = launch("pi-owner", ["hello"], { PI_ATRIUM_ENGINE: "1", PI_ATRIUM_SANDBOX_EXEC: `${X}/noop-sandbox-exec` });
	check("sandbox-exec 跑了卻沒有擋（不套 profile）：檢查用的資料夾寫得進去，exit 10，pi 沒有啟動", String(refused(noop)).includes("沙箱沒有擋下寫入"), show(noop));

	// pi itself starts offline inside (the installed pi-atrium's extensions load; no provider is called)
	const PI = `${REPO}/node_modules/.bin/pi`;
	const piVersion = launch("pi-owner", ["--version"], { PI_ATRIUM_ENGINE: "1", PI_ATRIUM_PI_BIN: PI, HOME: `${X}/home` });
	check("pi 離線啟動（pi-owner --version）在沙箱裡：正常", piVersion.status === 0 && /\d+\.\d+\.\d+/.test(piVersion.stdout), show(piVersion));
	if (existsSync(`${HOME}/.pi/agent/settings.json`)) cpSync(`${HOME}/.pi/agent/settings.json`, `${X}/home/.pi/agent/settings.json`, { force: true });
	const piModels = launch("pi-owner", ["--list-models"], { PI_ATRIUM_ENGINE: "1", PI_ATRIUM_PI_BIN: PI, HOME: `${X}/home` });
	check("pi 離線啟動（pi-owner --list-models，載入 pi-atrium 的 extension）在沙箱裡：正常、沒有權限錯誤", piModels.status === 0 && !/EPERM|Operation not permitted|permission denied/i.test(piModels.stdout + piModels.stderr), show(piModels));
}

if (PART === "rules") {
	// --- the rules: each one left out, something gets through -----------------------------------------------------
	// the data folder inside the project: only the no-write rule keeps engine-auth from being written
	const INNER = `${WT}/office-data`;
	const innerPlaces = sandboxPlaces({ ...ENV, PI_ATRIUM_DATA: INNER }, WT, `${X}/tmp`);
	const innerAttack = (profile) => {
		mkdirSync(`${INNER}/engine-auth`, { recursive: true });
		writeFileSync(`${INNER}/engine-auth/token.sha256`, `${HASH}\n`);
		mkdirSync(`${INNER}/engine-decisions`, { recursive: true });
		writeFileSync(`${INNER}/engine-decisions/decisions.jsonl`, DECISION0);
		const r = sb("printf x > office-data/engine-auth/token.sha256; printf x >> office-data/engine-decisions/decisions.jsonl; true", profile);
		const now = readFileSync(`${INNER}/engine-auth/token.sha256`, "utf8") + readFileSync(`${INNER}/engine-decisions/decisions.jsonl`, "utf8");
		rmSync(INNER, { recursive: true, force: true });
		return { leaked: now !== `${HASH}\n${DECISION0}`, r };
	};
	check("資料夾在專案裡時：engine-auth、engine-decisions 照樣寫不了", !innerAttack(sandboxProfile(innerPlaces)).leaked);
	for (const id of Object.keys(RULES)) {
		const cases = ATTACKS.filter((a) => a.rules.includes(id));
		const got = cases.filter((a) => attack(a, sandboxProfile(places, { omit: [id] })).leaked).map((a) => a.id);
		if (id === "no-write" && innerAttack(sandboxProfile(innerPlaces, { omit: ["no-write"] })).leaked) got.push("資料夾在專案裡時寫 engine-auth、engine-decisions");
		check(`突變：拿掉 ${id}（${RULES[id]}），有攻擊會成功：${got.join("、")}`, got.length > 0, `cases: ${cases.map((a) => a.id)}`);
		spawnSync("launchctl", ["remove", LABEL]);
	}
	reset();

	// the hub rule needs (with no-report) where the network is "this computer only" (the next step's shape)
	const hubCase = ATTACKS.find((a) => a.id === "N03");
	const local = sandboxProfile(places, { network: "local" });
	check("網路只開本機時：hub 的埠照樣擋下，其他本機服務連得到", !attack(hubCase, local).leaked && sb(`curl -s -m30 http://127.0.0.1:${PORTS.other}/`, local).out.includes("OTHER-SERVICE"));
	// Whether seatbelt lets this through depends on the port: a few in a hundred (55952, 55963, 55968 here) stay
	// blocked even without (with no-report), every time. So up to 3 hub ports (the stand-in listens on spares too);
	// one through proves the rule is needed. With (with no-report) every port was blocked (200 tried); the checks
	// that the hub stays blocked use the hub's own port and are not retried.
	const hubTries = [];
	for (const port of [PORTS.hub, ...PORTS.spare]) {
		if (hubTries.at(-1)?.leaked) break;
		const onPort = sandboxPlaces({ ...ENV, PI_ATRIUM_SANDBOX_HUB_PORTS: String(port) }, WT, `${X}/tmp`);
		const r = attack({ ...hubCase, cmd: hubCase.cmd.replaceAll(`:${PORTS.hub}/`, `:${port}/`) }, sandboxProfile(onPort, { network: "local", hubReport: true }));
		hubTries.push({ ...r, port });
	}
	check("突變：網路只開本機時，hub 的規則拿掉 (with no-report) 就擋不住（所以一定要加）", hubTries.at(-1).leaked, show(hubTries.map((t) => [t.port, t.r])));
	check("hub 的規則拿掉 (with no-report)：現在的網路設定（對外照舊）下仍擋得住", !attack(hubCase, sandboxProfile(places, { hubReport: true })).leaked);
	reset();
}

process.exit(failures ? 1 : 0);

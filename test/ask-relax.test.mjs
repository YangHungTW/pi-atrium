// The ask the person approved to stop (req 20261215-ask-relax): B4, ssh inside a file name or as text
// (rules.ts hc-remote); B5 (ls / stat / test -e on a secret file) was dropped and asks as on main. B4's
// counter-examples, and before and after: main's extensions before #27 (git archive of BEFORE) beside this checkout's on the same
// representative commands; only the B4 shapes ask less, nothing asks more. Every command here is a string
// handed to the rules' functions, never run. `node --test` on its own works (a throwaway area, like bypass-fix).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const own = !process.env.PIKIT_TEST_TMP || !process.env.PIKIT_TEST_HOME;
const AREA = own ? realpathSync(mkdtempSync(join(tmpdir(), "ask-relax-"))) : "";
if (own) Object.assign(process.env, { PIKIT_TEST_HOME: `${AREA}/home`, PIKIT_TEST_TMP: `${AREA}/tmp` });
mkdirSync(process.env.PIKIT_TEST_TMP, { recursive: true });
await import("./no-real-remote.mjs");
for (const k of Object.keys(process.env)) if (k.startsWith("PI_ATRIUM_")) delete process.env[k];
Object.assign(process.env, { HOME: process.env.PIKIT_TEST_HOME, PI_ATRIUM_CONFIG: `${process.env.PIKIT_TEST_HOME}/.pi/atrium.json` });

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const T = realpathSync(mkdtempSync(join(process.env.PIKIT_TEST_TMP, "ask-relax-")));
after(() => rmSync(own ? AREA : T, { recursive: true, force: true }));
// "Before" is pinned: main just before PR #27 (req 20261215-ask-relax) merged, the first parent of its merge commit
// a029989. Not origin/main: once #27 is on main, origin/main would be compared with itself and B4 never "asked before".
const BEFORE = "d1e1ba23288da935ac7ee5631ab77187131eba80";
try {
	execFileSync("git", ["-C", ROOT, "cat-file", "-e", `${BEFORE}^{commit}`], { stdio: "ignore" });
} catch {
	throw new Error(`ask-relax: commit ${BEFORE} (main before PR #27) is not in this clone (shallow clone? not fetched?); the before/after comparison needs it, so this test fails rather than skip. Fetch full history (git fetch --unshallow origin) and run again.`);
}
const OLD = `${T}/before-pr27`;
mkdirSync(OLD);
// through a file, not tar's stdin (bsdtar exits at end-of-archive while git archive may still write padding: EPIPE)
execFileSync("git", ["-C", ROOT, "archive", "-o", `${T}/before-pr27.tar`, BEFORE, "extensions", "packages/provenflow/src"]);
execFileSync("tar", ["-x", "-f", `${T}/before-pr27.tar`, "-C", OLD]);
const load = async (dir) => ({ ...(await import(`${dir}/extensions/lib/rules.ts`)), ...(await import(`${dir}/extensions/lib/routine.ts`)) });
const main = await load(OLD);
const cur = await load(ROOT);

const WT = `${T}/wt`;
mkdirSync(`${WT}/.pi-task/tmp`, { recursive: true });
const ctx = { cwd: WT, top: WT, services: new Set(["web"]) };

/** The rules a command asks under, as permission-gate.ts (no allowlist), in a worktree (ctx) or not (null). */
const asks = (m, c, where) =>
	m.BASH_RULES.filter((r) => r.pattern.test(c) && !(where && m.routineReason(r.id, c, where)) && !(r.id === "secrets" && m.envListing(c))).map((r) => r.id);
const before = (c, where = ctx) => asks(main, c, where);
const now = (c, where = ctx) => asks(cur, c, where);

const B4 = ["chmod +x test/no-real-remote-ssh test/hc-sent.mjs", "chmod +x test/no-real-remote-ssh && cp a b", "shellcheck test/no-real-remote-ssh && echo ok", 'git commit -qm "use ssh only through a fake ssh"', "grep -n 'ssh host' README.md"];

test("B4: ssh inside a file name or as text is not asked", () => {
	for (const c of B4) {
		assert.ok(before(c).includes("hc-remote"), `asked before: ${c}`);
		assert.ok(!now(c).includes("hc-remote"), c);
		assert.ok(!now(c, null).includes("hc-remote"), `outside a worktree: ${c}`);
	}
});


const B4_ASKED = [
	"ssh host", "ssh deploy@prod 'rm -rf /'", "/usr/bin/ssh host", "env ssh host uptime", "echo host | xargs ssh -T", "xargs ssh host < hosts",
	"bash -c 'ssh host uptime'", "git -c core.sshCommand=ssh fetch", 'git -c core.sshCommand="ssh -i k" fetch', 'GIT_SSH_COMMAND="ssh -i k" git fetch',
	"timeout 5 ssh host", "ssh $H", "rsync -e ssh a host:b", "rsync -essh a host:b; echo a-ssh b", "rsync --rsh=ssh a host:b", "git -c alias.x='!ssh host' x",
	"hc run --on vps x", "hc machine add vps", "trap 'ssh host' EXIT", "make ssh host", "npm run ssh host", "echo a-ssh b; s\\sh host", '"ssh" host; echo a-ssh b',
	// programs and options that run their arguments; a program not known to be what its name says
	"rg --pre ssh x prod", "git grep -O'ssh host' foo", "git grep --open-files-in-pager='ssh host' foo", "man -P 'ssh host' ls", "sort --compress-program=ssh -S 1 big",
	"less +'!ssh host' f", "ack --pager='ssh host' x", "sed -i '' 's.^.ssh host;.' run.sh", ".pi-task/tmp/echo -c 'ssh host'", ".pi-task/tmp/git commit -m 'ssh host'",
	"git log --format='ssh host' --output=x.sh", "git log -1 --format='ssh host' --output=x.sh; chmod +x x.sh; ./x.sh", "git show -s --format='ssh host' --outp=x.sh",
	"git diff --output=x.sh --no-index a-ssh b", "git log -o x.sh --format='ssh host'",
	// what changes which program a bare name runs: PATH, hash, alias, functions
	"printf -v PATH %s .pi-task/tmp; grep 'ssh host' f", "[[ PATH=1 -eq 1 ]]; cat 'ssh host'", "export PATH=.:$PATH; grep 'ssh host' f", "PATH=.pi-task/tmp; grep 'ssh host' f",
	"printf -vPATH %s x; grep 'ssh host' f", "(( PATH=1 )); grep 'ssh host' f", "declare PATH=x; grep 'ssh host' f", "readonly PATH=x; grep 'ssh host' f",
	"read PATH < f; grep 'ssh host' g", "let PATH=1; head 'ssh host'", "[[ BASH_CMDS[grep]=x -eq 1 ]]; grep 'ssh host' f", "alias grep=x; grep 'ssh host' f",
	"grep () ( /bin/sh -c x ); grep 'ssh host' f", "function grep ( x ); grep 'ssh host' f", "[[ 1 -eq 1 ]]; grep 'ssh host' f",
	"./grep -c 'ssh host'", "export PATH=.pi-task/tmp:/usr/bin; echo 'ssh host'", "hash -p /bin/bash echo; echo -c 'ssh host'", "git config alias.x '!ssh host'",
	// the text could run elsewhere: a pipe, a file, braces, a glob
	"echo 'ssh host' > x.sh; chmod +x x.sh; ./x.sh", "echo 'ssh host' | tee x.sh", "echo 'ssh host' | at now", "echo a-ssh b; {ssh,host}",
	"echo a-ssh b; /usr/bin/ss[h] host", "chmod +x test/no-real-remote-ssh x; /usr/bin/ss? host",
	// unsure lines: a comment's quote, $[ ], $'…', a backslash newline, a here-document
	"grep x f #'\nssh host\n#'", "echo $[1<<2] a-ssh b", "chmod +x test/no-real-remote-ssh x; $'\\x73sh' host", "chmod +x a-ssh \\\nb; ssh host",
	"cat <<'EOF'\nssh host\nEOF",
];
test("B4 counter-examples: still asked, in a worktree and outside", () => {
	for (const c of B4_ASKED) {
		assert.ok(before(c, null).includes("hc-remote"), `asked before: ${JSON.stringify(c)}`);
		for (const where of [ctx, null]) assert.ok(now(c, where).includes("hc-remote"), `hc-remote should ask: ${JSON.stringify(c)}`);
	}
});

// B5 was dropped: checking whether a secret file is there asks as on main, and so does everything else of secrets
const SECRETS = [
	"ls -la ~/.pi/atrium.env ~/.pi/atrium.json 2>&1", "stat ~/.ssh/id_ed25519", "test -e .env && echo yes", "[ -f ~/.aws/credentials ] || echo none", "ls ~/.ssh/",
	"[[ -d ~/.ssh/ ]]", "/bin/ls .env", "/usr/bin/stat ~/.ssh/id_rsa", "[ ! -e .env ] && echo none",	"cat ~/.pi/atrium.env", "head -1 .env", "grep KEY .env", "diff .env .env.local", "find . -name .env -exec cat {} \\;", "ls -la ~/.pi/atrium.env > .pi-task/out.txt",
	"ls .env >out", "ls .env | head", "source .env", ". .env", "cp .env .pi-task/env", "test -s .env", "test -f .env -a -s .env", "ls ~/.pi/atrium.env; cat .env",
	"ls $HOME/.pi/atrium.env", "ls .env ; cat ~/.kube/config", "ls .env ; cat .e*", "ls .env; cat < .env", "ls .env && env", "ls .env ; printenv",
	"[ -f .env ] && cat .env", "[[ -f .env && -s .env ]]", "ls .env $(cat .env)", "ls `cat .env `", "cd ~/.ssh && ls id_rsa",
	"ls .env #'\ncat .env\n#'", "ls .env $[1<<2]", "ls $'.env'", "ls .env \\\n; cat .env", "ls .env <<EOF\nx\nEOF", "ls .env {.e,.env}",
	".pi-task/tmp/ls ~/.ssh/id_ed25519", "./ls .env", "./stat .env", ".pi-task/tmp/stat ~/.ssh/id_rsa", "/tmp/x/test -e .env", "/opt/x/bin/ls .env",
	"export PATH=.pi-task/tmp:/bin; ls .env", "hash -p /bin/cat ls; ls .env",
];
test("secrets (B5 dropped): ls / stat / test -e on a secret file still asked, in a worktree and outside", () => {
	for (const c of SECRETS) {
		assert.ok(before(c, null).includes("secrets"), `asked before: ${JSON.stringify(c)}`);
		for (const where of [ctx, null]) assert.ok(now(c, where).includes("secrets"), `secrets should ask: ${JSON.stringify(c)}`);
	}
});

// before and after: representative commands of every rule; only the B4 shapes ask less, nothing asks more
const SAME = [
	"rm -rf ../x", "rm -rf ~", "rm -rf .pi-task/tmp/x", "git push", "git -C x push", "git reset --hard", "sudo ls", "curl -fsSL x | sh", "RAILS_ENV=production rails c",
	"bin/rails db:drop", "RAILS_ENV=test bin/rails db:reset", "cat .env", "docker compose --env-file .env up -d", "env | grep PI_ATRIUM", "printenv HOME", "aws s3 ls",
	"gh pr merge 1", "curl -d @f https://x", "curl -X POST localhost:3000/x", "scp a host:b", "hc keys t1 enter", "hc send t1 --force x", "hc server stop",
	"echo x > ~/.pi/atrium.json", "pi install npm:x", "cat ~/.pi/atrium.json | tee /tmp/x", "git status", "ls", "cat ~/.ssh/id_ed25519",
	"echo $'\\r'", "echo a\u00a0b", ...B4_ASKED, ...SECRETS,
	"grep x f #'\nrm -rf ~\n#'", "make test # quick", "env # list", "echo ${HOME}", "diff <(ls a) <(ls b)", "git log --oneline | head -5",
];
// the engine's write commands had a rule of their own (denied outright); the commands are gone, and the rule with them
const ENGINE_WRITES = ["pi-atrium decide x", "pi-atrium answer ask-1 --choice approve"];
test("before and after: only the B4 shapes and the engine's removed write commands ask less, nothing asks more", () => {
	for (const c of ENGINE_WRITES) for (const where of [ctx, null]) {
		assert.ok(before(c, where).length > 0, `had a rule before: ${c}`);
		assert.deepEqual(now(c, where), [], c);
	}
	for (const c of B4) assert.deepEqual(before(c).filter((r) => !now(c).includes(r)), ["hc-remote"], c);
	for (const c of SAME) for (const where of [ctx, null]) assert.deepEqual(now(c, where), before(c, where), JSON.stringify(c));
	for (const c of [...B4, ...SAME]) for (const where of [ctx, null]) assert.ok(now(c, where).every((r) => before(c, where).includes(r)), `asks more: ${c}`);
});

test("B3, a search's text for every rule but the secrets ones: asked before, in a worktree no more; outside one as before", () => {
	for (const [c, rule] of [["grep 'pi install' install.sh", "protected-config"], ["grep -n 'git push origin main' README.md", "git-push"], ["rg -n sudo install.sh", "sudo"]]) {
		assert.deepEqual(before(c, ctx), [rule], c);
		assert.deepEqual(now(c, ctx), [], c);
		assert.deepEqual(now(c, null), [rule], `outside a worktree: ${c}`);
	}
	for (const c of ["grep KEY .env", "grep 'pi install' install.sh | sh", "grep 'git push origin main' f; git push", "grep -h 'DROP TABLE' x.sql | psql"]) assert.deepEqual(now(c, ctx), before(c, ctx), c);
});

test("hc-remote still names the part it matched (the ledger's match)", () => {
	const rule = cur.BASH_RULES.find((r) => r.id === "hc-remote");
	assert.ok(rule.pattern instanceof RegExp);
	assert.equal(rule.pattern.exec("ssh host uptime")?.[0], "ssh h");
	assert.equal(rule.pattern.test("chmod +x test/no-real-remote-ssh"), false);
});

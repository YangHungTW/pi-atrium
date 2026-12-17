// Scratch files in the role texts (roles/*.md, herdr-templates/*.md): workers, reviewers and verifiers keep them in
// the requirement's worktree under .pi-task/tmp/, never /tmp, and the way the texts tell them to clean up is one the
// permission gate lets through on its own (extensions/lib/routine.ts, rm-in-worktree), while the ways they warn
// against (cd, a variable, $(...), a leading glob) really ask. Read in a linked worktree made by hand in a temporary repo.
import "./no-real-remote.mjs"; // first: git and pi sessions kept to the test folders and local remotes
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const T = mkdtempSync(join(process.env.PIKIT_TEST_TMP ?? tmpdir(), "pi-atrium-scratch-"));
after(() => rmSync(T, { recursive: true, force: true }));

const { routineReason, worktreeContext } = await import("../extensions/lib/routine.ts");
const { BASH_RULES } = await import("../extensions/lib/rules.ts");

// a project and a linked worktree of a requirement, as req_worktree makes them
const SHOP = join(T, "shop");
const WT = join(T, "wt-req");
const sh = (c, cwd) => execSync(c, { cwd, stdio: "pipe", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } });
mkdirSync(SHOP, { recursive: true });
sh("git init -q -b main", SHOP);
writeFileSync(join(SHOP, "app.rb"), "puts 1\n");
sh("git add . && git commit -qm init", SHOP);
sh(`git worktree add -q -b req/x ${WT}`, SHOP);
mkdirSync(join(WT, ".pi-task/tmp/x"), { recursive: true });
mkdirSync(join(WT, ".pi-task/tmp/mut"), { recursive: true });
const ctx = worktreeContext(WT);

/** What the gate does with a command run at the worktree's top: "" no rule, "routine:<reason>", or "asks:<rules>". */
const verdict = (c) => {
	const hits = BASH_RULES.filter((r) => r.pattern.test(c));
	if (!hits.length) return "";
	const reasons = hits.map((h) => routineReason(h.id, c, ctx));
	if (reasons.includes(undefined)) return `asks:${hits.filter((_, i) => !reasons[i]).map((h) => h.id).join(",")}`;
	return `routine:${[...new Set(reasons)].join(",")}`;
};

const texts = [
	...readdirSync(join(ROOT, "roles")).filter((f) => f.endsWith(".md")).map((f) => `roles/${f}`),
	...readdirSync(join(ROOT, "herdr-templates")).filter((f) => f.endsWith(".md")).map((f) => `herdr-templates/${f}`),
];
const read = (f) => readFileSync(join(ROOT, f), "utf8");
const AGENTS = ["roles/worker.md", "roles/reviewer.md", "roles/verifier.md"];
/** The scratch rule of a role: its one line about 暫存檔. */
const scratchLine = (f) => {
	const lines = read(f).split("\n").filter((l) => l.includes("暫存檔") && l.includes(".pi-task/tmp/"));
	assert.equal(lines.length, 1, `${f}: one scratch rule, found ${lines.length}`);
	return lines[0];
};
const spans = (line) => [...line.matchAll(/`([^`]+)`/g)].map((m) => m[1]);

test("the fake worktree is a requirement's linked worktree", () => {
	assert.ok(ctx, "worktreeContext found no linked worktree");
	assert.equal(worktreeContext(SHOP), undefined);
});

test("no role or task template suggests /tmp for scratch", () => {
	assert.ok(texts.length >= 10, `role and template files: ${texts.join(" ")}`);
	for (const f of texts) {
		const hit = read(f).split("\n").find((l) => /(^|[^\w.])\/tmp\b/.test(l));
		assert.equal(hit, undefined, `${f} mentions /tmp: ${hit}`);
	}
});

test("worker, reviewer and verifier keep scratch, mutation copies too, in the worktree's .pi-task/tmp/", () => {
	for (const f of AGENTS) {
		const line = scratchLine(f);
		assert.match(line, /一律放在需求 worktree 的 `\.pi-task\/tmp\/<名稱>\/`/, f);
		assert.match(line, /突變測試的複本/, f);
		for (const w of ["單獨用一個 bash 呼叫", "寫死相對路徑", "`cd` / `pushd`", "變數", "`$(...)`", "glob", "不含 `rm` 的指令"]) assert.ok(line.includes(w), `${f} lacks ${w}`);
	}
});

test("the cleanup the roles show is let through on its own (rm-in-worktree)", () => {
	for (const f of AGENTS) {
		const example = scratchLine(f).match(/例如 `([^`]+)`/)?.[1];
		assert.ok(example?.startsWith("rm -r"), `${f}: no rm example (${example})`);
		assert.equal(routineReason("rm-recursive", example, ctx), "rm-in-worktree", `${f}: ${example}`);
		assert.equal(verdict(example), "routine:rm-in-worktree", `${f}: ${example}`);
	}
});

test("the cleanups the roles warn against really ask", () => {
	for (const f of AGENTS) {
		const line = scratchLine(f);
		const example = line.match(/例如 `([^`]+)`/)[1];
		const warned = spans(line).filter((s) => /^rm -r/.test(s) && s !== example);
		assert.ok(warned.length >= 3, `${f}: warned examples ${warned.join(" | ")}`);
		for (const c of warned) assert.equal(verdict(c), "asks:rm-recursive", `${f}: ${c}`);
	}
	// the ways the ledger caught asking, with the scratch folder the roles now name
	for (const c of [
		"cd .pi-task/tmp/x && npm test && cd - && rm -rf .pi-task/tmp/x",
		"cd .pi-task/tmp && rm -rf x", // the cd may fail: x is then the worktree's
		"pushd .pi-task/tmp/x && popd && rm -rf .pi-task/tmp/x",
		"M=.pi-task/tmp/mut; rm -rf $M",
		'DIR=.pi-task/tmp/x; rm -rf "$DIR"',
		"rm -rf $(echo .pi-task/tmp/x)",
		"rm -rf *",
		"rm -rf */tmp/x",
	])
		assert.equal(verdict(c), "asks:rm-recursive", c);
	// the same folder, written the way the roles show, is routine; a glob only after a fixed folder is too
	assert.equal(verdict("rm -rf .pi-task/tmp/mut"), "routine:rm-in-worktree");
	// a plain cd beside it: routine when the target is below .pi-task/tmp/ from every folder the line may be in
	assert.equal(verdict("rm -rf .pi-task/tmp/x && mkdir -p .pi-task/tmp/x && cd .pi-task/tmp/x"), "routine:rm-in-worktree");
	assert.equal(verdict("rm -rf .pi-task/tmp/*"), "routine:rm-in-worktree");
});

test("running tests in a copy: the cd the roles show is in a command with no rm, which asks nothing", () => {
	for (const f of AGENTS) {
		const cd = spans(scratchLine(f)).filter((s) => s.startsWith("cd "));
		assert.equal(cd.length, 1, `${f}: ${cd.join(" | ")}`);
		assert.doesNotMatch(cd[0], /\brm\b/);
		assert.equal(verdict(cd[0]), "", `${f}: ${cd[0]}`);
	}
});

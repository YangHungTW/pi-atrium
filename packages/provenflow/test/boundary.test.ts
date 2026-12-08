// What may be in src/ (atrium copies it into its own tree and runs it with plain node):
// relative imports with .ts only, nothing outside src/, no npm packages, no I/O, no environment,
// no clock, no randomness. testkit/ may import node:test and node:assert, and src only for types.
// Each rule is also shown to fail on a file that breaks it.
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, cpSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const FORBIDDEN: [RegExp, string][] = [
	[/\bnode:fs\b/, "node:fs"],
	[/\bnode:child_process\b/, "node:child_process"],
	[/\bprocess\.env\b/, "process.env"],
	[/\bprocess\s*\./, "process"],
	[/\bDate\.now\b/, "Date.now"],
	[/\bnew\s+Date\s*\(\s*\)/, "new Date() (reads the clock)"],
	[/\bMath\.random\b/, "Math.random"],
	[/\bperformance\.now\b/, "performance.now"],
	[/\bcrypto\.(randomUUID|getRandomValues)\b/, "crypto random"],
	[/\bfetch\s*\(/, "fetch"],
	[/\brequire\s*\(/, "require"],
];

/** Comments may mention anything; only code counts. (URLs in strings keep their "//".) */
function code(text: string): string {
	return text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
}

function specifiers(text: string): { spec: string; typeOnly: boolean }[] {
	const out: { spec: string; typeOnly: boolean }[] = [];
	const res = [
		/\b(import|export)\s+(type\s+)?[^;'"`]*?\bfrom\s*["']([^"']+)["']/g,
		/\b(import)\s*()["']([^"']+)["']/g,
		/\b(import)\s*\(\s*()["'`]([^"'`]+)["'`]/g,
	];
	for (const re of res) for (const m of text.matchAll(re)) out.push({ spec: m[3]!, typeOnly: Boolean(m[2]) });
	return out;
}

/** Problems in one file of src/ (dir: where the file is, root: src/ itself). */
export function srcViolations(text: string, dir = "/src", root = "/src"): string[] {
	const c = code(text);
	const out: string[] = [];
	for (const { spec } of specifiers(c)) {
		if (!spec.startsWith("./") && !spec.startsWith("../")) out.push(`non-relative import ${spec}`);
		else {
			if (!spec.endsWith(".ts")) out.push(`relative import without .ts: ${spec}`);
			if (relative(root, resolve(dir, spec)).startsWith("..")) out.push(`import outside src/: ${spec}`);
		}
	}
	for (const [re, what] of FORBIDDEN) if (re.test(c)) out.push(what);
	return out;
}

/** Problems in one file of testkit/: node:test and node:assert only; src for types only. */
export function testkitViolations(text: string): string[] {
	const out: string[] = [];
	const c = code(text);
	for (const { spec, typeOnly } of specifiers(c)) {
		if (spec.startsWith("./") || spec.startsWith("../")) {
			if (!spec.endsWith(".ts")) out.push(`relative import without .ts: ${spec}`);
			if (spec.includes("/src/") && !typeOnly) out.push(`runtime import of src: ${spec} (use import type)`);
		} else if (!["node:test", "node:assert", "node:assert/strict"].includes(spec)) out.push(`import ${spec}`);
	}
	for (const [re, what] of FORBIDDEN) if (re.test(c)) out.push(what);
	return out;
}

function tsFiles(dir: string): string[] {
	return readdirSync(dir, { withFileTypes: true, recursive: true })
		.filter((d) => d.isFile() && d.name.endsWith(".ts"))
		.map((d) => join(d.parentPath, d.name));
}

function scanSrc(src: string): string[] {
	return tsFiles(src).flatMap((f) => srcViolations(readFileSync(f, "utf8"), dirname(f), src).map((v) => `${relative(src, f)}: ${v}`));
}

test("src/ keeps the rules", () => {
	const files = tsFiles(join(PKG, "src"));
	assert.ok(files.length >= 4, `found ${files.length} files`);
	assert.deepEqual(scanSrc(join(PKG, "src")), []);
});

test("testkit/ imports node:test and node:assert only, and src only for types", () => {
	const files = tsFiles(join(PKG, "testkit"));
	assert.ok(files.length >= 2);
	assert.deepEqual(files.flatMap((f) => testkitViolations(readFileSync(f, "utf8")).map((v) => `${relative(PKG, f)}: ${v}`)), []);
});

test("each rule fails on a file that breaks it", () => {
	const bad: [string, string][] = [
		[`import { Type } from "typebox";`, "non-relative import typebox"],
		[`import x from "@earendil-works/pi-coding-agent";`, "non-relative import"],
		[`import { readFileSync } from "node:fs";`, "node:fs"],
		[`import { execSync } from "node:child_process";`, "node:child_process"],
		[`import * as path from "node:path";`, "non-relative import node:path"],
		[`export { a } from "./a.js";`, "relative import without .ts"],
		[`import "./side";`, "relative import without .ts"],
		[`const m = await import("lodash");`, "non-relative import lodash"],
		[`import { x } from "../../extensions/lib/common.ts";`, "import outside src/"],
		[`const home = process.env.HOME;`, "process.env"],
		[`const cwd = process.cwd();`, "process"],
		[`const t = Date.now();`, "Date.now"],
		[`const t = new Date();`, "new Date()"],
		[`const r = Math.random();`, "Math.random"],
		[`const fs = require("fs");`, "require"],
		[`await fetch("https://example.com");`, "fetch"],
	];
	for (const [text, expect] of bad) {
		const v = srcViolations(text);
		assert.ok(v.some((x) => x.includes(expect)), `${text} -> ${JSON.stringify(v)}`);
	}
	// what is allowed stays allowed
	assert.deepEqual(srcViolations(`import { a } from "./a.ts";\nimport type { B } from "./b.ts";\n// Date.now() in a comment\nconst t = Date.parse("2026-01-01T00:00:00Z");\nconst u = "https://x.test/a";`), []);
	assert.ok(testkitViolations(`import { step } from "../src/step.ts";`).some((v) => v.includes("runtime import of src")));
	assert.ok(testkitViolations(`import { readFileSync } from "node:fs";`).length > 0);
	assert.deepEqual(testkitViolations(`import assert from "node:assert/strict";\nimport { test } from "node:test";\nimport type { FlowStore } from "../src/store.ts";`), []);
});

test("the scan of a whole src/ fails when a broken file is put in it", () => {
	const tmp = mkdtempSync(join(tmpdir(), "provenflow-boundary-"));
	try {
		const src = join(tmp, "src");
		cpSync(join(PKG, "src"), src, { recursive: true });
		assert.deepEqual(scanSrc(src), []);
		writeFileSync(join(src, "clock.ts"), `export const now = () => Date.now();\nimport { x } from "../outside.ts";\n`);
		assert.deepEqual(scanSrc(src).sort(), ["clock.ts: Date.now", "clock.ts: import outside src/: ../outside.ts"]);
	} finally {
		rmSync(tmp, { recursive: true, force: true });
	}
});

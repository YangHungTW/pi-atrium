// src/flow/ keeps the core's rules too: the boundary test scans it (a broken file there fails it),
// and a vendored copy of src/ runs the flow with plain node, no node_modules.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "..");
/** Plain node: PATH, and TMPDIR so that a child writes where this process may (pi-atrium's engine sandbox allows no /tmp). */
const PLAIN_ENV = { PATH: process.env.PATH ?? "", ...(process.env.TMPDIR ? { TMPDIR: process.env.TMPDIR } : {}) };

/** A copy of the package with no node_modules anywhere above it. */
function freshDir(prefix: string): string {
	const tmp = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
	for (let d = tmp; d !== dirname(d); d = dirname(d)) assert.ok(!existsSync(join(d, "node_modules")), `node_modules above ${tmp}`);
	return tmp;
}

test("src/flow/ is there and boundary.test.ts fails on a broken file in it", () => {
	assert.ok(readdirSync(join(PKG, "src", "flow")).filter((f) => f.endsWith(".ts")).length >= 6);
	const tmp = freshDir("provenflow-flow-boundary-");
	try {
		for (const d of ["src", "test", "testkit"]) cpSync(join(PKG, d), join(tmp, d), { recursive: true });
		const run = () => spawnSync(process.execPath, ["--test", join(tmp, "test", "boundary.test.ts")], { encoding: "utf8", env: PLAIN_ENV });
		assert.equal(run().status, 0, "the copy passes as it is");
		for (const bad of [
			`import { createHash } from "node:crypto";\nexport const h = createHash;`,
			"export const t = () => Date.now();",
			"export const b = (s: string) => Buffer.byteLength(s) + process.pid;",
			'import { config } from "../../../../extensions/lib/config.ts";\nexport { config };',
		]) {
			writeFileSync(join(tmp, "src", "flow", "bad.ts"), bad);
			const r = run();
			assert.notEqual(r.status, 0, `${bad}\n${r.stdout}`);
		}
	} finally {
		rmSync(tmp, { recursive: true, force: true });
	}
});

const PROBE = `
import { flow } from "./vendor/provenflow/index.ts";
import { parseFlow, pointTo, reqEvents, toEngineRequirement, flowFingerprint, eventLines } from "./vendor/provenflow/flow/index.ts";
const parsed = parseFlow([{ type: "approve", label: "計畫" }, { type: "pr", base: "main" }]);
const at = "2026-12-08T09:00:00.000Z";
const r = { id: "add-cart", project: "shop", projectPath: "/p", title: "購物車", status: "planning", branch: "b", created: at, updated: at, prs: {}, verified: {}, history: [] };
const say = (m) => (m.code === "stage.label" ? m.label : m.code);
pointTo(r, parsed.stages, say);
console.log(JSON.stringify({
	same: flow.parseFlow === parseFlow,
	stage: r.stage.id,
	names: r.flow.map((s) => s.name),
	events: reqEvents(undefined, r).map((e) => e.type),
	view: (({ index, total }) => [index, total])(toEngineRequirement(r, () => undefined, say)),
	fingerprint: flowFingerprint(parsed.stages).length,
	line: eventLines([{ type: "x" }], 0, at)[0],
}));
`;

test("a vendored copy of src/ runs the flow with plain node", () => {
	const tmp = freshDir("provenflow-flow-vendor-");
	try {
		mkdirSync(join(tmp, "vendor"));
		cpSync(join(PKG, "src"), join(tmp, "vendor", "provenflow"), { recursive: true });
		writeFileSync(join(tmp, "package.json"), `{ "type": "module" }\n`);
		writeFileSync(join(tmp, "probe.mjs"), PROBE);
		const r = spawnSync(process.execPath, ["probe.mjs"], { cwd: tmp, encoding: "utf8", env: PLAIN_ENV });
		assert.equal(r.status, 0, r.stderr);
		assert.deepEqual(JSON.parse(r.stdout), {
			same: true,
			stage: "approve-1",
			names: ["計畫", "stage.pr"],
			events: ["req.created", "req.stage"],
			view: [0, 2],
			fingerprint: 64,
			line: '{"seq":1,"ts":"2026-12-08T09:00:00.000Z","type":"x"}\n',
		});
	} finally {
		rmSync(tmp, { recursive: true, force: true });
	}
});

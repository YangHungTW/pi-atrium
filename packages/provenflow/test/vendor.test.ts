// atrium copies src/ into its own tree (src/vendor/provenflow/) and runs it with plain node:
// no node_modules, no build, no flags. Do the same here and run a step from the copy.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../src");

const PROBE = `
import { initialState, step, MemoryStore } from "./vendor/provenflow/index.ts";
const ids = { n: 0 };
const env = { now: "2026-12-08T09:00:00.000Z", newId: (p) => p + "-" + ++ids.n };
const r = step(initialState(), { type: "ask.open", at: env.now, cmdId: "v1", by: { kind: "host", name: "vendor" },
  payload: { kind: "merge", title: "t", detail: "", choices: [{ id: "merge", label: "merge" }] } }, env);
const store = new MemoryStore();
const c = await store.commit({ state: r.state, events: r.events, at: env.now, expectRev: 0 });
console.log(JSON.stringify({ reply: r.reply, types: r.events.map((e) => e.type), seq: c.events.map((e) => e.seq) }));
`;

/** A fresh folder with no node_modules anywhere above it, src copied in the way atrium does. */
function vendorCopy(withPackageJson: boolean): string {
	const tmp = realpathSync(mkdtempSync(join(tmpdir(), "provenflow-vendor-")));
	for (let d = tmp; d !== dirname(d); d = dirname(d)) assert.ok(!existsSync(join(d, "node_modules")), `node_modules above ${tmp}`);
	mkdirSync(join(tmp, "vendor"));
	cpSync(SRC, join(tmp, "vendor", "provenflow"), { recursive: true });
	writeFileSync(join(tmp, "vendor", "provenflow", "VERSION"), "test\n");
	if (withPackageJson) writeFileSync(join(tmp, "package.json"), `{ "type": "module" }\n`);
	writeFileSync(join(tmp, "probe.mjs"), PROBE);
	return tmp;
}

for (const withPackageJson of [true, false]) {
	test(`a copy of src/ runs with plain node (${withPackageJson ? "inside a type:module package, like atrium" : "no package.json at all"})`, () => {
		const tmp = vendorCopy(withPackageJson);
		try {
			const r = spawnSync(process.execPath, ["probe.mjs"], { cwd: tmp, encoding: "utf8", env: { PATH: process.env.PATH ?? "" } });
			assert.equal(r.status, 0, r.stderr);
			assert.deepEqual(JSON.parse(r.stdout), {
				reply: { ok: true, data: { id: "ask-1", effectId: "eff-2" } },
				types: ["confirm.asked", "awaiting.changed", "attention"],
				seq: [1, 2, 3],
			});
		} finally {
			rmSync(tmp, { recursive: true, force: true });
		}
	});
}

// The Herdr App layout install.sh brings (herdr-layouts/pi-atrium.json) and its herdr.layout setting.
// Every install runs in a throwaway HOME with a clean environment and stand-ins for pi, hc and npm on a
// PATH of their own (no herdr-app), so nothing touches your ~/.config/herdr-app or ~/.pi.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const LAYOUT = join(ROOT, "herdr-layouts/pi-atrium.json");
const T = mkdtempSync(join(process.env.PIKIT_TEST_TMP ?? tmpdir(), "pi-atrium-layout-"));
after(() => rmSync(T, { recursive: true, force: true }));

const BIN = join(T, "bin");
mkdirSync(BIN);
symlinkSync(process.execPath, join(BIN, "node"));
symlinkSync(realpathSync(execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim()), join(BIN, "git"));
const stub = (name, body) => {
	writeFileSync(join(BIN, name), `#!/bin/sh\n${body}\n`);
	chmodSync(join(BIN, name), 0o755);
};
stub("pi", '[ "$1" = --version ] && echo 1.8.0; exit 0');
stub("hc", "echo 0.0.0");
stub("npm", "exit 0");

const read = (p) => readFileSync(p, "utf8");
const json = (p) => JSON.parse(read(p));
let n = 0;
/** A fresh HOME; app: with ~/.config/herdr-app holding the person's own layouts; config: an atrium.json to start with. */
function home({ app = true, config } = {}) {
	const h = join(T, `home-${++n}`);
	mkdirSync(join(h, ".pi"), { recursive: true });
	if (app) {
		mkdirSync(join(h, ".config/herdr-app/layouts"), { recursive: true });
		for (const f of ["main", "terminals", "win98"]) writeFileSync(join(h, `.config/herdr-app/layouts/${f}.json`), `{"id":"root","mine":"${f}"}\n`);
	}
	if (config) writeFileSync(join(h, ".pi/atrium.json"), JSON.stringify(config));
	return h;
}
function run(h, script, ...args) {
	const r = spawnSync("bash", [join(script === "install" ? ROOT : join(h, ".pi/atrium"), `${script}.sh`), ...args], {
		env: { HOME: h, PATH: `${BIN}:/usr/bin:/bin`, TMPDIR: T, PI_ATRIUM_PROVIDER: "", PI_ATRIUM_PROJECTS_ROOT: join(T, "projects") },
		encoding: "utf8",
	});
	const out = r.stdout + r.stderr;
	assert.equal(r.status, 0, out);
	return out;
}
const install = (h) => run(h, "install", "--yes", "--no-skills");
const dest = (h) => join(h, ".config/herdr-app/layouts/pi-atrium.json");
const others = { backpressure: { maxAwaiting: 4, remindAt: 2 }, allowCommands: ["make"], projectsRoot: ["~/work"] };

test("repo layout: Herdr App's structure, style A, the four points", () => {
	const l = json(LAYOUT);
	const all = [];
	const walk = (node) => (all.push(node), (node.children ?? []).forEach(walk));
	walk(l);
	assert.deepEqual([l.id, l.type, Array.isArray(l.children)], ["root", "row", true]);
	const byId = Object.fromEntries(all.map((x) => [x.id, x]));
	assert.equal(byId.main.content.tab, "active");
	assert.deepEqual(byId.spaces.content, { mod: "sheet-side", props: { part: "spaces" } });
	assert.deepEqual(byId.agents.content, { mod: "sheet-side", props: { part: "agents" } });
	assert.equal(byId.tabs.content.mod, "sheet-tabs");
	assert.equal(byId.panel.hidden, undefined);
	assert.equal(byId["panel-body"].type, "stack");
	assert.deepEqual(byId["panel-body"].children.map((c) => c.content.mod), ["files", "changes"]);
});

test("fresh install with Herdr App: layout installed, herdr.layout set; rerun updates without .bak; uninstall removes", () => {
	const h = home();
	const mine = ["main", "terminals", "win98"].map((f) => read(join(h, `.config/herdr-app/layouts/${f}.json`)));
	install(h);
	assert.equal(read(dest(h)), read(LAYOUT));
	assert.equal(json(join(h, ".pi/atrium.json")).herdr.layout, "pi-atrium");
	// an older pi-atrium layout installed by an earlier run: updated in place
	for (const p of [dest(h), join(h, ".pi/atrium-state/herdr-layout-installed.json")]) writeFileSync(p, '{"id":"root","old":1}\n');
	install(h);
	assert.equal(read(dest(h)), read(LAYOUT));
	assert.equal(existsSync(`${dest(h)}.bak`), false);
	assert.deepEqual(["main", "terminals", "win98"].map((f) => read(join(h, `.config/herdr-app/layouts/${f}.json`))), mine);
	const before = json(join(h, ".pi/atrium.json"));
	const out = run(h, "uninstall");
	assert.equal(existsSync(dest(h)), false, out);
	assert.deepEqual(json(join(h, ".pi/atrium.json")), { ...before, herdr: { ...before.herdr, layout: null } });
	assert.deepEqual(["main", "terminals", "win98"].map((f) => read(join(h, `.config/herdr-app/layouts/${f}.json`))), mine);
});

for (const [name, herdr, shown] of [
	["null", { herdr: { layout: null } }, "null"],
	["no field", {}, "沒有設定"],
	["another name", { herdr: { layout: "office" } }, '"office"'],
]) {
	test(`existing atrium.json, herdr.layout ${name}: becomes "pi-atrium", the old value is shown, the rest stays`, () => {
		const h = home({ config: { ...others, ...herdr } });
		const out = install(h);
		assert.match(out, new RegExp(`herdr\\.layout 設為 "pi-atrium"（原本：${shown}）`));
		assert.deepEqual(json(join(h, ".pi/atrium.json")), { ...others, herdr: { layout: "pi-atrium" } });
	});
}

test("pi-atrium.json of your own: backed up as .bak, restored by uninstall", () => {
	const h = home();
	writeFileSync(dest(h), '{"id":"root","mine":true}\n');
	assert.match(install(h), /已備份你原本的 pi-atrium\.json/);
	assert.equal(read(`${dest(h)}.bak`), '{"id":"root","mine":true}\n');
	assert.equal(read(dest(h)), read(LAYOUT));
	run(h, "uninstall");
	assert.equal(read(dest(h)), '{"id":"root","mine":true}\n');
});

test("unreadable atrium.json: left as it is, with a warning", () => {
	const h = home();
	writeFileSync(join(h, ".pi/atrium.json"), "{ not json");
	assert.match(install(h), /讀不懂 .*atrium\.json，沒有設定 herdr\.layout/);
	assert.equal(read(join(h, ".pi/atrium.json")), "{ not json");
});

test("no Herdr App: install succeeds, no ~/.config/herdr-app, herdr.layout as it was", () => {
	const h = home({ app: false, config: { ...others, herdr: { layout: "office" } } });
	install(h);
	assert.equal(existsSync(join(h, ".config/herdr-app")), false);
	assert.deepEqual(json(join(h, ".pi/atrium.json")), { ...others, herdr: { layout: "office" } });
	const fresh = home({ app: false });
	install(fresh);
	assert.equal(json(join(fresh, ".pi/atrium.json")).herdr.layout, null);
});

test("uninstall: your own pi-atrium.json and another herdr.layout stay", () => {
	const h = home({ config: { ...others, herdr: { layout: "office" } } });
	install(h);
	writeFileSync(dest(h), '{"id":"root","edited":true}\n'); // changed after install: yours now
	const cfg = { ...others, herdr: { layout: "office" } };
	writeFileSync(join(h, ".pi/atrium.json"), JSON.stringify(cfg));
	run(h, "uninstall");
	assert.equal(read(dest(h)), '{"id":"root","edited":true}\n');
	assert.deepEqual(json(join(h, ".pi/atrium.json")), cfg);
});

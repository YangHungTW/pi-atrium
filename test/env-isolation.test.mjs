// test/run.sh drops every PI_ATRIUM_* it inherits before it installs anything: an agent's session carries
// PI_ATRIUM_HOME=~/.pi/atrium and the like, and install.sh would rsync --delete this checkout there.
// Every PI_ATRIUM_* path is pointed at a sentinel under /tmp, run.sh runs up to the end of its install
// (PIKIT_STOP_AFTER_INSTALL=1), and not one sentinel may be created or written: the install went into the
// test HOME only. Without the clearing in run.sh this fails (its guard stops before the install, exit 1).
import "./no-real-remote.mjs";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
let failures = 0;
const check = (name, cond, extra = "") => {
	console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : `  ${extra}`}`);
	if (!cond) failures++;
};

// /tmp itself, not the TMPDIR: the sentinels stand for paths outside everything the tests own
const S = realpathSync(mkdtempSync("/tmp/pi-atrium-sentinel-"));
const sentinels = {
	PI_ATRIUM_HOME: join(S, "atrium"),
	PI_ATRIUM_ENV: join(S, "atrium.env"),
	PI_ATRIUM_CONFIG: join(S, "atrium.json"),
	PI_ATRIUM_DATA: join(S, "data"),
	PI_ATRIUM_BIN: join(S, "bin"),
	PI_ATRIUM_STATE: join(S, "state"),
	PI_ATRIUM_MEMORY: join(S, "memory"),
	PI_ATRIUM_LEDGER: join(S, "ledger"),
	PI_ATRIUM_BOARD: join(S, "board"),
	PI_ATRIUM_CREDENTIALS: join(S, "credentials"),
	PI_ATRIUM_WEBWRIGHT: join(S, "webwright"),
	PI_ATRIUM_SKILLS_DIR: join(S, "skills"),
	PI_ATRIUM_PROJECTS_ROOT: join(S, "projects"),
	PI_ATRIUM_PI_BIN: join(S, "pi"),
	PI_ATRIUM_SOMETHING_NEW: join(S, "new"), // one no list knows of: the clearing goes by prefix
};

const env = { ...process.env, ...sentinels, PIKIT_STOP_AFTER_INSTALL: "1" };
delete env.PIKIT_RUN_LANES;
const r = spawnSync("bash", ["test/run.sh"], { cwd: ROOT, env, encoding: "utf8", timeout: 600_000 });
const out = `${r.stdout ?? ""}${r.stderr ?? ""}`;

check("run.sh up to the install: exit 0", r.status === 0, `status ${r.status} signal ${r.signal}\n${out}`);
const line = /^install-only: ok (.+)$/m.exec(r.stdout ?? "");
check("installed into the test HOME", !!line && line[1].includes("/.test-work-") && !line[1].startsWith(S), out);
for (const [name, p] of Object.entries(sentinels)) check(`${name}: sentinel not created`, !existsSync(p), p);
const left = readdirSync(S);
check("nothing at all written under the sentinel folder", left.length === 0, JSON.stringify(left));
rmSync(S, { recursive: true, force: true });

process.exit(failures ? 1 : 0);

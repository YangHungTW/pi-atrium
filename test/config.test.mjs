// Settings file: ~/.pi/atrium.json (PI_ATRIUM_CONFIG), environment > file > built-in defaults.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const HOME = process.env.PIKIT_TEST_HOME;
const TMP = process.env.PIKIT_TEST_TMP;
const T = `${TMP}/config`;

rmSync(T, { recursive: true, force: true });
mkdirSync(T, { recursive: true });
process.env.HOME = HOME;
for (const k of Object.keys(process.env)) if (k.startsWith("PI_ATRIUM_")) delete process.env[k];

const { configFile, defaults, ENV_VARS, loadConfig } = await import("../extensions/lib/config.ts");

let failures = 0;
function check(name, cond, extra = "") {
	if (!cond) failures++;
	console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : `  ${extra}`}`);
}
const show = (x) => JSON.stringify(x);

let n = 0;
/** Write a settings file and return the environment that points to it. */
function withFile(content, env = {}) {
	const file = `${T}/atrium-${++n}.json`;
	writeFileSync(file, typeof content === "string" ? content : JSON.stringify(content));
	return { PI_ATRIUM_CONFIG: file, ...env };
}

// 1. no file: built-in defaults -----------------------------------------------------------
const none = loadConfig({ PI_ATRIUM_CONFIG: `${T}/missing.json` });
check("no file: no error", none.error === undefined, none.error);
check("no file: backpressure.maxAwaiting is null (no limit)", none.config.backpressure.maxAwaiting === null, show(none.config));
check("no file: backpressure.remindAt is 1", none.config.backpressure.remindAt === 1, show(none.config));
check("no file: herdr.layout is null", none.config.herdr.layout === null, show(none.config));
check("no file: worktrees null (herdr's folder)", none.config.worktrees === null, show(none.config));
check(
	"no file: folders default under HOME",
	show(none.config.projectsRoot) === show([join(HOME, "projects")]) && none.config.tasksRoot === join(HOME, "pi-tasks") && show(none.config.adminZones) === "[]",
	show(none.config),
);
check("default file is ~/.pi/atrium.json", configFile({}) === join(HOME, ".pi", "atrium.json"), configFile({}));
check("PI_ATRIUM_CONFIG picks another file, ~ expanded", configFile({ PI_ATRIUM_CONFIG: "~/x/a.json" }) === join(HOME, "x", "a.json"), configFile({ PI_ATRIUM_CONFIG: "~/x/a.json" }));
check("an empty file path counts as not set", configFile({ PI_ATRIUM_CONFIG: "" }) === join(HOME, ".pi", "atrium.json"));

// 2. the file over the defaults --------------------------------------------------------------
const fileEnv = withFile({
	backpressure: { maxAwaiting: 5, remindAt: 2 },
	projectsRoot: ["~/code", "/srv/repos"],
	worktrees: "~/wt",
	tasksRoot: "/data/tasks",
	adminZones: ["~/dotfiles"],
	herdr: { layout: "office" },
});
const f = loadConfig(fileEnv);
check("file: read without error", f.error === undefined, f.error);
check("file: backpressure applied", f.config.backpressure.maxAwaiting === 5 && f.config.backpressure.remindAt === 2, show(f.config));
check("file: projectsRoot list, ~ expanded", show(f.config.projectsRoot) === show([join(HOME, "code"), "/srv/repos"]), show(f.config.projectsRoot));
check("file: worktrees, tasksRoot, adminZones", f.config.worktrees === join(HOME, "wt") && f.config.tasksRoot === "/data/tasks" && show(f.config.adminZones) === show([join(HOME, "dotfiles")]), show(f.config));
check("file: herdr.layout", f.config.herdr.layout === "office", show(f.config));
const single = loadConfig(withFile({ projectsRoot: "~/one" }));
check("file: projectsRoot may be one folder", show(single.config.projectsRoot) === show([join(HOME, "one")]), show(single));
const partial = loadConfig(withFile({ backpressure: { remindAt: 3 } }));
check("file: fields left out keep their defaults", partial.config.backpressure.maxAwaiting === null && partial.config.backpressure.remindAt === 3 && partial.config.herdr.layout === null, show(partial.config));
const explicitNull = loadConfig(withFile({ backpressure: { maxAwaiting: null } }));
check("file: maxAwaiting null is allowed", explicitNull.error === undefined && explicitNull.config.backpressure.maxAwaiting === null, show(explicitNull));

// 3. environment over the file ---------------------------------------------------------------
const e = loadConfig({
	...fileEnv,
	PI_ATRIUM_MAX_AWAITING: "7",
	PI_ATRIUM_REMIND_AT: "4",
	PI_ATRIUM_PROJECTS_ROOT: "~/a:/b",
	PI_ATRIUM_WORKTREES: "/w",
	PI_ATRIUM_TASKS_ROOT: "~/t",
	PI_ATRIUM_ADMIN_ZONES: "~/z:/y",
	PI_ATRIUM_HERDR_LAYOUT: "terminals",
});
check("env: no error", e.error === undefined, e.error);
check("env beats file: backpressure", e.config.backpressure.maxAwaiting === 7 && e.config.backpressure.remindAt === 4, show(e.config));
check("env beats file: projectsRoot (colon-separated)", show(e.config.projectsRoot) === show([join(HOME, "a"), "/b"]), show(e.config.projectsRoot));
check("env beats file: worktrees, tasksRoot, adminZones", e.config.worktrees === "/w" && e.config.tasksRoot === join(HOME, "t") && show(e.config.adminZones) === show([join(HOME, "z"), "/y"]), show(e.config));
check("env beats file: herdr.layout", e.config.herdr.layout === "terminals", show(e.config));
const noLimit = loadConfig({ ...fileEnv, PI_ATRIUM_MAX_AWAITING: "none" });
check("env: PI_ATRIUM_MAX_AWAITING=none turns the file's limit off", noLimit.config.backpressure.maxAwaiting === null, show(noLimit));
const empty = loadConfig({ ...fileEnv, PI_ATRIUM_MAX_AWAITING: "", PI_ATRIUM_PROJECTS_ROOT: "  " });
check("env: empty variables count as not set (file wins)", empty.config.backpressure.maxAwaiting === 5 && show(empty.config.projectsRoot) === show(f.config.projectsRoot), show(empty));
const envOnly = loadConfig({ PI_ATRIUM_CONFIG: `${T}/missing.json`, PI_ATRIUM_MAX_AWAITING: "2" });
check("env beats defaults when there is no file", envOnly.config.backpressure.maxAwaiting === 2 && envOnly.config.backpressure.remindAt === 1, show(envOnly));
check("every field has an environment variable", Object.keys(ENV_VARS).length === 7 && Object.values(ENV_VARS).every((v) => v.startsWith("PI_ATRIUM_")));

// 4. mistakes are reported, never silently ignored ------------------------------------------
const unknownTop = loadConfig(withFile({ backpressure: { maxAwaiting: 5 }, maxAwaiting: 3 }));
check(
	"unknown field: clear error naming the field and the file",
	unknownTop.error?.includes("不認得") && unknownTop.error.includes("maxAwaiting") && unknownTop.error.includes("atrium-") && unknownTop.error.includes("可用"),
	unknownTop.error,
);
check("unknown field: the whole file is left out", unknownTop.config.backpressure.maxAwaiting === null, show(unknownTop.config));
const unknownNested = loadConfig(withFile({ backpressure: { maxWaiting: 5 } }));
check("unknown nested field: error names its section", unknownNested.error?.includes("backpressure") && unknownNested.error.includes("maxWaiting"), unknownNested.error);
const unknownHerdr = loadConfig(withFile({ herdr: { layout: "office", theme: "x" } }));
check("unknown field under herdr refused", unknownHerdr.error?.includes("theme") && unknownHerdr.config.herdr.layout === null, show(unknownHerdr));
const wrongType = loadConfig(withFile({ backpressure: { maxAwaiting: "3" } }));
check("wrong type refused", wrongType.error?.includes("maxAwaiting") && wrongType.error.includes("正整數"), wrongType.error);
const zero = loadConfig(withFile({ backpressure: { remindAt: 0 } }));
check("remindAt 0 refused", zero.error?.includes("remindAt"), zero.error);
const relative = loadConfig(withFile({ projectsRoot: "projects" }));
check("relative folder refused", relative.error?.includes("projectsRoot"), relative.error);
const badJson = loadConfig(withFile("{ backpressure: "));
check("broken JSON: clear error", badJson.error?.includes("不是合法的 JSON") && badJson.config.backpressure.maxAwaiting === null, show(badJson));
const notObject = loadConfig(withFile("[]"));
check("not an object refused", notObject.error?.includes("物件"), notObject.error);
const badEnv = loadConfig({ ...fileEnv, PI_ATRIUM_MAX_AWAITING: "lots", PI_ATRIUM_HERDR_LAYOUT: "main" });
check(
	"wrong environment variable: reported, left out alone",
	badEnv.error?.includes("PI_ATRIUM_MAX_AWAITING=lots") && badEnv.config.backpressure.maxAwaiting === 5 && badEnv.config.herdr.layout === "main",
	show(badEnv),
);
check("defaults() is a fresh copy each time", defaults() !== defaults() && defaults().backpressure !== defaults().backpressure);

// 5. the rest of pi-atrium reads its folders from the settings --------------------------------
mkdirSync(join(HOME, ".pi"), { recursive: true });
const realFile = join(HOME, ".pi", "atrium.json");
writeFileSync(realFile, JSON.stringify({ projectsRoot: "~/from-file", tasksRoot: "~/tasks-from-file", worktrees: "~/wt-from-file" }));
const common = await import("../extensions/lib/common.ts");
check("common: projectRoots() from ~/.pi/atrium.json", show(common.projectRoots()) === show([join(HOME, "from-file")]), show(common.projectRoots()));
check("common: TASKS_ROOT from the file", common.TASKS_ROOT === join(HOME, "tasks-from-file"), common.TASKS_ROOT);
check("common: herdrWorktreesRoot() from the file", common.herdrWorktreesRoot() === join(HOME, "wt-from-file"), common.herdrWorktreesRoot());
process.env.PI_ATRIUM_PROJECTS_ROOT = `${T}/env-projects`;
check("common: the environment still wins", show(common.projectRoots()) === show([`${T}/env-projects`]), show(common.projectRoots()));
delete process.env.PI_ATRIUM_PROJECTS_ROOT;
const { adminZones } = await import("../extensions/admin.ts");
check("admin may change atrium.json (with approval)", adminZones().includes(realFile), show(adminZones()));
rmSync(realFile);
const { BASH_RULES } = await import("../extensions/lib/rules.ts");
check("shell writes to atrium.json ask first", BASH_RULES.some((r) => r.id === "protected-config" && r.pattern.test(`echo '{}' > ~/.pi/atrium.json`)));

process.exit(failures ? 1 : 0);

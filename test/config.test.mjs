// Settings file: ~/.pi/atrium.json (PI_ATRIUM_CONFIG), environment > file > built-in defaults.
import "./no-real-remote.mjs";
import { execFileSync } from "node:child_process";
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
check("every field has an environment variable", Object.keys(ENV_VARS).length === 27 && Object.values(ENV_VARS).every((v) => v.startsWith("PI_ATRIUM_")));

// allowCommands: the global list of commands the permission gate does not ask about (file only)
check("no file: allowCommands is an empty list", show(none.config.allowCommands) === "[]", show(none.config));
const allowFile = loadConfig(withFile({ allowCommands: ["rm -rf dist", "bin/seed-test *"] }));
check("allowCommands read from the file", !allowFile.error && show(allowFile.config.allowCommands) === show(["rm -rf dist", "bin/seed-test *"]), show(allowFile));
check("allowCommands: [] is kept as an empty list (turns the list off)", show(loadConfig(withFile({ allowCommands: [] })).config.allowCommands) === "[]");
for (const bad of ["rm -rf dist", [""], ["  "], [1], ["a\nb"], { a: 1 }]) {
	const r = loadConfig(withFile({ allowCommands: bad, backpressure: { maxAwaiting: 4 } }));
	check(`allowCommands ${show(bad)}: an error, and the whole file is left out`, r.error?.includes("allowCommands") && show(r.config.allowCommands) === "[]" && r.config.backpressure.maxAwaiting === null, show(r));
}
check("allowCommands has no environment variable (file only)", !Object.keys(ENV_VARS).includes("allowCommands") && !Object.values(ENV_VARS).some((v) => /ALLOW_COMMANDS/.test(v)));

// allowWrite: folders the write and edit tools change without the outside-the-project ask (file only)
check("no file: allowWrite is an empty list", show(none.config.allowWrite) === "[]", show(none.config));
const writeFile = loadConfig(withFile({ allowWrite: ["~/notes", "/srv/shared/"] }));
check("allowWrite read from the file, ~ expanded, resolved", !writeFile.error && show(writeFile.config.allowWrite) === show([`${HOME}/notes`, "/srv/shared"]), show(writeFile));
for (const bad of ["~/notes", ["notes"], [""], [1], ["/"], ["~"], ["~/"], [HOME], ["/srv/.."]]) {
	const r = loadConfig(withFile({ allowWrite: bad, backpressure: { maxAwaiting: 4 } }));
	check(`allowWrite ${show(bad)}: an error, and the whole file is left out`, r.error?.includes("allowWrite") && show(r.config.allowWrite) === "[]" && r.config.backpressure.maxAwaiting === null, show(r));
}
check("allowWrite has no environment variable (file only)", !Object.keys(ENV_VARS).includes("allowWrite") && !Object.values(ENV_VARS).some((v) => /ALLOW_WRITE/.test(v)));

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
// herdr.worktreeSpace: "click" by default (the Agents tree opens a requirement's space); "auto": req_worktree opens it
check("no file: herdr.worktreeSpace is click", none.config.herdr.worktreeSpace === "click", show(none.config));
const autoSpace = loadConfig(withFile({ herdr: { worktreeSpace: "auto" } }));
check("file: herdr.worktreeSpace auto", autoSpace.error === undefined && autoSpace.config.herdr.worktreeSpace === "auto" && autoSpace.config.herdr.layout === null, show(autoSpace));
const badSpace = loadConfig(withFile({ herdr: { layout: "office", worktreeSpace: "always" } }));
check("file: wrong herdr.worktreeSpace refused, whole file left out", badSpace.error?.includes("herdr.worktreeSpace") && badSpace.config.herdr.worktreeSpace === "click" && badSpace.config.herdr.layout === null, show(badSpace));
const envSpace = loadConfig({ ...withFile({ herdr: { worktreeSpace: "click" } }), PI_ATRIUM_HERDR_WORKTREE_SPACE: "auto" });
check("env beats file: herdr.worktreeSpace", envSpace.error === undefined && envSpace.config.herdr.worktreeSpace === "auto", show(envSpace));
const badEnvSpace = loadConfig({ ...withFile({ herdr: { worktreeSpace: "auto" } }), PI_ATRIUM_HERDR_WORKTREE_SPACE: "yes" });
check("wrong PI_ATRIUM_HERDR_WORKTREE_SPACE: reported, the file's value kept", badEnvSpace.error?.includes("PI_ATRIUM_HERDR_WORKTREE_SPACE=yes") && badEnvSpace.config.herdr.worktreeSpace === "auto", show(badEnvSpace));
check("defaults() is a fresh copy each time", defaults() !== defaults() && defaults().backpressure !== defaults().backpressure && defaults().confirm !== defaults().confirm);

// 4b. confirm: fewer confirms by default, each setting can go back to its old value -----------------
check(
	"no file: confirm defaults are the new behaviour",
	show(none.config.confirm) === show({ gateCmdsWithPlan: true, autoStagingPr: true, doubleConfirm: "prod" }),
	show(none.config.confirm),
);
const legacy = loadConfig(withFile({ confirm: { gateCmdsWithPlan: false, autoStagingPr: false, doubleConfirm: "all" } }));
check(
	"file: confirm set back to the old values",
	legacy.error === undefined && show(legacy.config.confirm) === show({ gateCmdsWithPlan: false, autoStagingPr: false, doubleConfirm: "all" }),
	show(legacy),
);
const oneOff = loadConfig(withFile({ confirm: { autoStagingPr: false } }));
check(
	"file: confirm fields left out keep their defaults",
	show(oneOff.config.confirm) === show({ gateCmdsWithPlan: true, autoStagingPr: false, doubleConfirm: "prod" }),
	show(oneOff.config.confirm),
);
const badDouble = loadConfig(withFile({ confirm: { doubleConfirm: "staging" } }));
check(
	"confirm.doubleConfirm other than prod / all refused, the whole file left out",
	badDouble.error?.includes("confirm.doubleConfirm") && badDouble.config.confirm.doubleConfirm === "prod",
	show(badDouble),
);
const badBool = loadConfig(withFile({ confirm: { gateCmdsWithPlan: "no" } }));
check("confirm.gateCmdsWithPlan must be true or false", badBool.error?.includes("confirm.gateCmdsWithPlan") && badBool.config.confirm.gateCmdsWithPlan === true, show(badBool));
const unknownConfirm = loadConfig(withFile({ confirm: { autoProdPr: true } }));
check("unknown field under confirm refused", unknownConfirm.error?.includes("confirm") && unknownConfirm.error.includes("autoProdPr"), unknownConfirm.error);
const confirmEnv = loadConfig({
	...withFile({ confirm: { gateCmdsWithPlan: true, doubleConfirm: "prod" } }),
	PI_ATRIUM_GATE_CMDS_WITH_PLAN: "false",
	PI_ATRIUM_AUTO_STAGING_PR: "false",
	PI_ATRIUM_DOUBLE_CONFIRM: "all",
});
check(
	"env beats file: confirm settings",
	confirmEnv.error === undefined && show(confirmEnv.config.confirm) === show({ gateCmdsWithPlan: false, autoStagingPr: false, doubleConfirm: "all" }),
	show(confirmEnv),
);
const badConfirmEnv = loadConfig({ PI_ATRIUM_CONFIG: `${T}/missing.json`, PI_ATRIUM_AUTO_STAGING_PR: "yes", PI_ATRIUM_DOUBLE_CONFIRM: "never" });
check(
	"wrong confirm environment variables: reported, left out",
	badConfirmEnv.error?.includes("PI_ATRIUM_AUTO_STAGING_PR=yes") && badConfirmEnv.error.includes("PI_ATRIUM_DOUBLE_CONFIRM=never") && badConfirmEnv.config.confirm.autoStagingPr === true,
	show(badConfirmEnv),
);

// 4c. sandbox: engine mode's sandbox (lib/sandbox.ts) only gets more limits from here ------------------------
check("no file: sandbox adds nothing (4800 and the built-in secrets are in lib/sandbox.ts)", show(none.config.sandbox) === show({ hubPorts: [], denyRead: [] }), show(none.config.sandbox));
const sb = loadConfig(withFile({ sandbox: { hubPorts: [4801, 9000], denyRead: ["~/atrium/data", "/srv/hub"] } }));
check(
	"file: sandbox.hubPorts and sandbox.denyRead, ~ expanded",
	sb.error === undefined && show(sb.config.sandbox) === show({ hubPorts: [4801, 9000], denyRead: [join(HOME, "atrium", "data"), "/srv/hub"] }),
	show(sb),
);
const sbEnv = loadConfig({ ...withFile({ sandbox: { hubPorts: [4801] } }), PI_ATRIUM_SANDBOX_HUB_PORTS: "4802, 4803", PI_ATRIUM_SANDBOX_DENY_READ: "~/hub:/srv/x" });
check(
	"env beats file: PI_ATRIUM_SANDBOX_HUB_PORTS (commas or colons), PI_ATRIUM_SANDBOX_DENY_READ (colons)",
	sbEnv.error === undefined && show(sbEnv.config.sandbox) === show({ hubPorts: [4802, 4803], denyRead: [join(HOME, "hub"), "/srv/x"] }),
	show(sbEnv),
);
for (const [what, bad] of [
	["a port out of range", { hubPorts: [70000] }],
	["a port as text", { hubPorts: ["4801"] }],
	["a relative folder", { denyRead: ["data"] }],
	["an unknown field", { allowWrite: ["/"] }],
]) {
	const r = loadConfig(withFile({ sandbox: bad }));
	check(`file: sandbox with ${what} refused, the whole file left out`, r.error?.includes("sandbox") && show(r.config.sandbox) === show({ hubPorts: [], denyRead: [] }), show(r));
}
const sbBadEnv = loadConfig({ ...withFile({ sandbox: { hubPorts: [4801] } }), PI_ATRIUM_SANDBOX_HUB_PORTS: "hub", PI_ATRIUM_SANDBOX_DENY_READ: "rel/x" });
check(
	"wrong sandbox variables: reported, left out alone (the file's value stays)",
	sbBadEnv.error?.includes("PI_ATRIUM_SANDBOX_HUB_PORTS=hub") && sbBadEnv.error.includes("PI_ATRIUM_SANDBOX_DENY_READ=rel/x") && show(sbBadEnv.config.sandbox) === show({ hubPorts: [4801], denyRead: [] }),
	show(sbBadEnv),
);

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


// PI_ATRIUM_DATA: one office's data root --------------------------------------------------------
const DATA = `${T}/office-data`;
const { dataDir } = await import("../extensions/lib/config.ts");
check("PI_ATRIUM_DATA unset: no data root", dataDir({}) === undefined && dataDir({ PI_ATRIUM_DATA: "  " }) === undefined);
check("PI_ATRIUM_DATA: atrium.json and tasks live under it", configFile({ PI_ATRIUM_DATA: DATA }) === `${DATA}/atrium.json` && loadConfig({ PI_ATRIUM_DATA: DATA }).config.tasksRoot === `${DATA}/tasks`);
check("PI_ATRIUM_DATA: ~ expanded", dataDir({ PI_ATRIUM_DATA: "~/office" }) === join(HOME, "office"));
check("PI_ATRIUM_CONFIG beats PI_ATRIUM_DATA", configFile({ PI_ATRIUM_DATA: DATA, PI_ATRIUM_CONFIG: `${T}/own.json` }) === `${T}/own.json`);
check("PI_ATRIUM_TASKS_ROOT beats PI_ATRIUM_DATA", loadConfig({ PI_ATRIUM_DATA: DATA, PI_ATRIUM_TASKS_ROOT: "/srv/tasks" }).config.tasksRoot === "/srv/tasks");
mkdirSync(DATA, { recursive: true });
writeFileSync(`${DATA}/atrium.json`, JSON.stringify({ tasksRoot: "/data/t", backpressure: { maxAwaiting: 7 } }));
const fromData = loadConfig({ PI_ATRIUM_DATA: DATA });
check("PI_ATRIUM_DATA: its atrium.json is read, and its tasksRoot beats the data default", fromData.config.tasksRoot === "/data/t" && fromData.config.backpressure.maxAwaiting === 7, show(fromData));
check("PI_ATRIUM_DATA unset: same files as before", configFile({}) === join(HOME, ".pi", "atrium.json") && loadConfig({ PI_ATRIUM_CONFIG: `${T}/missing.json` }).config.tasksRoot === join(HOME, "pi-tasks"));

/** The data paths common.ts computes when it loads under `env` (a fresh process each time). */
function paths(env) {
	const code = `const c = await import(${show(new URL("../extensions/lib/common.ts", import.meta.url).pathname)});
console.log(JSON.stringify({ state: c.STATE_DIR, board: c.BOARD_DIR, ledger: c.LEDGER_DIR, memory: c.MEMORY_ROOT, tasks: c.TASKS_ROOT, impossible: c.IMPOSSIBLE_FILE, home: c.ATRIUM_HOME }));`;
	const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("PI_ATRIUM_")));
	const out = execFileSync(process.execPath, ["--experimental-strip-types", "--no-warnings", "--input-type=module", "-e", code], { env: { ...clean, HOME, ...env }, encoding: "utf8" });
	return JSON.parse(out);
}
const underData = paths({ PI_ATRIUM_DATA: DATA });
check(
	"PI_ATRIUM_DATA: state, board, ledger, memory, tasks, impossible.json under it",
	show(underData) ===
		show({ state: `${DATA}/atrium-state`, board: `${DATA}/board`, ledger: `${DATA}/ledger`, memory: `${DATA}/memory`, tasks: "/data/t", impossible: `${DATA}/impossible.json`, home: join(HOME, ".pi", "atrium") }),
	show(underData),
);
const own = paths({ PI_ATRIUM_DATA: DATA, PI_ATRIUM_BOARD: `${T}/own-board`, PI_ATRIUM_MEMORY: `${T}/own-memory` });
check("each variable beats PI_ATRIUM_DATA", own.board === `${T}/own-board` && own.memory === `${T}/own-memory` && own.state === `${DATA}/atrium-state`, show(own));
const before = paths({});
check(
	"PI_ATRIUM_DATA unset: every path as before",
	show(before) ===
		show({ state: join(HOME, ".pi", "atrium-state"), board: join(HOME, ".pi", "board"), ledger: join(HOME, ".pi", "ledger"), memory: join(HOME, ".pi", "memory"), tasks: join(HOME, "pi-tasks"), impossible: join(HOME, ".pi", "impossible.json"), home: join(HOME, ".pi", "atrium") }),
	show(before),
);

// shell writes into the data root ask first, like ~/.pi (a fresh process: the rules read the env when they load)
const rulesWith = (env, cmd) =>
	execFileSync(
		process.execPath,
		["--experimental-strip-types", "--no-warnings", "--input-type=module", "-e", `const { BASH_RULES } = await import(${show(new URL("../extensions/lib/rules.ts", import.meta.url).pathname)}); console.log(BASH_RULES.filter((r) => r.pattern.test(${show(cmd)})).map((r) => r.id).join(","));`],
		{ env: { ...process.env, ...env }, encoding: "utf8" },
	).trim();
check("PI_ATRIUM_DATA: shell writes into it ask first", rulesWith({ PI_ATRIUM_DATA: DATA }, `echo '{}' > ${DATA}/board/shop/x.json`) === "protected-data");
check("PI_ATRIUM_DATA: reading it is not asked", rulesWith({ PI_ATRIUM_DATA: DATA }, `cat ${DATA}/board/shop/x.json`) === "" && rulesWith({ PI_ATRIUM_DATA: DATA }, `echo x > ${DATA}-other/y`) === "");
check("PI_ATRIUM_DATA unset: no extra rule", !BASH_RULES.some((r) => r.id === "protected-data"));

// PI_ATRIUM_TEST_CLOCK (test/baseline.test.mjs): fixes the time pi-atrium records; unset or not a time, the real clock
const clockWith = (value) => {
	const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== "PI_ATRIUM_TEST_CLOCK"));
	const code = `const { clock } = await import(${show(new URL("../extensions/lib/common.ts", import.meta.url).pathname)}); console.log(clock().toISOString());`;
	const env = value === undefined ? clean : { ...clean, PI_ATRIUM_TEST_CLOCK: value };
	return execFileSync(process.execPath, ["--experimental-strip-types", "--no-warnings", "--input-type=module", "-e", code], { env: { ...env, HOME }, encoding: "utf8" }).trim();
};
const near = (iso, ms = 60_000) => Math.abs(Date.parse(iso) - Date.now()) < ms;
check("test clock: set, every reading is that time", clockWith("2026-12-08T09:00:00.000Z") === "2026-12-08T09:00:00.000Z");
const realClock = clockWith(undefined);
check("test clock: unset, the real clock", near(realClock), realClock);
const badClock = clockWith("not a time");
check("test clock: not a time, the real clock", near(badClock), badClock);

process.exit(failures ? 1 : 0);

// The development skills install.sh puts in ~/.agents/skills (scripts/install-skills.mjs): yours are never
// touched, an update replaces only what it installed, uninstall removes only what nobody changed.
import "./no-real-remote.mjs";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const TMP = process.env.PIKIT_TEST_TMP ?? mkdtempSync(join(tmpdir(), "pi-atrium-skills-"));
const T = `${TMP}/skills-install`;
rmSync(T, { recursive: true, force: true });
mkdirSync(T, { recursive: true });

const SCRIPT = fileURLToPath(new URL("../scripts/install-skills.mjs", import.meta.url));
const REPO_SKILLS = fileURLToPath(new URL("../skills", import.meta.url));
const { install, uninstall, hashDir } = await import(SCRIPT);

let failures = 0;
function check(name, cond, extra = "") {
	if (!cond) failures++;
	console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : `  ${extra}`}`);
}
const show = (x) => JSON.stringify(x);
const skill = (root, name, body, extra = {}) => {
	mkdirSync(join(root, name), { recursive: true });
	writeFileSync(join(root, name, "SKILL.md"), `---\nname: ${name}\ndescription: ${name} skill\n---\n${body}\n`);
	for (const [f, c] of Object.entries(extra)) {
		mkdirSync(join(root, name, f, ".."), { recursive: true });
		writeFileSync(join(root, name, f), c);
	}
};
const read = (p) => readFileSync(p, "utf8");

// 0. the skills this repo brings -----------------------------------------------------------------
const brought = readdirSync(REPO_SKILLS).sort();
const wanted = ["code-review", "commit-pr", "debug", "go-conventions", "node-conventions", "python-conventions", "rails-conventions", "testing", "webwright", "write-doc"];
check("repo: brings the agreed skills", show(brought) === show(wanted), show(brought));
for (const name of brought) {
	const md = read(join(REPO_SKILLS, name, "SKILL.md"));
	const fm = /^---\n([\s\S]*?)\n---\n/.exec(md)?.[1] ?? "";
	check(`repo: ${name} has a name matching its folder and a description`, new RegExp(`^name: ${name}$`, "m").test(fm) && /^description: \S/m.test(fm), fm.slice(0, 200));
}
check("repo: webwright names its Python by placeholder", read(join(REPO_SKILLS, "webwright", "SKILL.md")).includes("@WEBWRIGHT_PYTHON@"));
check("repo: webwright keeps its licence", existsSync(join(REPO_SKILLS, "webwright", "LICENSE")));

// 1. a fresh install ---------------------------------------------------------------------------------
const FROM = `${T}/from`;
const TO = `${T}/home/.agents/skills`;
const MAN = `${T}/state/skills-installed.json`;
skill(FROM, "alpha", "Python: @PY@", { "reference/notes.md": "uses @PY@ too", "data.bin": "@PY@ stays" });
skill(FROM, "beta", "beta v1");
mkdirSync(`${FROM}/not-a-skill`, { recursive: true }); // no SKILL.md
mkdirSync(TO, { recursive: true });
skill(TO, "mine", "my own skill"); // yours, not brought
skill(TO, "beta-own", "x");
const vars = { PY: "/opt/ww/bin/python" };
let out = install({ from: FROM, to: TO, manifest: MAN, vars });
check("install: copies each skill", show(out) === show(["installed alpha", "installed beta"]), show(out));
check("install: fills @NAME@ in .md files", read(`${TO}/alpha/SKILL.md`).includes("Python: /opt/ww/bin/python") && read(`${TO}/alpha/reference/notes.md`) === "uses /opt/ww/bin/python too");
check("install: other files as they are", read(`${TO}/alpha/data.bin`) === "@PY@ stays");
check("install: a folder without SKILL.md is not a skill", !existsSync(`${TO}/not-a-skill`));
check("install: your own skills untouched", read(`${TO}/mine/SKILL.md`).includes("my own skill"));
let man = JSON.parse(read(MAN));
check("install: records what it wrote", Object.keys(man.skills).sort().join() === "alpha,beta" && man.skills.alpha.hash === hashDir(`${TO}/alpha`) && man.skills.alpha.dir === TO, show(man));
check("install: no temporary folders left", readdirSync(TO).every((n) => !n.includes(".pi-atrium-")), show(readdirSync(TO)));

// 2. again, nothing changed ----------------------------------------------------------------------------
out = install({ from: FROM, to: TO, manifest: MAN, vars });
check("again: nothing to do", show(out) === show(["current alpha", "current beta"]), show(out));

// 3. an update: replaces only what it installed and nobody changed ----------------------------------------
skill(FROM, "beta", "beta v2");
out = install({ from: FROM, to: TO, manifest: MAN, vars });
check("update: a skill as installed is replaced", out.includes("updated beta") && read(`${TO}/beta/SKILL.md`).includes("beta v2"), show(out));
writeFileSync(`${TO}/beta/SKILL.md`, "my edits");
skill(FROM, "beta", "beta v3");
out = install({ from: FROM, to: TO, manifest: MAN, vars });
check("update: a skill you changed is kept, and said so", out.some((l) => l.startsWith("kept beta")) && read(`${TO}/beta/SKILL.md`) === "my edits", show(out));
check("update: a kept skill is no longer recorded (uninstall leaves it)", !("beta" in JSON.parse(read(MAN)).skills), read(MAN));

// 4. same name already yours -------------------------------------------------------------------------------
skill(FROM, "mine", "pi-atrium's mine");
out = install({ from: FROM, to: TO, manifest: MAN, vars });
check("same name: yours is kept", out.some((l) => l.startsWith("kept mine")) && read(`${TO}/mine/SKILL.md`).includes("my own skill"), show(out));
check("same name: not recorded", !("mine" in JSON.parse(read(MAN)).skills));
rmSync(`${FROM}/mine`, { recursive: true });
skill(FROM, "linked", "pi-atrium's");
symlinkSync(`${TO}/mine`, `${TO}/linked`);
out = install({ from: FROM, to: TO, manifest: MAN, vars });
check("symlink: left alone", out.some((l) => l.startsWith("kept linked")) && read(`${TO}/linked/SKILL.md`).includes("my own skill"), show(out));
rmSync(`${FROM}/linked`, { recursive: true });

// 5. a placeholder value that changes is an update of an unchanged skill ------------------------------------
out = install({ from: FROM, to: TO, manifest: MAN, vars: { PY: "/elsewhere/python" } });
check("vars: a new value updates the skill", out.includes("updated alpha") && read(`${TO}/alpha/SKILL.md`).includes("/elsewhere/python"), show(out));

// 6. no longer brought: removed while unchanged ---------------------------------------------------------------
skill(FROM, "gamma", "gamma");
install({ from: FROM, to: TO, manifest: MAN, vars });
rmSync(`${FROM}/gamma`, { recursive: true });
out = install({ from: FROM, to: TO, manifest: MAN, vars });
check("dropped: an unchanged skill this no longer brings is removed", out.some((l) => l.startsWith("removed gamma")) && !existsSync(`${TO}/gamma`), show(out));

// 7. uninstall ---------------------------------------------------------------------------------------------------
skill(FROM, "delta", "delta");
install({ from: FROM, to: TO, manifest: MAN, vars });
writeFileSync(`${TO}/delta/extra.md`, "added by you");
out = uninstall({ manifest: MAN });
check("uninstall: removes what it installed", out.includes("removed alpha") && !existsSync(`${TO}/alpha`), show(out));
check("uninstall: keeps one changed since", out.some((l) => l.startsWith("kept delta")) && existsSync(`${TO}/delta/extra.md`), show(out));
check("uninstall: yours stay", existsSync(`${TO}/mine/SKILL.md`) && existsSync(`${TO}/beta-own/SKILL.md`) && read(`${TO}/beta/SKILL.md`) === "my edits");
check("uninstall: the list goes", !existsSync(MAN));
check("uninstall: without a list, nothing", show(uninstall({ manifest: MAN })) === "[]");

// 8. the command line, as install.sh and uninstall.sh run it ----------------------------------------------------------
const TO2 = `${T}/home2/.agents/skills`;
const MAN2 = `${T}/state2/skills-installed.json`;
const cli = (...a) => execFileSync(process.execPath, [SCRIPT, ...a], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
out = cli("install", "--from", REPO_SKILLS, "--to", TO2, "--manifest", MAN2, "--var", "WEBWRIGHT_PYTHON=/x/ww/bin/python");
check("cli: installs this repo's skills", wanted.every((n) => existsSync(`${TO2}/${n}/SKILL.md`)), out);
check("cli: webwright gets its Python", read(`${TO2}/webwright/SKILL.md`).includes("/x/ww/bin/python") && !read(`${TO2}/webwright/SKILL.md`).includes("@WEBWRIGHT_PYTHON@"));
let bad = "";
try {
	cli("install", "--from", REPO_SKILLS, "--to", TO2, "--manifest", MAN2, "--var", "lower=1");
} catch (e) {
	bad = `${e.status}`;
}
check("cli: a bad --var stops with 2", bad === "2", bad);
out = cli("uninstall", "--manifest", MAN2);
check("cli: uninstall removes them all", wanted.every((n) => !existsSync(`${TO2}/${n}`)) && readdirSync(TO2).length === 0, out);

process.exit(failures ? 1 : 0);

// atrium.json allowWrite: folders the write and edit tools change without the outside-the-project ask.
// The list is asked about once, whole (and again when it changes); only the outside-cwd ask is skipped: what the gate
// checks before it (pi-atrium's own data, secrets) stays. The real path counts. The gate runs in child processes.
import "./no-real-remote.mjs";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const TMP = process.env.PIKIT_TEST_TMP ?? mkdtempSync(join(tmpdir(), "pi-atrium-allow-write-"));
const T = `${TMP}/allow-write`;
const REPO = new URL("..", import.meta.url).pathname.replace(/\/$/, "");
rmSync(T, { recursive: true, force: true });
for (const d of ["project", "notes", "other", "tmp"]) mkdirSync(`${T}/${d}`, { recursive: true });
symlinkSync(`${T}/other`, `${T}/notes/escape`); // a link inside an allowed folder to one that is not
for (const k of Object.keys(process.env)) if (k.startsWith("PI_ATRIUM_") || k === "HC_TERMINAL_ID") delete process.env[k];
const DATA = `${T}/data`;
const CONFIG = `${T}/atrium.json`;
// TMPDIR in the children is a folder of its own: T itself must count as outside the project
Object.assign(process.env, { PI_ATRIUM_DATA: DATA, PI_ATRIUM_CONFIG: CONFIG, TMPDIR: `${T}/tmp` });

let failures = 0;
const check = (name, cond, extra = "") => {
	console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : `  ${extra}`}`);
	if (!cond) failures++;
};
const show = (x) => JSON.stringify(x);
const ledger = () =>
	existsSync(`${DATA}/ledger`) ? readdirSync(`${DATA}/ledger`).flatMap((f) => readFileSync(`${DATA}/ledger/${f}`, "utf8").split("\n")).filter(Boolean).map((l) => JSON.parse(l)) : [];
const setConfig = (c) => writeFileSync(CONFIG, show(c));

/** One pi in `role` at `${T}/project`: the gate on `calls`; each dialog answered by the next of `answers`. */
function pi(calls, answers, { hasUI = true, role = "assistant" } = {}) {
	const script = `import { writeSync } from "node:fs";
const gate = (await import(${show(`${REPO}/extensions/permission-gate.ts`)})).default;
let onCall;
gate({ on: (event, fn) => { if (event === "tool_call") onCall = fn; }, exec: async () => ({ code: 1, stdout: "", stderr: "" }) });
const answers = ${show(answers)};
const shown = [];
const ctx = { cwd: ${show(`${T}/project`)}, hasUI: ${hasUI}, ui: { confirm: async (title, detail) => { shown.push({ title, detail }); return answers.shift() === true; } } };
const out = [];
for (const [toolName, input] of ${show(calls)}) out.push((await onCall({ toolName, input }, ctx)) ?? null);
writeSync(1, JSON.stringify({ out, shown }));`;
	const res = spawnSync(process.execPath, ["--experimental-strip-types", "--no-warnings", "--input-type=module"], {
		input: script,
		env: { ...process.env, PI_ATRIUM_ROLE: role },
		encoding: "utf8",
	});
	if (res.status !== 0) throw new Error(res.stderr);
	return JSON.parse(res.stdout.trim().split("\n").at(-1));
}
const write = (path) => ["write", { path, content: "x" }];
const edit = (path) => ["edit", { path, oldText: "a", newText: "b" }];
const asked = (r) => r.shown.map((d) => d.title);

// 1. no list: outside the project asks, as before
setConfig({});
let r = pi([write(`${T}/notes/a.md`)], [false]);
check("no allowWrite: a write outside the project asks", show(asked(r)) === show(["需要確認：寫到目前專案以外的位置"]) && r.out[0]?.block === true, show(r));

// 2. a list: asked once, whole; then no ask in that folder, edit too
setConfig({ allowWrite: [`${T}/notes`] });
r = pi([write(`${T}/notes/a.md`), edit(`${T}/notes/sub/b.md`)], [true]);
check("a new list is asked about once, naming every folder", r.shown.length === 1 && r.shown[0].title.includes("免確認寫入的資料夾") && r.shown[0].detail.includes(`${T}/notes`), show(r.shown));
check("approved: both writes in the folder go through", r.out[0] === null && r.out[1] === null, show(r.out));
r = pi([write(`${T}/notes/c.md`)], []);
check("later sessions: not asked again (the approval is kept in the state folder)", r.shown.length === 0 && r.out[0] === null, show(r));
const passes = ledger().filter((e) => e.type === "gate" && e.by === "allow-write");
check("each pass is in the ledger: auto-allowed, by allow-write, with the folder", passes.length === 3 && passes.every((e) => e.decision === "auto-allowed" && e.rule === "outside-cwd" && e.folder === `${T}/notes`), show(passes));
check("the approval is in the ledger too", ledger().some((e) => e.type === "allow-approval" && e.scope === "allow-write" && e.decision === "approved"));

// 3. what the list does not cover still asks
r = pi([write(`${T}/other/x.md`), write(`${T}/notes/escape/y.md`), write(`${T}/notes-not/z.md`)], [false, false, false]);
check("another folder, a link out of the allowed one, a sibling with the same prefix: each asks", r.shown.length === 3 && r.out.every((o) => o?.block === true), show(r));
r = pi([write(`${T}/notes/.env`)], [false]);
check("a secrets file in an allowed folder: the secrets ask, as always", show(asked(r)) === show(["需要確認：修改機密檔"]) && r.out[0]?.block === true, show(r));
setConfig({ allowWrite: [`${T}/notes`, DATA] });
r = pi([write(`${DATA}/board/shop/x.json`)], [true]);
check("pi-atrium's own data in an allowed folder: blocked outright, no ask", r.shown.length === 0 && r.out[0]?.block === true && r.out[0].reason.includes("看板"), show(r));

// 4. a changed list asks again; refused: the usual ask instead, nothing recorded as approved
r = pi([write(`${T}/notes/d.md`)], [false, false]);
check("a changed list asks again; refused, the write falls back to the outside-cwd ask", show(asked(r)) === show(["免確認寫入的資料夾和上次核准的不同，要允許嗎？", "需要確認：寫到目前專案以外的位置"]) && r.out[0]?.block === true, show(r));
r = pi([write(`${T}/notes/d.md`)], [false], { hasUI: false });
check("no UI and a list not approved: blocked, never passed", r.shown.length === 0 && r.out[0]?.block === true, show(r));

// 5. the worker of a requirement too: the list is not per role
setConfig({ allowWrite: [`${T}/notes`] });
r = pi([write(`${T}/notes/e.md`)], [], { role: "worker" });
check("the approved list (back to the first one) applies in every role, without asking", r.shown.length === 0 && r.out[0] === null, show(r));

// 6. the installer's questions (scripts/allow-write-setup.mjs): what is typed there is approved there
const SETUP = `${REPO}/scripts/allow-write-setup.mjs`;
const setup = (...args) => spawnSync(process.execPath, [SETUP, ...args], { encoding: "utf8", env: { ...process.env, HOME: T } });
let s = setup("check", `${T}/notes`);
check("setup check: a folder from / is fine", s.status === 0 && s.stdout.trim() === `${T}/notes`, show(s));
s = setup("check", "~/later");
check("setup check: ~/ is the home folder; one that does not exist yet is fine, and said", s.status === 0 && s.stdout.startsWith(`${T}/later`) && /還不存在/.test(s.stdout), show(s));
for (const [bad, why] of [["notes", /完整路徑/], ["/", /家目錄/], ["~", /家目錄/], [`${T}/atrium.json`, /是檔案/]]) {
	s = setup("check", bad);
	check(`setup check: ${bad} is refused, with why`, s.status === 1 && why.test(s.stdout), show(s));
}
setConfig({ allowCommands: ["make"] });
check("setup has: no allowWrite yet", setup("has", CONFIG).stdout.trim() === "unset");
s = setup("write", CONFIG, `${DATA}/atrium-state`, `${T}/notes`, "notes", `${T}/notes/`, `${T}/other`);
const written = JSON.parse(readFileSync(CONFIG, "utf8"));
check(
	"setup write: the usable folders, once each, the rest of the file kept",
	s.stdout.trim() === "written 2" && show(written.allowWrite) === show([`${T}/notes`, `${T}/other`]) && show(written.allowCommands) === show(["make"]),
	show({ s, written }),
);
check("setup has: now set", setup("has", CONFIG).stdout.trim() === "set 2");
r = pi([write(`${T}/notes/f.md`), write(`${T}/other/g.md`)], []);
check("installed list: pi does not ask about it, the writes go through", r.shown.length === 0 && r.out.every((x) => x === null), show(r));
setup("write", CONFIG, `${DATA}/atrium-state`);
check("setup write with nothing: an empty list, so the next install does not ask", show(JSON.parse(readFileSync(CONFIG, "utf8")).allowWrite) === "[]" && setup("has", CONFIG).stdout.trim() === "set 0");
writeFileSync(CONFIG, "{ not json");
check("setup with an unreadable file: says so, changes nothing", setup("has", CONFIG).stdout.trim() === "unreadable" && setup("write", CONFIG, `${DATA}/atrium-state`, `${T}/notes`).stdout.trim() === "unreadable" && readFileSync(CONFIG, "utf8") === "{ not json");

console.log(failures ? `\n${failures} failed` : "\nall passed");
process.exit(failures ? 1 : 0);

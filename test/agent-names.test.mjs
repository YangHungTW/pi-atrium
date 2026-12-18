// Agents' display names (herdr-mods/pi-atrium/names.js, shared by the atrium mod and extensions/lib/agent-names.ts):
// "worker - Mina · add-cart", a name given once from the herdr terminal name and kept in a register, never two alike; and the
// permission ask written with it and read back (extensions/lib/permission-ask.ts), old asks too.
import "./no-real-remote.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { agentLabel, agentRole, parseRegister, PERSON_NAMES, register, withTerminal } from "../herdr-mods/pi-atrium/names.js";

const T = join(process.env.PIKIT_TEST_TMP, "agent-names");
mkdirSync(T, { recursive: true });
for (const k of Object.keys(process.env)) if (k.startsWith("PI_ATRIUM_") || k.startsWith("HC_")) delete process.env[k];
Object.assign(process.env, { PI_ATRIUM_DATA: `${T}/data`, PI_ATRIUM_CONFIG: `${T}/atrium.json` });
const { askerLabel, parsePermissionAsk } = await import("../extensions/lib/permission-ask.ts");
const { displayName, setSelfLabel } = await import("../extensions/lib/agent-names.ts");
const { findProblems } = await import("../extensions/lib/watchdog.ts");
const { outboxMessage, queueReport, redeliverToOwners, takeOutbox } = await import("../extensions/lib/outbox.ts");
const { ownerMessage } = await import("../extensions/lib/acceptance.ts");


test("the person names: short, ASCII, all different", () => {
	assert.ok(PERSON_NAMES.length >= 64);
	assert.equal(new Set(PERSON_NAMES).size, PERSON_NAMES.length);
	for (const n of PERSON_NAMES) assert.match(n, /^[A-Z][a-z]{1,4}$/);
});

test("the role and what it works on come from the terminal name", () => {
	assert.deepEqual(agentRole("w-20261216-agent-names"), { role: "worker", id: "20261216-agent-names", what: "agent-names" });
	assert.deepEqual(agentRole("owner-pi-atrium"), { role: "owner", id: "pi-atrium", what: "pi-atrium" });
	assert.equal(agentRole("admin-20261207-disk").role, "admin");
	assert.equal(agentRole("a-20261207-nas").role, "assistant");
	assert.deepEqual(["r-x", "v-x", "dispatcher"].map((b) => agentRole(b).role), ["reviewer", "verifier", "dispatcher"]);
	for (const b of ["zsh", "w-", "owner", "", undefined]) assert.equal(agentRole(b), null);
	assert.equal(agentLabel("w-20261216-space-on-demand", "Mina"), "worker - Mina · space-on-demand");
	assert.equal(agentLabel("dispatcher", "Kai"), "dispatcher - Kai");
	assert.equal(withTerminal("owner - Ada · pi-atrium", "t3p"), "owner - Ada · pi-atrium (t3p)");
	assert.equal(withTerminal("owner - Ada · pi-atrium", undefined), "owner - Ada · pi-atrium");
});

test("register: a name given once, from the agent's own terminal name; never two alike", () => {
	let reg = {};
	for (const b of ["dispatcher", "owner-shop", "w-20261201-cart", "a-20261211-nas"]) reg = register(reg, b);
	assert.equal(register(reg, "owner-shop"), reg);
	assert.equal(register(reg, "zsh"), reg);
	assert.match(agentLabel("w-20261201-cart", reg["w-20261201-cart"]), /^worker - [A-Z][a-z]+ · cart$/);
	assert.match(agentLabel("dispatcher", reg.dispatcher), /^dispatcher - [A-Z][a-z]+$/);
	assert.equal(agentLabel("w-20261201-cart"), "worker · cart");
	// the first name each picks depends on nothing else: the same in any register that does not have it yet
	assert.equal(register({}, "w-20261201-cart")["w-20261201-cart"], register({ "owner-x": "Zed" }, "w-20261201-cart")["w-20261201-cart"]);
	// past the list of names: a letter, then a number, still all different
	for (let i = 0; i < 3000; i++) reg = register(reg, `w-20261216-r${i}`);
	assert.equal(new Set(Object.values(reg)).size, Object.keys(reg).length);
	assert.ok(Object.values(reg).some((n) => / [A-Z]$/.test(n)) && Object.values(reg).some((n) => / \d+$/.test(n)));
	assert.ok(Object.values(reg).every((n) => /^[A-Z][a-z]+(?: [A-Z]| \d+)?$/.test(n)));
	assert.deepEqual(parseRegister('{"w-a":"Ada","zsh":"Bo","w-b":3}'), { "w-a": "Ada" });
	assert.deepEqual([parseRegister("nope"), parseRegister("[1]"), parseRegister(null)], [{}, {}, {}]);
});

test("adding or removing any agent, on the board or not, renames no one (the verifier's cases too)", () => {
	const projects = ["api", "blog", "cms", "docs", "infra", "ml", "shop", "web", "zeta", "ops", "data", "x1", "x2", "x3"];
	const first = (b) => register({}, b)[b];
	// the verifier's case: two owners with the same first name; closing the first owner's oldest requirement
	const [p, q] = projects.flatMap((a) => projects.map((b) => [a, b])).find(([a, b]) => a < b && first(`owner-${a}`) === first(`owner-${b}`));
	let reg = {};
	for (const b of [`owner-${p}`, `w-20261201-old`, `owner-${q}`, `w-20261205-mid`, `w-20261210-new`]) reg = register(reg, b);
	const before = { ...reg };
	assert.equal(reg[`owner-${p}`], first(`owner-${p}`));
	assert.match(reg[`owner-${q}`], new RegExp(`^${first(`owner-${q}`)} [A-Z]$`));
	// nothing is taken out when a requirement closes or a terminal ends; restarted, each looks itself up again
	for (const b of Object.keys(before)) assert.equal(register(reg, b)[b], before[b]);
	// any agents after: board agents, an admin, a finished requirement's agent, in any order
	for (let i = 0; i < 500; i++) reg = register(reg, [`admin-20261216-a${i}`, `w-20261101-done${i}`, `owner-${projects[i % 14]}${i}`, `v-20261220-n${i}`][i % 4]);
	for (const [b, n] of Object.entries(before)) assert.equal(reg[b], n);
	assert.equal(new Set(Object.values(reg)).size, Object.keys(reg).length);
});

test("the register file: written under a lock, read back, kept across processes; a stale lock is taken over", () => {
	const file = `${T}/state/agent-names.json`;
	const a = displayName("w-20261216-cart", file);
	assert.match(a, /^worker - [A-Z][a-z]+(?: [A-Z])? · cart$/);
	assert.equal(displayName("w-20261216-cart", file), a);
	assert.equal(parseRegister(readFileSync(file, "utf8"))["w-20261216-cart"], a.split(" - ")[1].split(" · ")[0]);
	writeFileSync(`${file}.lock`, "");
	utimesSync(`${file}.lock`, new Date(Date.now() - 60_000), new Date(Date.now() - 60_000));
	assert.match(displayName("owner-shop", file), /^owner - [A-Z][a-z]+(?: [A-Z])? · shop$/);
	assert.ok(!existsSync(`${file}.lock`));
	// another process (another agent) gets the same names from the file
	const other = spawnSync(process.execPath, ["--experimental-strip-types", "--no-warnings", "--input-type=module", "-e", `import { displayName } from ${JSON.stringify(new URL("../extensions/lib/agent-names.ts", import.meta.url).pathname)}; process.stdout.write(displayName("w-20261216-cart", ${JSON.stringify(file)}))`], { encoding: "utf8", env: process.env });
	assert.equal(other.stdout, a, other.stderr);
	// a lock held by a live writer: not written, the role and what it works on only
	writeFileSync(`${file}.lock`, "");
	assert.equal(displayName("w-20261216-new", file), "worker · new");
	unlinkSync(`${file}.lock`);
	assert.equal(displayName("zsh", file), "zsh");
	// a register that cannot be read, or is not one, is never written over: role only this time, the file as it was
	const keep = (text, mode = 0o600) => {
		writeFileSync(file, text);
		chmodSync(file, mode);
		assert.equal(displayName("w-20261216-other", file), "worker · other", text);
		chmodSync(file, 0o600);
		assert.equal(readFileSync(file, "utf8"), text);
	};
	keep('{"w-20261216-cart": "Ada",');
	keep("");
	keep("[]");
	keep('{"w-20261216-cart": "Ada"}', 0o000);
	// a register with an entry the mod skips keeps it when another is added
	writeFileSync(file, '{"w-20261216-cart": "Ada", "note": 1}');
	assert.match(displayName("w-20261216-other", file), /^worker - [A-Z][a-z]+(?: [A-Z])? · other$/);
	assert.deepEqual(Object.keys(JSON.parse(readFileSync(file, "utf8"))), ["w-20261216-cart", "note", "w-20261216-other"]);
});

test("a permission ask: who, role and terminal read back from the display name", () => {
	const detail = "worker - Mina · add-cart (t3p)　規則 rm-rf　位置 /wt/add-cart\nrm -rf build";
	const p = parsePermissionAsk({ title: "刪除與覆寫（worker - Mina · add-cart (t3p)）", detail });
	assert.deepEqual(p, { who: "worker - Mina · add-cart", role: "worker", terminal: "t3p", rule: "rm-rf", cwd: "/wt/add-cart", title: "刪除與覆寫", detail: "rm -rf build" });
	const away = parsePermissionAsk({ title: "sudo（admin）", detail: "admin　規則 sudo　位置 /x\nsudo ls" });
	assert.deepEqual([away.role, away.terminal, away.who], ["admin", undefined, "admin"]);
	assert.equal(parsePermissionAsk({ title: "sudo（worker (w1:p7)）", detail: "worker (w1:p7)　規則 sudo　位置 /x\nsudo ls" })?.terminal, "w1:p7");
	// written before display names: still read
	const old = parsePermissionAsk({ title: "sudo（w-add-cart t1n）", detail: "w-add-cart（worker，終端 t1n）　規則 sudo　位置 /w\nsudo ls" });
	assert.deepEqual([old.who, old.role, old.terminal, old.title], ["w-add-cart", "worker", "t1n", "sudo"]);
	// the title must end with the same label
	assert.equal(parsePermissionAsk({ title: "sudo（worker - Ada · x (t3p)）", detail }), undefined);
	assert.equal(parsePermissionAsk({ title: "x", detail: "no format\ny" }), undefined);
	// who the ask says: always starting with the asker's own role
	const label = askerLabel({ base: "w-20261216-cart" }, "worker", "t3p");
	assert.match(label, /^worker - [A-Z][a-z]+ · cart \(t3p\)$/);
	assert.equal(parsePermissionAsk({ title: `x（${label}）`, detail: `${label}　規則 r　位置 /w\nc` }).terminal, "t3p");
	assert.equal(askerLabel({ base: "w-20261216-cart" }, "admin", undefined), "admin");
	assert.equal(askerLabel({}, "owner", "t1"), "owner (t1)");
});

test("messages: the watchdog, kept reports and acceptance name agents by display name, the herdr name or terminal kept", async () => {
	const at = "2026-12-16T00:00:00.000Z";
	const r = { project: "shop", id: "20261216-cart", title: "Cart", status: "implementing", worktree: "/wt", updated: at, history: [] };
	const now = new Date(Date.parse(at) + 60 * 60_000);
	const [gone] = findProblems([r], [], now, { stallMinutes: null, goneMinutes: 10 });
	assert.ok(gone.text.includes(`負責人 ${displayName("owner-shop")}（owner-shop）的終端`), gone.text);
	const [worker] = findProblems([r], [{ name: "owner-shop", address: "t1" }], now, { stallMinutes: null, goneMinutes: 10 }, () => false);
	assert.match(worker.text, /但 worker worker - [A-Z][a-z]+ · cart（w-20261216-cart）的終端/);
	// a kept report says who sent it, when its session set its label; the address stays in `from`
	const file = `${T}/outbox.jsonl`;
	process.env.HC_TERMINAL_ID = "t3p";
	setSelfLabel("worker - Mina · cart (t3p)");
	queueReport({ text: "done", why: "send-failed", project: "shop", req: "20261216-cart" }, file);
	delete process.env.HC_TERMINAL_ID;
	const kept = takeOutbox(file);
	assert.deepEqual([kept[0].from, kept[0].name], ["t3p", "worker - Mina · cart (t3p)"]);
	const sent = [];
	const left = await redeliverToOwners(kept, async (_c, args) => (sent.push(args), { code: 1 }), file);
	assert.equal(sent[0][2], "（這則是 worker - Mina · cart (t3p) 的回報，稍早沒送到，現在補上）done");
	assert.ok(outboxMessage(left).includes("：來自 worker - Mina · cart (t3p)：done"), outboxMessage(left));
	assert.ok(outboxMessage([{ ts: at, text: "x", why: "no-dispatcher" }]).endsWith(`- ${at}　x\n</atrium-outbox>`));
	// verify_report's message to the owner
	const a = { verdict: "pass", round: 1, commit: "a".repeat(40), items: [{ done: 1, pass: true, how: "x" }] };
	assert.ok(ownerMessage(r, a, "/V.md", "verifier - Bo · cart (t9)").startsWith("[驗收 · verifier - Bo · cart (t9)] shop/20261216-cart：通過"));
	assert.ok(ownerMessage(r, a, "/V.md").startsWith("[驗收] shop/"));
});

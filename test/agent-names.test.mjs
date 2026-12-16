// Agents' display names (herdr-mods/atrium/names.js, shared by the atrium mod and extensions/lib/agent-names.ts):
// "worker - Mina · add-cart", from the herdr terminal name, the same on every run, never two alike at once; and the
// permission ask written with it and read back (extensions/lib/permission-ask.ts), old asks too.
import "./no-real-remote.mjs";
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { agentLabel, agentRole, displayNames, nameBases, PERSON_NAMES, personNames, withTerminal } from "../herdr-mods/atrium/names.js";

const T = join(process.env.PIKIT_TEST_TMP, "agent-names");
mkdirSync(T, { recursive: true });
for (const k of Object.keys(process.env)) if (k.startsWith("PI_ATRIUM_") || k.startsWith("HC_")) delete process.env[k];
Object.assign(process.env, { PI_ATRIUM_DATA: `${T}/data`, PI_ATRIUM_CONFIG: `${T}/atrium.json` });
const { askerLabel, parsePermissionAsk } = await import("../extensions/lib/permission-ask.ts");
const { displayName, setSelfLabel } = await import("../extensions/lib/agent-names.ts");
const { findProblems } = await import("../extensions/lib/watchdog.ts");
const { outboxMessage, queueReport, redeliverToOwners, takeOutbox } = await import("../extensions/lib/outbox.ts");
const { ownerMessage } = await import("../extensions/lib/acceptance.ts");

const req = (project, id, over = {}) => ({ project, id, open: true, worktree: `/wt/${id}`, ...over });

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

test("the same agents get the same names on every run, in any order", () => {
	const reqs = [req("shop", "20261201-cart"), req("blog", "20261210-rss"), req("_tasks", "20261211-nas", { worktree: null })];
	const a = displayNames(reqs);
	const b = displayNames([...reqs].reverse());
	assert.deepEqual([...a].sort(), [...b].sort());
	assert.match(a.get("w-20261201-cart"), /^worker - [A-Z][a-z]+ · cart$/);
	assert.match(a.get("owner-blog"), /^owner - [A-Z][a-z]+ · blog$/);
	assert.match(a.get("a-20261211-nas"), /^assistant - [A-Z][a-z]+ · nas$/);
	assert.match(a.get("dispatcher"), /^dispatcher - [A-Z][a-z]+$/);
	assert.ok(!a.has("w-20261211-nas") && !displayNames([req("shop", "x", { open: false })]).has("w-x"));
});

test("never two alike at once, even past the list of names", () => {
	const many = Array.from({ length: 150 }, (_, i) => req("p", `20261216-r${i}`));
	const names = [...displayNames(many).values()];
	assert.equal(names.length, 1 + 1 + 150 * 3); // the dispatcher, one owner, three a requirement
	const persons = names.map((n) => n.split(" - ")[1].split(" · ")[0]);
	assert.equal(new Set(persons).size, persons.length);
});

test("agents that come later, in any project, or go, never rename the ones already there", () => {
	const kept = (before, after) => [...before].every(([b, n]) => after.get(b) === n);
	const projects = ["api", "blog", "cms", "docs", "infra", "ml", "pi-atrium", "shop", "web", "zeta"];
	for (const p of projects) {
		for (let i = 0; i < 20; i++) {
			const old = [req("shop", `20261206-x${i}`), req("_tasks", `20261207-t${i}`)];
			const before = displayNames(old);
			// another project opens its first requirement (its owner comes too), plus agents the board does not list
			const after = displayNames([...old, req(p === "shop" ? "shop2" : p, `20261216-y${i}`)], ["admin-20261216-x", "w-20261101-done"]);
			assert.ok(kept(before, after), `${p} ${i}`);
			assert.equal(new Set(after.values()).size, after.size);
			// a newer one goes: the older ones keep theirs
			assert.ok(kept(displayNames([old[0]]), displayNames(old)) && kept(displayNames([old[0]]), after));
		}
	}
	assert.deepEqual(nameBases([req("shop", "c", { worktree: null })]), ["dispatcher", "owner-shop"]);
	assert.equal(personNames(["x", "w-a"]).size, 1);
});

test("same first name: the newer one gets a letter, then a number; the older one keeps its name", () => {
	const first = (b) => personNames([b]).get(b);
	const all = Array.from({ length: 4000 }, (_, i) => `w-20261216-c${String(i).padStart(4, "0")}`);
	const same = all.filter((b) => first(b) === first(all[0])).slice(0, 30);
	assert.equal(same.length, 30);
	const got = personNames(same);
	assert.equal(got.get(same[0]), first(all[0]));
	assert.match(got.get(same[1]), new RegExp(`^${first(all[0])} [A-Z]$`));
	assert.deepEqual([...got.values()].slice(27), [1, 2, 3].map((n) => `${first(all[0])} ${n}`));
	assert.equal(new Set(got.values()).size, 30);
	// the older one goes: the next gets the plain name back; the rest of the letters stay theirs
	const less = personNames(same.slice(1));
	assert.equal(less.get(same[1]), first(all[0]));
	assert.equal(personNames(same.slice(0, 2)).get(same[1]), got.get(same[1]));
	// each its own choices: the same base after other names gets the same letter
	assert.equal(personNames([same[0], "w-other", same[1]]).get(same[1]), got.get(same[1]));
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
	assert.ok(gone.text.includes(`負責人 ${displayName("owner-shop", [r])}（owner-shop）的終端`), gone.text);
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

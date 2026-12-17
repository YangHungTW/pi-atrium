// The owner's context kept small (extensions/owner-context.ts): an owner whose run settled idle with more context
// than owner.compactAtTokens compacts, with instructions that leave out what the board and REQ.md hold; not
// another role, not an aborted run, not while busy or with messages queued, not when off (null), one at a time;
// each in the ledger. owner.compactAtTokens from atrium.json and PI_ATRIUM_OWNER_COMPACT_TOKENS (lib/config.ts).
// Runs alone (node --test test/owner-context.test.mjs): its own HOME and data, no inherited PI_ATRIUM_*.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, beforeEach, test } from "node:test";
import "./no-real-remote.mjs";

const T = realpathSync(mkdtempSync(join(tmpdir(), "owner-context-")));
const DATA = `${T}/data`;
const CONFIG = `${T}/atrium.json`;
for (const k of Object.keys(process.env)) if (k.startsWith("PI_ATRIUM_")) delete process.env[k];
Object.assign(process.env, { HOME: `${T}/home`, PI_ATRIUM_DATA: DATA, PI_ATRIUM_CONFIG: CONFIG, PI_ATRIUM_ROLE: "owner" });

const { default: ownerContext, DISPATCHER_COMPACT_INSTRUCTIONS, OWNER_COMPACT_INSTRUCTIONS, shouldCompact } = await import("../extensions/owner-context.ts");
const { loadConfig } = await import("../extensions/lib/config.ts");

const on = {};
ownerContext({ on: (e, fn) => (on[e] = fn) });
const ledger = () =>
	existsSync(`${DATA}/ledger`) ? readdirSync(`${DATA}/ledger`).flatMap((f) => readFileSync(`${DATA}/ledger/${f}`, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l))) : [];

/** A ctx as pi gives agent_settled handlers; compact() records its options, finishing them is up to the test. */
function ctx({ tokens = 100_000, idle = true, pending = false } = {}) {
	const compacts = [];
	return {
		compacts,
		isIdle: () => idle,
		hasPendingMessages: () => pending,
		getContextUsage: () => ({ tokens, contextWindow: 200_000, percent: tokens === null ? null : tokens / 2000 }),
		compact: (o) => compacts.push(o),
	};
}
const settle = (c, aborted = false) => on.agent_settled({ type: "agent_settled", aborted }, c);

beforeEach(() => {
	rmSync(DATA, { recursive: true, force: true });
	rmSync(CONFIG, { force: true });
	delete process.env.PI_ATRIUM_OWNER_COMPACT_TOKENS;
	process.env.PI_ATRIUM_ROLE = "owner";
});
after(() => rmSync(T, { recursive: true, force: true }));

test("shouldCompact: the owner and the dispatcher only, not aborted, over the limit, the limit on, the tokens known", () => {
	const u = (tokens) => ({ tokens, contextWindow: 200_000, percent: null });
	assert.equal(shouldCompact("owner", false, u(90_000), 80_000), true);
	assert.equal(shouldCompact("owner", false, u(80_000), 80_000), false);
	assert.equal(shouldCompact("worker", false, u(190_000), 80_000), false);
	assert.equal(shouldCompact("dispatcher", false, u(190_000), 80_000), true, "the dispatcher too");
	assert.equal(shouldCompact("reviewer", false, u(190_000), 80_000), false);
	assert.equal(shouldCompact("owner", true, u(190_000), 80_000), false);
	assert.equal(shouldCompact("owner", false, u(190_000), null), false);
	assert.equal(shouldCompact("owner", false, u(null), 80_000), false);
	assert.equal(shouldCompact("owner", false, undefined, 80_000), false);
});

test("an idle owner over the default 80000: compacts with the owner's instructions, once until it finishes; the ledger has it", async () => {
	const c = ctx({ tokens: 100_000 });
	await settle(c);
	assert.equal(c.compacts.length, 1);
	assert.equal(c.compacts[0].customInstructions, OWNER_COMPACT_INSTRUCTIONS);
	assert.match(OWNER_COMPACT_INSTRUCTIONS, /看板/);
	await settle(c); // still compacting: not again
	assert.equal(c.compacts.length, 1);
	c.compacts[0].onComplete({});
	assert.deepEqual(
		ledger().filter((e) => e.type === "owner-compact").map((e) => [e.ok, e.tokens, e.limit]),
		[[true, 100_000, 80_000]],
	);
	await settle(c); // finished: the next settle may compact again
	assert.equal(c.compacts.length, 2);
	c.compacts[1].onError(new Error("model down"));
	assert.equal(ledger().filter((e) => e.type === "owner-compact").at(-1).error, "model down");
});

test("an idle dispatcher over its own default 60000: compacts with the dispatcher's instructions; dispatcher.compactAtTokens and its variable", async () => {
	process.env.PI_ATRIUM_ROLE = "dispatcher";
	const under = ctx({ tokens: 55_000 });
	await settle(under);
	assert.equal(under.compacts.length, 0);
	const c = ctx({ tokens: 70_000 });
	await settle(c);
	assert.equal(c.compacts.length, 1);
	assert.equal(c.compacts[0].customInstructions, DISPATCHER_COMPACT_INSTRUCTIONS);
	assert.match(DISPATCHER_COMPACT_INSTRUCTIONS, /使用者交代過/);
	c.compacts[0].onComplete({});
	assert.deepEqual(ledger().filter((e) => e.type === "dispatcher-compact").map((e) => [e.ok, e.tokens, e.limit]), [[true, 70_000, 60_000]]);
	assert.equal(ledger().filter((e) => e.type === "owner-compact").length, 0);
	writeFileSync(CONFIG, JSON.stringify({ dispatcher: { compactAtTokens: null } }));
	assert.equal(loadConfig().config.dispatcher.compactAtTokens, null);
	process.env.PI_ATRIUM_DISPATCHER_COMPACT_TOKENS = "200000";
	assert.equal(loadConfig().config.dispatcher.compactAtTokens, 200_000);
	process.env.PI_ATRIUM_DISPATCHER_COMPACT_TOKENS = "many";
	assert.match(loadConfig().error ?? "", /PI_ATRIUM_DISPATCHER_COMPACT_TOKENS/);
	delete process.env.PI_ATRIUM_DISPATCHER_COMPACT_TOKENS;
	writeFileSync(CONFIG, JSON.stringify({ dispatcher: { compactAt: 1 } }));
	assert.ok(loadConfig().error);
});

test("not compacted: under the limit, aborted, busy, messages queued, another role", async () => {
	for (const [c, aborted] of [
		[ctx({ tokens: 50_000 }), false],
		[ctx(), true],
		[ctx({ idle: false }), false],
		[ctx({ pending: true }), false],
	]) {
		await settle(c, aborted);
		assert.equal(c.compacts.length, 0);
	}
	process.env.PI_ATRIUM_ROLE = "worker";
	const w = ctx({ tokens: 190_000 });
	await settle(w);
	assert.equal(w.compacts.length, 0);
	assert.equal(ledger().length, 0);
});

test("owner.compactAtTokens: atrium.json and the environment variable (none: off); a wrong value is an error", async () => {
	writeFileSync(CONFIG, JSON.stringify({ owner: { compactAtTokens: 150_000 } }));
	assert.equal(loadConfig().config.owner.compactAtTokens, 150_000);
	const c = ctx({ tokens: 100_000 });
	await settle(c);
	assert.equal(c.compacts.length, 0);

	writeFileSync(CONFIG, JSON.stringify({ owner: { compactAtTokens: null } }));
	assert.equal(loadConfig().config.owner.compactAtTokens, null);
	const off = ctx({ tokens: 190_000 });
	await settle(off);
	assert.equal(off.compacts.length, 0);

	rmSync(CONFIG);
	process.env.PI_ATRIUM_OWNER_COMPACT_TOKENS = "none";
	assert.equal(loadConfig().config.owner.compactAtTokens, null);
	process.env.PI_ATRIUM_OWNER_COMPACT_TOKENS = "30000";
	assert.equal(loadConfig().config.owner.compactAtTokens, 30_000);
	const low = ctx({ tokens: 40_000 });
	await settle(low);
	assert.equal(low.compacts.length, 1);

	process.env.PI_ATRIUM_OWNER_COMPACT_TOKENS = "lots";
	const bad = loadConfig();
	assert.equal(bad.config.owner.compactAtTokens, 80_000);
	assert.match(bad.error, /PI_ATRIUM_OWNER_COMPACT_TOKENS=lots/);
	delete process.env.PI_ATRIUM_OWNER_COMPACT_TOKENS;

	for (const wrong of [{ owner: { compactAtTokens: 0 } }, { owner: { compactAtTokens: "x" } }, { owner: { other: 1 } }, { owner: 5 }]) {
		writeFileSync(CONFIG, JSON.stringify(wrong));
		const l = loadConfig();
		assert.ok(l.error, JSON.stringify(wrong));
		assert.equal(l.config.owner.compactAtTokens, 80_000);
	}
});

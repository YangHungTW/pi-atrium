// The rules of step() one by one; the golden scenarios cover the same ground as whole sequences.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { CONFIRM_KINDS, type Command, type FlowState, initialState, PLAN_STATUSES, RESULTS_LIMIT, SEEN_LIMIT, type StepEnv, step } from "../src/index.ts";

const AT = "2026-12-08T09:00:00.000Z";
function env(): StepEnv {
	const n = new Map<string, number>();
	return {
		now: AT,
		newId: (p) => {
			n.set(p, (n.get(p) ?? 0) + 1);
			return `${p}-${n.get(p)}`;
		},
	};
}
const host = { kind: "host", name: "test" } as const;
const person = { kind: "person" } as const;
const agent = { kind: "agent", role: "owner", name: "owner-shop" } as const;
let next = 0;
const cmd = (type: string, by: Command["by"], payload: unknown, cmdId = `c${++next}`): Command => ({ type, at: AT, by, cmdId, payload });
const open = (extra: Record<string, unknown> = {}) =>
	cmd("ask.open", host, { kind: "kill", title: "殺掉 shop/add-cart？", detail: "", choices: [{ id: "kill", label: "殺掉" }, { id: "keep", label: "留著" }], ...extra });

/** Freeze all of it: step must build new objects, never change the ones it was given. */
function deepFreeze<T>(v: T): T {
	if (typeof v === "object" && v !== null) {
		for (const x of Object.values(v)) deepFreeze(x);
		Object.freeze(v);
	}
	return v;
}
function withAsk(): { state: FlowState; e: StepEnv } {
	const e = env();
	return { state: step(initialState(), open(), e).state, e };
}

test("an unknown command is refused with ok:false, no events, no effects, state unchanged", () => {
	const state = deepFreeze(initialState());
	for (const type of ["ask.approve", "toString", "constructor", "__proto__", "hasOwnProperty"]) {
		const r = step(state, cmd(type, person, {}), env());
		assert.deepEqual(r.reply, { ok: false, code: "unknown_command", detail: { type } });
		assert.deepEqual([r.events, r.effects], [[], []]);
		assert.equal(r.state, state);
	}
});

test("a malformed command is refused before anything else", () => {
	const state = initialState();
	const good = open();
	for (const [bad, problem] of [
		[{ ...good, cmdId: "" }, "cmdId"],
		[{ ...good, at: "yesterday" }, "at"],
		[{ ...good, at: "2026-13-45T00:00:00Z" }, "at"],
		[{ ...good, by: { kind: "robot" } }, "by.kind"],
		[{ ...good, by: { kind: "host" } }, "by.name"],
		[{ ...good, by: { kind: "agent", name: "x" } }, "by.role / by.name"],
		[{ ...good, by: { kind: "agent", role: "worker", name: "Mika", office: 3 } }, "by.office"],
	] as const) {
		const r = step(state, bad as unknown as Command, env());
		assert.deepEqual(r.reply, { ok: false, code: "bad_command", detail: { problem } });
		assert.deepEqual(r.events, []);
	}
	const r = step(state, { ...good, payload: null }, env());
	assert.equal(r.reply.ok, false);
	assert.deepEqual(r.events, []);
});

test("the input state is never changed (deep-frozen input still works)", () => {
	const { state, e } = withAsk();
	deepFreeze(state);
	const before = JSON.stringify(state);
	step(state, cmd("ask.answer", person, { id: "ask-1", choice: "kill" }), e);
	step(state, cmd("ask.withdraw", host, { id: "ask-1", reason: "cancelled" }), e);
	step(state, open(), e);
	assert.equal(JSON.stringify(state), before);
});

test("the same cmdId again is a noop: no events, no effects, state as it was", () => {
	const e = env();
	const c = open();
	const first = step(initialState(), c, e);
	assert.equal(first.events.length, 3);
	const again = step(first.state, c, e);
	assert.deepEqual(again.reply, { ok: true, noop: true });
	assert.deepEqual([again.events, again.effects], [[], []]);
	assert.equal(again.state, first.state);
	// even when the payload differs: the key, not the content, decides
	assert.deepEqual(step(first.state, { ...c, payload: {} }, e).reply, { ok: true, noop: true });
});

test("a refused command does not use up its cmdId", () => {
	const { state, e } = withAsk();
	const c = cmd("ask.answer", person, { id: "ask-1", choice: "nope" });
	assert.equal(step(state, c, e).reply.ok, false);
	const fixed = step(state, { ...c, payload: { id: "ask-1", choice: "kill" } }, e);
	assert.equal(fixed.reply.ok, true);
	assert.equal(fixed.events[0]!.type, "confirm.answered");
});

test(`the state remembers the last ${SEEN_LIMIT} cmdIds`, () => {
	let state = initialState();
	const e = env();
	for (let i = 0; i < SEEN_LIMIT + 5; i++) state = step(state, cmd("ask.open", host, { kind: "free_text", title: "t", detail: "", choices: [] }, `k${i}`), e).state;
	assert.equal(state.seen.length, SEEN_LIMIT);
	assert.equal(state.seen[0], "k5");
});

test("only the person answers an ask: agents and the host are refused", () => {
	const { state, e } = withAsk();
	for (const by of [agent, host, { kind: "agent", role: "dispatcher", name: "dispatcher" }] as const) {
		const r = step(state, cmd("ask.answer", by, { id: "ask-1", choice: "kill" }), e);
		assert.deepEqual(r.reply, { ok: false, code: "not_allowed", detail: { by: by.kind, allowed: ["person"] } });
		assert.deepEqual(r.events, []);
		assert.ok(r.state.asks["ask-1"]);
	}
	const ok = step(state, cmd("ask.answer", { kind: "person", name: "yang" }, { id: "ask-1", choice: "kill" }), e);
	assert.deepEqual(ok.events[0], { type: "confirm.answered", id: "ask-1", choice: "kill", by: { kind: "person", name: "yang" } });
});

test("an agent may say which office it works in; the host which part of it acts", () => {
	const { state, e } = withAsk();
	const r = step(state, cmd("ask.answer", { kind: "agent", role: "checker", name: "Jun", office: "main" }, { id: "ask-1", choice: "kill" }), e);
	assert.deepEqual(r.reply, { ok: false, code: "not_allowed", detail: { by: "agent", allowed: ["person"] } });
	for (const name of ["hub", "hub:verify", "hub:gate", "hub:pr", "hub:restore", "hub:auto-approve", "routine"]) {
		assert.equal(step(initialState(), cmd("ask.open", { kind: "host", name }, { kind: "free_text", title: "t", detail: "", choices: [] }), env()).reply.ok, true, name);
	}
});

test("ask.autoAnswer: the host answers under a policy the ask declared, in its own name", () => {
	const e = env();
	const auto = { kind: "host", name: "hub:auto-approve" } as const;
	const opened = step(initialState(), open({ autoPolicies: ["single-project-with-gate"] }), e);
	assert.deepEqual(opened.state.asks["ask-1"]!.autoPolicies, ["single-project-with-gate"]);
	assert.deepEqual((opened.events[0] as { autoPolicies?: string[] }).autoPolicies, ["single-project-with-gate"]);
	const state = deepFreeze(opened.state);
	const r = step(state, cmd("ask.autoAnswer", auto, { id: "ask-1", choice: "kill", policy: "single-project-with-gate" }), e);
	assert.deepEqual(r.reply, { ok: true, data: { id: "ask-1", choice: "kill", policy: "single-project-with-gate" } });
	assert.deepEqual(r.events[0], { type: "confirm.answered", id: "ask-1", choice: "kill", by: auto, policy: "single-project-with-gate" });
	assert.deepEqual(r.events.map((x) => x.type), ["confirm.answered", "awaiting.changed", "attention"]);
	assert.deepEqual([r.state.asks, r.state.pending, r.effects], [{}, {}, []]);
});

test("ask.autoAnswer is refused, with no events: undeclared policy, no policies, not the host, bad choice", () => {
	const e = env();
	const auto = { kind: "host", name: "hub:auto-approve" } as const;
	const withPolicy = deepFreeze(step(initialState(), open({ autoPolicies: ["single-project-with-gate"] }), e).state);
	const without = deepFreeze(step(initialState(), open(), env()).state);
	const policy = "single-project-with-gate";
	for (const [state, by, payload, code] of [
		[without, auto, { id: "ask-1", choice: "kill", policy }, "policy_not_allowed"],
		[withPolicy, auto, { id: "ask-1", choice: "kill", policy: "always" }, "policy_not_allowed"],
		[withPolicy, auto, { id: "ask-1", choice: "kill" }, "bad_payload"],
		[withPolicy, auto, { id: "ask-1", choice: "maybe", policy }, "unknown_choice"],
		[withPolicy, auto, { id: "ask-9", choice: "kill", policy }, "unknown_ask"],
		[withPolicy, agent, { id: "ask-1", choice: "kill", policy }, "not_allowed"],
		[withPolicy, { kind: "agent", role: "manager", name: "Nadia", office: "main" }, { id: "ask-1", choice: "kill", policy }, "not_allowed"],
		[withPolicy, person, { id: "ask-1", choice: "kill", policy }, "not_allowed"],
	] as const) {
		const r = step(state, cmd("ask.autoAnswer", by, payload), e);
		assert.equal(r.reply.ok, false);
		assert.equal((r.reply as { code: string }).code, code, JSON.stringify(payload));
		assert.deepEqual([r.events, r.effects], [[], []]);
		assert.equal(r.state, state);
	}
	// ask.answer stays the person's: the host cannot use it, even on an ask with a policy
	assert.deepEqual(step(withPolicy, cmd("ask.answer", auto, { id: "ask-1", choice: "kill" }), e).reply, { ok: false, code: "not_allowed", detail: { by: "host", allowed: ["person"] } });
	assert.equal(step(withPolicy, cmd("ask.answer", person, { id: "ask-1", choice: "kill" }), e).reply.ok, true);
});

test("autoPolicies on ask.open: a list of names, each once, never on a free_text ask", () => {
	for (const bad of ["x", [""], ["a", "a"], [1]]) assert.equal(step(initialState(), open({ autoPolicies: bad }), env()).reply.ok, false, JSON.stringify(bad));
	const ft = step(initialState(), cmd("ask.open", host, { kind: "free_text", title: "t", detail: "", choices: [], autoPolicies: ["p"] }), env());
	assert.equal(ft.reply.ok, false);
	const none = step(initialState(), open({ autoPolicies: [] }), env());
	assert.equal(none.reply.ok, true);
	assert.equal("autoPolicies" in none.state.asks["ask-1"]!, false);
});

test("an open ask waits: it counts in awaiting (with the PRs) until answered or withdrawn, and nothing expires it", () => {
	const e = env();
	let state: FlowState = { ...initialState({ maxAwaiting: 2 }), awaitingPrs: [{ project: "shop", id: "add-cart", env: "staging", url: "u" }], awaitingSent: 1 };
	const r = step(state, open({ deadlineMs: 1000 }), e);
	assert.deepEqual(r.events[1], { type: "awaiting.changed", count: 2, limit: 2 });
	assert.deepEqual(r.effects, [{ effectId: "eff-1", kind: "ask.person", askId: "ask-1", deadlineMs: 1000 }]);
	state = r.state;
	// a day later, other commands go by; the ask is still there
	const later = step(state, { ...open(), at: "2026-12-09T09:00:00.000Z" }, { ...e, now: "2026-12-09T09:00:00.000Z" });
	assert.ok(later.state.asks["ask-1"]);
	assert.deepEqual(later.events.find((x) => x.type === "awaiting.changed"), { type: "awaiting.changed", count: 3, limit: 2 });
});

test("ask.open checks its payload", () => {
	const s = initialState();
	const bad = [
		{ kind: "approve" },
		{ title: " " },
		{ choices: [] },
		{ choices: [{ id: "a", label: "A" }, { id: "a", label: "B" }] },
		{ choices: [{ id: "a", label: "A", default: true }, { id: "b", label: "B", default: true }] },
		{ choices: [{ id: "a" }] },
		{ kind: "free_text" },
		{ deadlineMs: -1 },
		{ allowNote: "yes" },
		{ subject: { project: 1 } },
	];
	for (const extra of bad) {
		const r = step(s, open(extra), env());
		assert.equal(r.reply.ok, false, JSON.stringify(extra));
		assert.deepEqual([r.events, r.effects], [[], []]);
	}
});

test("free_text: answered with a note, never with a choice", () => {
	const e = env();
	const { state } = step(initialState(), cmd("ask.open", host, { kind: "free_text", title: "名稱？", detail: "", choices: [] }), e);
	assert.equal(step(state, cmd("ask.answer", person, { id: "ask-1" }), e).reply.ok, false);
	assert.equal(step(state, cmd("ask.answer", person, { id: "ask-1", choice: "x", note: "y" }), e).reply.ok, false);
	const r = step(state, cmd("ask.answer", person, { id: "ask-1", note: "provenflow" }), e);
	assert.deepEqual(r.events[0], { type: "confirm.answered", id: "ask-1", choice: null, by: person, note: "provenflow" });
});

test("a note only where the ask allows one", () => {
	const { state, e } = withAsk();
	assert.deepEqual(step(state, cmd("ask.answer", person, { id: "ask-1", choice: "kill", note: "n" }), e).reply, { ok: false, code: "note_not_allowed" });
});

test("ask.withdraw: superseded, expired or cancelled, by the host", () => {
	const { state, e } = withAsk();
	for (const reason of ["answered", "rejected", undefined]) {
		assert.equal(step(state, cmd("ask.withdraw", host, { id: "ask-1", reason }), e).reply.ok, false);
	}
	for (const reason of ["superseded", "expired", "cancelled"]) {
		const r = step(state, cmd("ask.withdraw", host, { id: "ask-1", reason }), e);
		assert.deepEqual(r.events[0], { type: "confirm.withdrawn", id: "ask-1", reason });
		assert.deepEqual(r.state.asks, {});
		assert.deepEqual(r.state.pending, {});
	}
});

test("guard_denied becomes attention, with no retry and no other effect", () => {
	const pending: FlowState["pending"] = { "eff-7": { effectId: "eff-7", kind: "pr.open", subject: { project: "shop", req: "add-cart" }, env: "staging", base: "staging", branch: "req/add-cart" } };
	const state = deepFreeze({ ...initialState(), pending });
	const r = step(state, cmd("effect.report", host, { effectId: "eff-7", outcome: "guard_denied", reason: "denied by the permission gate" }), env());
	assert.deepEqual(r.effects, []);
	assert.deepEqual(r.state.pending, {});
	assert.deepEqual(r.events, [
		{
			type: "attention",
			rev: 1,
			items: [{ key: "guard:eff-7", kind: "guard_denied", title: "pr.open", effectId: "eff-7", effect: "pr.open", reason: "denied by the permission gate", since: AT, subject: { project: "shop", req: "add-cart" } }],
		},
	]);
	// it stays until the person clears it; reporting the effect again is refused
	assert.deepEqual(step(r.state, cmd("effect.report", host, { effectId: "eff-7", outcome: "ok" }), env()).reply.ok, false);
	assert.equal(step(r.state, cmd("attention.dismiss", agent, { key: "guard:eff-7" }), env()).reply.ok, false);
	const cleared = step(r.state, cmd("attention.dismiss", person, { key: "guard:eff-7" }), env());
	assert.deepEqual(cleared.events, [{ type: "attention", rev: 2, items: [] }]);
});

test("effect.report: failed is a finding, ok and cancelled just close it; an ask's effect is not reported", () => {
	const pending: FlowState["pending"] = {
		a: { effectId: "a", kind: "proof.run", subject: { project: "shop" }, command: "npm test" },
		b: { effectId: "b", kind: "notify", to: "owner", code: "x" },
		c: { effectId: "c", kind: "git.land", plan: "p" },
	};
	const state = { ...initialState(), pending };
	const failed = step(state, cmd("effect.report", host, { effectId: "a", outcome: "failed", reason: "exit 1" }), env());
	assert.deepEqual(failed.events, [{ type: "finding", severity: "error", what: "effect_failed", effectId: "a", subject: { project: "shop" }, note: "exit 1" }]);
	for (const outcome of ["ok", "cancelled"]) {
		const r = step(state, cmd("effect.report", host, { effectId: "b", outcome }), env());
		assert.deepEqual([r.reply.ok, r.events, Object.keys(r.state.pending)], [true, [], ["a", "c"]]);
	}
	assert.equal(step(state, cmd("effect.report", host, { effectId: "c", outcome: "maybe" }), env()).reply.ok, false);
	assert.equal(step(state, cmd("effect.report", agent, { effectId: "c", outcome: "ok" }), env()).reply.ok, false);
	const asked = withAsk();
	const r = step(asked.state, cmd("effect.report", host, { effectId: "eff-1", outcome: "ok" }), asked.e);
	assert.deepEqual(r.reply, { ok: false, code: "ask_effect", detail: { askId: "ask-1" } });
});

test("landed is not a plan status: a land, refused or gone in, leaves the plan done", () => {
	assert.ok(!(PLAN_STATUSES as readonly string[]).includes("landed"));
	const pending: FlowState["pending"] = { l1: { effectId: "l1", kind: "git.land", plan: "p" }, l2: { effectId: "l2", kind: "git.land", plan: "p" } };
	const state = deepFreeze({ ...initialState(), plans: { p: { id: "p", status: "done" as const } }, pending });
	const data = { result: "refused", files: ["README.md"], checkoutUnchanged: true };
	const refused = step(state, cmd("effect.report", { kind: "host", name: "hub" }, { effectId: "l1", outcome: "failed", data, reason: "land_refused" }), env());
	assert.equal(refused.reply.ok, true);
	const p1 = refused.state.plans.p!;
	assert.equal(p1.status, "done");
	assert.equal(p1.landed, undefined);
	assert.deepEqual(p1.lastLand, { effectId: "l1", kind: "git.land", outcome: "failed", at: AT, by: { kind: "host", name: "hub" }, data, reason: "land_refused", plan: "p" });
	assert.ok(!refused.events.some((e) => e.type === "plan.landed"));
	// the same plan landed later
	const went = step(refused.state, cmd("effect.report", { kind: "host", name: "hub" }, { effectId: "l2", outcome: "ok", data: { commits: { "/r": "abc", bad: 7 } } }), env());
	const p2 = went.state.plans.p!;
	assert.equal(p2.status, "done");
	assert.deepEqual(p2.landed, { at: AT, by: { kind: "host", name: "hub" }, effectId: "l2", commits: { "/r": "abc" } });
	assert.deepEqual(went.events, [{ type: "plan.landed", plan: "p", effectId: "l2" }]);
	// a land of a plan the core does not keep is recorded, and moves no plan
	const stray = step({ ...initialState(), pending: { l3: { effectId: "l3", kind: "git.land", plan: "other" } } }, cmd("effect.report", host, { effectId: "l3", outcome: "ok" }), env());
	assert.deepEqual([stray.state.plans, stray.events, stray.state.results.map((r) => r.effectId)], [{}, [], ["l3"]]);
});

test("effect.report: data is kept in state.results as a copy, bounded; data that is not an object is refused", () => {
	const pending: FlowState["pending"] = { a: { effectId: "a", kind: "proof.run", subject: { project: "shop" }, command: "npm test" } };
	const state = deepFreeze({ ...initialState(), pending });
	for (const data of [[1], "x", 3, null]) {
		const r = step(state, cmd("effect.report", host, { effectId: "a", outcome: "ok", data }), env());
		assert.deepEqual(r.reply, { ok: false, code: "bad_payload", detail: { problem: "data must be an object" } }, JSON.stringify(data));
		assert.equal(r.state, state);
	}
	const data = { exit: 0, out: { lines: ["ok"] } };
	const r = step(state, cmd("effect.report", host, { effectId: "a", outcome: "ok", data }), env());
	assert.deepEqual(r.state.results, [{ effectId: "a", kind: "proof.run", outcome: "ok", at: AT, by: host, data, subject: { project: "shop" } }]);
	data.out.lines.push("changed by the host afterwards");
	assert.deepEqual(r.state.results[0]!.data, { exit: 0, out: { lines: ["ok"] } });
	// without data or reason: neither key
	const bare = step(state, cmd("effect.report", host, { effectId: "a", outcome: "cancelled" }), env());
	assert.deepEqual(Object.keys(bare.state.results[0]!).sort(), ["at", "by", "effectId", "kind", "outcome", "subject"]);
	// only the last RESULTS_LIMIT are kept, oldest first
	let s: FlowState = initialState();
	for (let i = 0; i < RESULTS_LIMIT + 3; i++) {
		s = { ...s, pending: { [`e${i}`]: { effectId: `e${i}`, kind: "notify", to: "owner", code: "x" } } };
		s = step(s, cmd("effect.report", host, { effectId: `e${i}`, outcome: "ok" }), env()).state;
	}
	assert.equal(s.results.length, RESULTS_LIMIT);
	assert.deepEqual([s.results[0]!.effectId, s.results.at(-1)!.effectId], ["e3", `e${RESULTS_LIMIT + 2}`]);
});

test("the confirm kinds pi-atrium needs are accepted by ask.open", () => {
	for (const kind of ["open_pr", "verify_env", "kill", "run_hook", "approve_stage", "approve_flow", "approve_gate_cmds"]) {
		assert.ok((CONFIRM_KINDS as readonly string[]).includes(kind), kind);
		const r = step(initialState(), open({ kind }), env());
		assert.equal(r.reply.ok, true, kind);
		assert.equal(r.state.asks["ask-1"]!.kind, kind);
	}
	assert.deepEqual(step(initialState(), open({ kind: "approve_plugin" }), env()).reply, { ok: false, code: "bad_payload", detail: { problem: "kind" } });
});

test("the README gives every confirm kind its row: what it is for and which confirm uses it", () => {
	const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
	const section = readme.slice(readme.indexOf("## 確認種類"), readme.indexOf("## 需求流程"));
	for (const kind of CONFIRM_KINDS) assert.match(section, new RegExp(`^\\| \`${kind}\` \\| [^|]+ \\| [^|]+ \\| [^|]+ \\|$`, "m"), kind);
});

test("attention is the full list with a rising rev, sent only when it changes", () => {
	const e = env();
	const a = step(initialState(), open(), e);
	const b = step(a.state, open(), e);
	const att = (r: typeof a) => r.events.filter((x) => x.type === "attention");
	assert.deepEqual(att(a).map((x) => x.type === "attention" && [x.rev, x.items.length]), [[1, 1]]);
	assert.deepEqual(att(b).map((x) => x.type === "attention" && [x.rev, x.items.map((i) => i.key)]), [[2, ["confirm:ask-1", "confirm:ask-2"]]]);
	// a command that does not change what waits sends no attention
	const noChange = step(b.state, cmd("effect.report", host, { effectId: "nope", outcome: "ok" }), e);
	assert.deepEqual(noChange.events, []);
});

test("an ask's own confirm item cannot be dismissed: it must be answered", () => {
	const { state, e } = withAsk();
	assert.deepEqual(step(state, cmd("attention.dismiss", person, { key: "confirm:ask-1" }), e).reply, { ok: false, code: "answer_the_ask", detail: { key: "confirm:ask-1" } });
});

test("accept is a confirm kind ask.open takes (atrium: accept the result)", () => {
	assert.ok((CONFIRM_KINDS as readonly string[]).includes("accept"));
	const r = step(initialState(), open({ kind: "accept", choices: [{ id: "accept", label: "accept" }] }), env());
	assert.equal(r.reply.ok, true);
	assert.equal(r.state.asks["ask-1"]!.kind, "accept");
});

test("an ask id is used once in a state: one that is open, answered or withdrawn is refused (id_taken)", () => {
	// a host whose newId gives the same id again (a counter that started over)
	const same: StepEnv = { now: AT, newId: (p) => `${p}-1` };
	const opened = step(initialState(), open(), same);
	assert.equal(opened.reply.ok, true);
	const again = step(opened.state, open(), { now: AT, newId: (p) => (p === "ask" ? "ask-1" : "eff-9") });
	assert.deepEqual([again.reply, again.events, again.effects], [{ ok: false, code: "id_taken", detail: { id: "ask-1", effectId: "eff-9" } }, [], []]);
	const fresh: StepEnv = { now: AT, newId: (p) => `${p}-2` };
	for (const close of [
		cmd("ask.answer", person, { id: "ask-1", choice: "kill" }),
		cmd("ask.withdraw", host, { id: "ask-1", reason: "cancelled" }),
		cmd("ask.autoAnswer", host, { id: "ask-1", choice: "kill", policy: "p" }),
	]) {
		const start = step(initialState(), open({ autoPolicies: ["p"] }), same).state;
		const closed = deepFreeze(step(start, close, env()));
		assert.equal(closed.reply.ok, true, close.type);
		assert.deepEqual([closed.state.asks, closed.state.closedAsks], [{}, ["ask-1"]], close.type);
		const reused = step(closed.state, open(), same);
		assert.deepEqual(reused.reply, { ok: false, code: "id_taken", detail: { id: "ask-1", effectId: "eff-1" } }, close.type);
		assert.equal(reused.state, closed.state, close.type);
		// a new id is taken, and the closed ones stay listed
		const other = step(closed.state, open(), fresh);
		assert.deepEqual([other.reply.ok, other.state.closedAsks], [true, ["ask-1"]], close.type);
	}
	// a state kept before closedAsks existed has none: it is read as empty
	const old = initialState();
	assert.equal("closedAsks" in old, false);
	assert.equal(step(old, open(), env()).reply.ok, true);
});

test("detail is optional on ask.open: absent, the ask and its confirm.asked have none; an empty one is kept as before", () => {
	const { detail: _none, ...payload } = (open().payload as Record<string, unknown>);
	const bare = step(initialState(), cmd("ask.open", host, payload), env());
	assert.equal(bare.reply.ok, true);
	assert.equal("detail" in bare.state.asks["ask-1"]!, false);
	assert.equal("detail" in bare.events[0]!, false);
	const empty = step(initialState(), open(), env());
	assert.equal(empty.state.asks["ask-1"]!.detail, "");
	assert.equal((empty.events[0] as { detail?: string }).detail, "");
	assert.deepEqual(step(initialState(), open({ detail: 7 }), env()).reply, { ok: false, code: "bad_payload", detail: { problem: "detail" } });
});

/**
 * storeConformance(makeStore, name?): the tests every FlowStore must pass (MemoryStore here, a file store
 * in pi-atrium, atrium's sqlite store). Imports node:test and node:assert only, plus types, so a
 * host can copy this file next to its own store and run it.
 *
 * The state is treated as opaque JSON: any store that keeps the core's state keeps this too.
 */
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { FlowStore } from "../src/store.ts";

type Ev = { type: string; n?: number; seq?: number; ts?: string };
type AnyStore = FlowStore<unknown, Ev>;

const T0 = "2026-12-08T09:00:00.000Z";
const T1 = "2026-12-08T09:00:01.000Z";

export function storeConformance(makeStore: () => AnyStore | Promise<AnyStore>, name = "store"): void {
	describe(`storeConformance: ${name}`, () => {
		test("an empty store: rev 0, no state, no events", async () => {
			const s = await makeStore();
			assert.deepEqual(await s.load(), { state: undefined, rev: 0 });
			assert.equal(await s.lastSeq(), 0);
			assert.deepEqual(await s.readEvents(0), []);
		});

		test("seq starts at 1 and rises by one across commits; one commit's events share its ts", async () => {
			const s = await makeStore();
			const a = await s.commit({ state: { v: 1 }, events: [{ type: "x", n: 1 }, { type: "x", n: 2 }], at: T0 });
			const b = await s.commit({ state: { v: 2 }, events: [{ type: "x", n: 3 }], at: T1 });
			assert.ok(a.ok && b.ok);
			assert.deepEqual(a.events.map((e) => [e.seq, e.ts]), [[1, T0], [2, T0]]);
			assert.deepEqual(b.events.map((e) => [e.seq, e.ts]), [[3, T1]]);
			const all = await s.readEvents(0);
			assert.deepEqual(all.map((e) => [e.seq, e.n, e.ts]), [[1, 1, T0], [2, 2, T0], [3, 3, T1]]);
			assert.equal(await s.lastSeq(), 3);
			assert.equal(b.rev, a.rev + 1);
		});

		test("seq and ts are the store's: values the caller put there are replaced", async () => {
			const s = await makeStore();
			const r = await s.commit({ state: {}, events: [{ type: "x", seq: 99, ts: "1999-01-01T00:00:00.000Z" }], at: T0 });
			assert.ok(r.ok);
			assert.deepEqual((await s.readEvents(0)).map((e) => [e.seq, e.ts]), [[1, T0]]);
		});

		test("a commit without events moves the rev, not the seq", async () => {
			const s = await makeStore();
			await s.commit({ state: { v: 1 }, events: [{ type: "x" }], at: T0 });
			const r = await s.commit({ state: { v: 2 }, events: [], at: T1 });
			assert.ok(r.ok);
			assert.deepEqual(r.events, []);
			assert.equal(await s.lastSeq(), 1);
			assert.deepEqual(await s.load(), { state: { v: 2 }, rev: 2 });
		});

		test("two commits in the same millisecond: both kept, distinct seq, a reader resuming by seq misses neither", async () => {
			const s = await makeStore();
			await s.commit({ state: {}, events: [{ type: "x", n: 1 }], at: T0 });
			const cursor = await s.lastSeq();
			await s.commit({ state: {}, events: [{ type: "x", n: 2 }], at: T0 });
			await s.commit({ state: {}, events: [{ type: "x", n: 3 }], at: T0 });
			const after = await s.readEvents(cursor);
			assert.deepEqual(after.map((e) => [e.seq, e.n, e.ts]), [[2, 2, T0], [3, 3, T0]]);
		});

		test("concurrent commits without expectRev: every event kept once, seq 1..N with no gap", async () => {
			const s = await makeStore();
			const N = 25;
			const results = await Promise.all(
				Array.from({ length: N }, (_, i) => s.commit({ state: { i }, events: [{ type: "x", n: i }, { type: "y", n: i }], at: T0 })),
			);
			assert.ok(results.every((r) => r.ok));
			const all = await s.readEvents(0);
			assert.deepEqual(all.map((e) => e.seq), Array.from({ length: 2 * N }, (_, i) => i + 1));
			// the two events of each commit sit next to each other
			for (let i = 0; i < all.length; i += 2) assert.equal(all[i]!.n, all[i + 1]!.n);
			assert.deepEqual([...new Set(all.map((e) => e.n))].sort((a, b) => a! - b!), Array.from({ length: N }, (_, i) => i));
			assert.equal((await s.load()).rev, N);
		});

		test("concurrent commits on the same expectRev: exactly one wins, the others keep nothing", async () => {
			const s = await makeStore();
			await s.commit({ state: { v: 0 }, events: [{ type: "x" }], at: T0 });
			const { rev } = await s.load();
			const results = await Promise.all(
				Array.from({ length: 10 }, (_, i) => s.commit({ state: { v: i + 1 }, events: [{ type: "won", n: i }], at: T1, expectRev: rev })),
			);
			const won = results.filter((r) => r.ok);
			assert.equal(won.length, 1);
			assert.ok(results.filter((r) => !r.ok).every((r) => !r.ok && r.conflict === true && r.rev === rev + 1));
			const all = await s.readEvents(0);
			assert.deepEqual(all.map((e) => [e.seq, e.type]), [[1, "x"], [2, "won"]]);
			const winner = all[1]!.n!;
			assert.deepEqual(await s.load(), { state: { v: winner + 1 }, rev: rev + 1 });
		});

		test("rev conflict: a stale expectRev is refused and changes nothing", async () => {
			const s = await makeStore();
			const a = await s.commit({ state: { v: 1 }, events: [{ type: "x" }], at: T0, expectRev: 0 });
			assert.ok(a.ok);
			const stale = await s.commit({ state: { v: "lost" }, events: [{ type: "lost" }], at: T1, expectRev: 0 });
			assert.deepEqual(stale, { ok: false, conflict: true, rev: a.rev });
			assert.deepEqual(await s.load(), { state: { v: 1 }, rev: a.rev });
			assert.equal(await s.lastSeq(), 1);
			const fresh = await s.commit({ state: { v: 2 }, events: [{ type: "y" }], at: T1, expectRev: a.rev });
			assert.ok(fresh.ok);
			assert.deepEqual(fresh.events.map((e) => e.seq), [2]);
		});

		test("readEvents(afterSeq) is strictly after, in seq order, and honours limit", async () => {
			const s = await makeStore();
			for (let i = 1; i <= 5; i++) await s.commit({ state: {}, events: [{ type: "x", n: i }], at: T0 });
			assert.deepEqual((await s.readEvents(2)).map((e) => e.seq), [3, 4, 5]);
			assert.deepEqual((await s.readEvents(5)).map((e) => e.seq), []);
			assert.deepEqual((await s.readEvents(9)).map((e) => e.seq), []);
			assert.deepEqual((await s.readEvents(1, 2)).map((e) => e.seq), [2, 3]);
			assert.deepEqual((await s.readEvents(0, 0)).map((e) => e.seq), []);
		});

		test("what a caller holds is a copy: changing it does not change the store", async () => {
			const s = await makeStore();
			const state = { list: [1] };
			const ev = { type: "x", n: 1 };
			const r = await s.commit({ state, events: [ev], at: T0 });
			state.list.push(2);
			ev.n = 2;
			if (r.ok) r.events[0]!.n = 3;
			const loaded = await s.load();
			(loaded.state as { list: number[] }).list.push(4);
			const read = await s.readEvents(0);
			read[0]!.n = 5;
			assert.deepEqual(await s.load(), { state: { list: [1] }, rev: 1 });
			assert.deepEqual((await s.readEvents(0)).map((e) => e.n), [1]);
		});
	});
}

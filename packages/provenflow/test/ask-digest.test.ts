// askDigest against the vectors atrium checks too (test/fixtures/ask-digest.json). The vectors were written
// apart from src/digest.ts (Python's json and hashlib); here they are checked again with node:crypto and JSON.parse.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { askCanonical, askDigest, type DigestAsk } from "../src/index.ts";

interface Vector {
	name: string;
	input: DigestAsk;
	canonical: string;
	sha256: string;
}
const { vectors } = JSON.parse(readFileSync(new URL("./fixtures/ask-digest.json", import.meta.url), "utf8")) as { vectors: Vector[] };
const text = (v: Vector) => JSON.stringify(v.input);

test("there are enough vectors, and they cover what the hosts write", () => {
	assert.ok(vectors.length >= 8, `${vectors.length} vectors`);
	const covers: [string, (v: Vector) => boolean][] = [
		["Chinese", (v) => /[一-鿿]/.test(text(v))],
		["emoji", (v) => /\p{Extended_Pictographic}/u.test(text(v))],
		["double quotes", (v) => text(v).includes('\\"')],
		["backslash", (v) => text(v).includes("\\\\")],
		["newline", (v) => text(v).includes("\\n")],
		["no detail", (v) => v.input.detail === undefined],
		["risk", (v) => v.input.choices.some((c) => c.risk !== undefined)],
		["default", (v) => v.input.choices.some((c) => c.default === true)],
		["non-ASCII choice id", (v) => v.input.choices.some((c) => /[^\x00-\x7f]/.test(c.id))],
	];
	for (const [what, has] of covers) assert.ok(vectors.some(has), what);
});

test("askCanonical and askDigest give each vector's canonical JSON and sha256", () => {
	for (const v of vectors) {
		assert.equal(askCanonical(v.input), v.canonical, v.name);
		assert.equal(askDigest(v.input), v.sha256, v.name);
	}
});

test("each vector holds together on its own: sha256 by node:crypto, canonical JSON by its rules", () => {
	for (const v of vectors) {
		assert.match(v.sha256, /^[0-9a-f]{64}$/, v.name);
		assert.equal(createHash("sha256").update(Buffer.from(v.canonical, "utf8")).digest("hex"), v.sha256, v.name);
		// the same object, with no value left as null, an empty detail and a default that is not true left out
		const parsed = JSON.parse(v.canonical) as Record<string, unknown>;
		const want: Record<string, unknown> = { title: v.input.title, choices: v.input.choices.map((c) => ({ id: c.id, label: c.label, ...(c.risk !== undefined ? { risk: c.risk } : {}), ...(c.default ? { default: true } : {}) })) };
		if (v.input.detail) want.detail = v.input.detail;
		assert.deepEqual(parsed, want, v.name);
		// keys sorted at every level, no whitespace between tokens, strings as given (no normalization)
		const keysSorted = (x: unknown): boolean =>
			Array.isArray(x) ? x.every(keysSorted) : typeof x === "object" && x !== null ? Object.keys(x).join() === Object.keys(x).sort().join() && Object.values(x).every(keysSorted) : true;
		assert.ok(keysSorted(parsed), v.name);
		assert.ok(!/[:,]\s|\s[:,{}[\]]/.test(v.canonical.replace(/"(?:[^"\\]|\\.)*"/g, '""')), `${v.name}: whitespace between tokens`);
	}
	// composed and decomposed é differ: nothing is normalized
	const cafes = vectors.filter((v) => v.input.title.normalize("NFC") === "Café");
	assert.equal(cafes.length, 2);
	assert.notEqual(cafes[0]!.sha256, cafes[1]!.sha256);
});

test("an Ask from the state digests by its title, detail and choices only", () => {
	const v = vectors.find((x) => x.input.detail && x.input.choices.some((c) => c.risk !== undefined))!;
	const ask = { id: "ask-9", effectId: "eff-9", kind: "choice", allowNote: true, askedAt: "2026-12-09T00:00:00.000Z", ...v.input };
	assert.equal(askDigest(ask), v.sha256);
	assert.notEqual(askDigest({ ...v.input, title: `${v.input.title} ` }), v.sha256);
	assert.notEqual(askDigest({ ...v.input, choices: [...v.input.choices].reverse() }), v.sha256);
});

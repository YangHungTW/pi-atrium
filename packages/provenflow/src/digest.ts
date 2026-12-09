/**
 * The digest of an ask, the same in atrium and pi-atrium: what a person saw when they answered, so a host can
 * tell that an answer is for this ask and not one whose title, detail or choices changed since.
 *
 * askCanonical(ask) is the RFC 8785 (JCS) JSON of { title, detail?, choices: [{ id, label, risk?, default? }] }:
 * fields without a value left out (never null), an empty detail and a default that is not true left out too,
 * choices in their order, strings as given (no Unicode normalization), keys sorted by UTF-16 code units.
 * askDigest(ask) is the SHA-256 of its UTF-8 bytes, lowercase hex. Both are plain functions without Node
 * (sha256Hex is the core's own); test/fixtures/ask-digest.json holds the vectors both hosts check against.
 */
import { sha256Hex } from "./flow/text.ts";
import type { Choice } from "./types.ts";

/** What the digest covers. An Ask has these and more: the rest is not covered. */
export interface DigestAsk {
	title: string;
	detail?: string;
	choices: readonly Choice[];
}

type Json = string | boolean | Json[] | { [key: string]: Json };

/** RFC 8785 for the values an ask holds (strings, true, arrays, objects): no numbers, no null. */
function canonical(v: Json): string {
	if (typeof v === "string" || typeof v === "boolean") return JSON.stringify(v);
	if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
	// the default sort compares UTF-16 code units, as RFC 8785 asks
	const keys = Object.keys(v).sort();
	return `{${keys.map((k) => `${JSON.stringify(k)}:${canonical(v[k]!)}`).join(",")}}`;
}

/** The canonical JSON of an ask (see the top of this file). */
export function askCanonical(ask: DigestAsk): string {
	const choices = ask.choices.map(
		(c): Json => ({ id: c.id, label: c.label, ...(c.risk !== undefined ? { risk: c.risk } : {}), ...(c.default === true ? { default: true } : {}) }),
	);
	return canonical({ title: ask.title, ...(ask.detail ? { detail: ask.detail } : {}), choices });
}

/** SHA-256 of askCanonical(ask) as UTF-8, lowercase hex. */
export function askDigest(ask: DigestAsk): string {
	return sha256Hex(askCanonical(ask));
}

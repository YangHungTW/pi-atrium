// src/flow/text.ts against Node: the core cannot use Buffer or node:crypto, but must give exactly the
// same bytes and hashes (a written flow's fingerprint must not change when it moves into the core).
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { flowFingerprint, parseFlow, sha256Hex, utf8, utf8Length } from "../src/flow/index.ts";

const SAMPLES = [
	"",
	"a",
	"abc",
	"計畫：購物車",
	"emoji 🚀 and 𝄞",
	"lone \ud800 surrogate and \udc00 too",
	"x".repeat(55),
	"x".repeat(56),
	"x".repeat(63),
	"x".repeat(64),
	"x".repeat(1000),
	"關卡".repeat(300),
	JSON.stringify([{ id: "approve-1", type: "approve", label: "計畫" }, { id: "hook-2", type: "hook", run: "echo \"$PI_ATRIUM_REQ\" > /tmp/x" }]),
];

test("utf8 and utf8Length match Buffer", () => {
	for (const s of SAMPLES) {
		assert.deepEqual(utf8(s), [...Buffer.from(s, "utf8")], s);
		assert.equal(utf8Length(s), Buffer.byteLength(s), s);
	}
});

test("sha256Hex matches node:crypto", () => {
	for (const s of SAMPLES) assert.equal(sha256Hex(s), createHash("sha256").update(s).digest("hex"), s);
});

test("flowFingerprint is the hash pi-atrium stored before the move", () => {
	const parsed = parseFlow([{ type: "approve", label: "計畫" }, { type: "implement" }, { type: "gate" }, { type: "hook", run: "bin/notify qa" }, { type: "pr", base: "main", maxLines: 50 }, { type: "wait", for: "merged", pr: "main" }]);
	assert.ok("stages" in parsed);
	assert.equal(flowFingerprint(parsed.stages), createHash("sha256").update(JSON.stringify(parsed.stages)).digest("hex"));
});

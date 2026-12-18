// Prompt cache per role and per provider. The launchers (bin/pi-atrium-env.sh, cache_retention) set
// PI_CACHE_RETENTION: PI_<ROLE>_CACHE_RETENTION first, else one already set, else long for the owner and pi's
// default for the rest; another value is ignored with a warning; one a parent launcher set is not inherited.
// lib/prompt-cache.ts and its CLI (install.sh) add promptCache to models.json's modelOverrides for Claude on
// Bedrock and OpenRouter, once each, keeping every other field and a promptCache already there.
// Runs alone (node --test test/prompt-cache.test.mjs): its own HOME and files, no inherited PI_ATRIUM_*.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, test } from "node:test";
import { execReady } from "./exec-ready.mjs";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..");
const T = realpathSync(mkdtempSync(join(tmpdir(), "prompt-cache-")));
for (const k of Object.keys(process.env)) if (k.startsWith("PI_ATRIUM_") || k.endsWith("_CACHE_RETENTION")) delete process.env[k];
process.env.HOME = `${T}/home`;
after(() => rmSync(T, { recursive: true, force: true }));

// the launchers: a fake pi that prints the retention it was given and what an agent it starts would inherit
const FAKE_PI = `${T}/fake-pi`;
writeFileSync(FAKE_PI, '#!/bin/bash\necho "RETENTION ${PI_CACHE_RETENTION-unset}"\necho "MARK ${PI_ATRIUM_CACHE_RETENTION_SET-unset}"\n');
chmodSync(FAKE_PI, 0o755);
await execReady(FAKE_PI);

const { CLAUDE_PROMPT_CACHE, apply, needsPromptCache, plan, splitModel } = await import("../extensions/lib/prompt-cache.ts");

test("needsPromptCache: Claude on Bedrock (with or without a region prefix) and OpenRouter; not elsewhere, not an ARN", () => {
	assert.equal(needsPromptCache("amazon-bedrock", "us.anthropic.claude-opus-5-5"), true);
	assert.equal(needsPromptCache("amazon-bedrock", "global.anthropic.claude-sonnet-5-5"), true);
	assert.equal(needsPromptCache("amazon-bedrock", "anthropic.claude-haiku-5-5"), true);
	assert.equal(needsPromptCache("amazon-bedrock", "amazon.nova-2-lite-v1:0"), false);
	assert.equal(needsPromptCache("amazon-bedrock", "arn:aws:bedrock:us-east-1:1:application-inference-profile/x"), false);
	assert.equal(needsPromptCache("openrouter", "anthropic/claude-opus-5.5"), true);
	assert.equal(needsPromptCache("openrouter", "~anthropic/claude-opus-latest"), true);
	assert.equal(needsPromptCache("openrouter", "openai/gpt-5.5"), false);
	assert.equal(needsPromptCache("anthropic", "claude-opus-5-5"), false); // pi's catalog has it already
	assert.equal(needsPromptCache("openai", "gpt-5.5"), false);
});

test("splitModel: with a provider the model is the id; without one, provider/id (the id may hold slashes)", () => {
	assert.deepEqual(splitModel("amazon-bedrock", "us.anthropic.claude-opus-5-5"), { provider: "amazon-bedrock", id: "us.anthropic.claude-opus-5-5" });
	assert.deepEqual(splitModel("", "openrouter/anthropic/claude-opus-5.5"), { provider: "openrouter", id: "anthropic/claude-opus-5.5" });
	assert.equal(splitModel("", "claude-opus"), null);
	assert.equal(splitModel("", ""), null);
	assert.equal(splitModel("x", ""), null);
});

test("plan: once each, only those that need it, not one with a promptCache already", () => {
	const models = ["amazon-bedrock/us.anthropic.claude-opus-5-5", "openai/gpt-5.5", "amazon-bedrock/us.anthropic.claude-opus-5-5", "openrouter/anthropic/claude-haiku-5.5", "", "amazon-bedrock/us.anthropic.claude-sonnet-5-5"];
	const has = { providers: { "amazon-bedrock": { modelOverrides: { "us.anthropic.claude-sonnet-5-5": { promptCache: { short: 60 } } } } } };
	assert.deepEqual(plan(has, "", models), [
		{ provider: "amazon-bedrock", id: "us.anthropic.claude-opus-5-5" },
		{ provider: "openrouter", id: "anthropic/claude-haiku-5.5" },
	]);
	assert.deepEqual(plan({}, "amazon-bedrock", ["us.anthropic.claude-opus-5-5", "amazon.nova-2-lite-v1:0"]), [{ provider: "amazon-bedrock", id: "us.anthropic.claude-opus-5-5" }]);
	assert.deepEqual(plan({ providers: "odd" }, "openrouter", ["anthropic/claude-opus-5.5"]), [{ provider: "openrouter", id: "anthropic/claude-opus-5.5" }]);
});

test("apply: adds promptCache, keeps the provider's other fields and the model's other overrides", () => {
	const before = {
		$schema: "https://pi.dev/schemas/models.schema.json",
		providers: {
			"amazon-bedrock": { headers: { a: "b" }, modelOverrides: { "us.anthropic.claude-opus-5-5": { name: "Mine" }, other: { name: "o" } } },
			custom: { baseUrl: "http://x", models: [{ id: "m" }] },
		},
	};
	const copy = structuredClone(before);
	const got = apply(before, [
		{ provider: "amazon-bedrock", id: "us.anthropic.claude-opus-5-5" },
		{ provider: "openrouter", id: "anthropic/claude-haiku-5.5" },
	]);
	assert.deepEqual(before, copy, "the input is not changed");
	assert.deepEqual(got, {
		$schema: "https://pi.dev/schemas/models.schema.json",
		providers: {
			"amazon-bedrock": { headers: { a: "b" }, modelOverrides: { "us.anthropic.claude-opus-5-5": { name: "Mine", promptCache: CLAUDE_PROMPT_CACHE }, other: { name: "o" } } },
			custom: { baseUrl: "http://x", models: [{ id: "m" }] },
			openrouter: { modelOverrides: { "anthropic/claude-haiku-5.5": { promptCache: CLAUDE_PROMPT_CACHE } } },
		},
	});
	assert.deepEqual(CLAUDE_PROMPT_CACHE, { short: 300, long: 3600 });
});

const CLI = join(REPO, "extensions/lib/prompt-cache-cli.ts");
const cli = (...args) => spawnSync(process.execPath, ["--experimental-strip-types", "--no-warnings", CLI, ...args], { encoding: "utf8" });

test("CLI: plan writes nothing; apply writes once (0600) and prints what it added; then nothing is left to add", () => {
	const file = `${T}/models.json`;
	writeFileSync(file, `${JSON.stringify({ providers: { anthropic: { baseUrl: "https://proxy" } } })}\n`);
	const p = cli("plan", file, "", "amazon-bedrock/us.anthropic.claude-opus-5-5", "openai/gpt-5.5", "");
	assert.equal(p.status, 0, p.stderr);
	assert.equal(p.stdout, "amazon-bedrock\tus.anthropic.claude-opus-5-5\n");
	assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { providers: { anthropic: { baseUrl: "https://proxy" } } });
	const a = cli("apply", file, "", "amazon-bedrock/us.anthropic.claude-opus-5-5", "openai/gpt-5.5", "");
	assert.equal(a.status, 0, a.stderr);
	assert.equal(a.stdout, p.stdout);
	assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), {
		providers: { anthropic: { baseUrl: "https://proxy" }, "amazon-bedrock": { modelOverrides: { "us.anthropic.claude-opus-5-5": { promptCache: { short: 300, long: 3600 } } } } },
	});
	assert.equal(statSync(file).mode & 0o777, 0o600);
	assert.equal(cli("plan", file, "", "amazon-bedrock/us.anthropic.claude-opus-5-5").stdout, "");
});

test("CLI: no models.json yet is an empty one (apply creates it); one that is not a JSON object: exit 3, left as it is", () => {
	const none = `${T}/none.json`;
	assert.equal(cli("apply", none, "openrouter", "anthropic/claude-opus-5.5").status, 0);
	assert.deepEqual(JSON.parse(readFileSync(none, "utf8")), { providers: { openrouter: { modelOverrides: { "anthropic/claude-opus-5.5": { promptCache: { short: 300, long: 3600 } } } } } });
	for (const bad of ["{ not json", "[1]", "null"]) {
		const file = `${T}/bad.json`;
		writeFileSync(file, bad);
		const r = cli("apply", file, "openrouter", "anthropic/claude-opus-5.5");
		assert.equal(r.status, 3, bad);
		assert.equal(readFileSync(file, "utf8"), bad);
	}
	assert.equal(cli("nope", `${T}/x.json`).status, 2);
});

const launch = (bin, env = {}, envFile = "export PI_ATRIUM_PROVIDER=''\n") => {
	writeFileSync(`${T}/atrium.env`, envFile);
	const r = spawnSync(join(REPO, "bin", bin), ["hi"], {
		encoding: "utf8",
		env: { PATH: process.env.PATH, HOME: `${T}/home`, PI_ATRIUM_ENV: `${T}/atrium.env`, PI_ATRIUM_PI_BIN: FAKE_PI, PI_ATRIUM_CONFIG: `${T}/no-atrium.json`, HC_TERMINAL_ID: "t1", ...env }, // in herdr: pi-dispatcher refuses to start outside it
	});
	return { ...r, retention: r.stdout.match(/^RETENTION (.*)$/m)?.[1], mark: r.stdout.match(/^MARK (.*)$/m)?.[1] };
};

test("launchers: long for the owner by default, pi's default for the other roles", () => {
	assert.equal(launch("pi-owner").retention, "long");
	for (const bin of ["pi-worker", "pi-reviewer", "pi-verifier", "pi-researcher", "pi-dispatcher", "pi-assistant", "pi-admin"]) {
		const r = launch(bin);
		assert.equal(r.status, 0, `${bin}: ${r.stderr}`);
		assert.equal(r.retention, "unset", bin);
		assert.equal(r.mark, "unset", bin);
	}
});

test("launchers: PI_<ROLE>_CACHE_RETENTION first (atrium.env or the environment), else PI_CACHE_RETENTION, else the default", () => {
	assert.equal(launch("pi-owner", {}, "export PI_OWNER_CACHE_RETENTION=short\n").retention, "short");
	assert.equal(launch("pi-owner", { PI_OWNER_CACHE_RETENTION: "short", PI_CACHE_RETENTION: "long" }).retention, "short");
	assert.equal(launch("pi-dispatcher", {}, "export PI_DISPATCHER_CACHE_RETENTION=long\n").retention, "long");
	assert.equal(launch("pi-worker", { PI_WORKER_CACHE_RETENTION: "long" }).retention, "long");
	assert.equal(launch("pi-worker", { PI_CACHE_RETENTION: "long" }).retention, "long");
	assert.equal(launch("pi-owner", { PI_CACHE_RETENTION: "short" }).retention, "short");
	assert.equal(launch("pi-worker", { PI_OWNER_CACHE_RETENTION: "long" }).retention, "unset");
});

test("launchers: another value is ignored with a warning, the rest still applies", () => {
	const r = launch("pi-owner", { PI_OWNER_CACHE_RETENTION: "forever" });
	assert.equal(r.status, 0);
	assert.equal(r.retention, "long");
	assert.match(r.stderr, /PI_OWNER_CACHE_RETENTION='forever' 不是 short 或 long/);
	assert.equal(launch("pi-worker", { PI_WORKER_CACHE_RETENTION: "1h" }).retention, "unset");
});

test("launchers: an agent the owner starts does not inherit the owner's long; one set in the shell or atrium.env stays", () => {
	const owner = launch("pi-owner");
	assert.equal(owner.mark, "1");
	const inherited = { PI_CACHE_RETENTION: owner.retention, PI_ATRIUM_CACHE_RETENTION_SET: owner.mark };
	const worker = launch("pi-worker", inherited);
	assert.equal(worker.retention, "unset");
	assert.equal(worker.mark, "unset");
	assert.equal(launch("pi-worker", inherited, "export PI_CACHE_RETENTION=long\n").retention, "long");
	assert.equal(launch("pi-worker", inherited, "export PI_WORKER_CACHE_RETENTION=short\n").retention, "short");
});

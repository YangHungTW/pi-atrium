// Shared by the built-in PR providers. A provider is an executable:
//   <provider> <action>   with a JSON object on stdin, a JSON object on stdout, exit 0.
//   On failure: exit non-zero, the reason on stderr.
// Actions:
//   create_pr  { dir, remote, base, head, title, body, options }  -> { url }
//   pr_status  { dir, remote, url, options }                      -> { state: "OPEN" | "MERGED" | "CLOSED" }
// `options` is the project's provider setting (e.g. { "url": "https://bitbucket.example.com" }).
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export async function main(handlers) {
	const action = process.argv[2];
	const handler = handlers[action];
	if (!handler) fail(`不支援的動作：${action}（可用：${Object.keys(handlers).join("、")}）`);
	let input = {};
	try {
		const raw = readFileSync(0, "utf8");
		input = raw.trim() ? JSON.parse(raw) : {};
	} catch (e) {
		fail(`輸入不是合法 JSON：${e.message}`);
	}
	try {
		process.stdout.write(JSON.stringify(await handler(input)));
	} catch (e) {
		fail(e.message);
	}
}

export function fail(message) {
	process.stderr.write(`${message}\n`);
	process.exit(1);
}

/** Tokens: environment first, then ~/.pi/atrium-credentials.env (KEY=value lines). */
export function credential(key) {
	if (process.env[key]) return process.env[key];
	const file = process.env.PI_ATRIUM_CREDENTIALS ?? join(homedir(), ".pi", "atrium-credentials.env");
	if (!existsSync(file)) return undefined;
	for (const line of readFileSync(file, "utf8").split("\n")) {
		const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
		if (m && m[1] === key) return m[2].replace(/^(['"])(.*)\1$/, "$2");
	}
	return undefined;
}

export function needCredential(key, what) {
	const v = credential(key);
	if (!v) throw new Error(`缺少 ${key}（${what}）。請在 ~/.pi/atrium-credentials.env 加一行 ${key}=...（檔案權限 600）。`);
	return v;
}

export function run(cmd, args, { cwd, input } = {}) {
	const r = spawnSync(cmd, args, { cwd, input, encoding: "utf8", timeout: 120_000 });
	if (r.error) throw new Error(`${cmd} 執行失敗：${r.error.message}`);
	if (r.status !== 0) throw new Error(`${cmd} ${args.slice(0, 2).join(" ")} 失敗：${(r.stderr || r.stdout).trim().slice(-800)}`);
	return r.stdout;
}

/** git@host:a/b.git, ssh://git@host:7999/a/b.git, https://host/a/b.git -> { host, path: "a/b" } */
export function parseRemote(url) {
	const s = String(url ?? "").trim();
	let m = s.match(/^[\w.-]+@([^:/]+):(.+)$/);
	if (!m) m = s.match(/^[a-z+]+:\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/(.+)$/i);
	if (!m) throw new Error(`看不懂 remote：${s}`);
	return { host: m[1].toLowerCase(), path: m[2].replace(/\.git$/, "").replace(/\/+$/, "") };
}

export async function http(method, url, { headers = {}, body } = {}) {
	const res = await fetch(url, {
		method,
		headers: { Accept: "application/json", ...(body ? { "Content-Type": "application/json" } : {}), ...headers },
		body: body ? JSON.stringify(body) : undefined,
	});
	const text = await res.text();
	if (!res.ok) throw new Error(`${method} ${url} → HTTP ${res.status}：${text.slice(0, 500)}`);
	return text ? JSON.parse(text) : {};
}

export function prNumber(url, re) {
	const m = String(url).match(re);
	if (!m) throw new Error(`看不懂 PR 網址：${url}`);
	return m[1];
}

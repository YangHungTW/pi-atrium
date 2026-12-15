#!/usr/bin/env node
// The installer's questions about allowWrite (atrium.json): folders outside the project that the write and edit tools
// change without asking. install.sh asks; this checks and writes.
//
//   defaults                         prints the folders the installer offers, one per line (DEFAULT_FOLDERS)
//   check <folder>                   exit 0: usable (prints where it resolves, and whether it exists); 1: why not
//   has <atrium.json>                prints "set N" (the key is there, N folders), "unset" or "unreadable"
//   write <atrium.json> <state> <folder>...
//                                    sets allowWrite to the folders (as typed, deduplicated) and records that exact list
//                                    as approved (allow-approvals.json, key "<atrium.json>#allowWrite", like
//                                    extensions/permission-gate.ts): the person chose it here, so pi does not ask
//                                    again. No folders: an empty list (not asked again on the next install).
//
// The rules are extensions/lib/config.ts's: a path from / or ~/, never / or the whole home folder.

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

/** What install.sh offers, Enter keeps: the task folders, herdr's worktrees, and all of ~/.pi (pi's global rules and
 * settings in ~/.pi/agent, atrium.json). pi-atrium's own files, the board, memory and secrets stay protected
 * (extensions/permission-gate.ts checks them before allowWrite). */
export const DEFAULT_FOLDERS = ["~/pi-tasks", "~/.herdr", "~/.pi"];

const expandHome = (p) => (p === "~" || p.startsWith("~/") ? join(homedir(), p.slice(1)) : p);

/** Why a folder cannot be on the list, or undefined. */
export function folderProblem(raw) {
	const p = String(raw ?? "").trim();
	if (!p) return "沒有輸入";
	if (!p.startsWith("/") && !p.startsWith("~/") && p !== "~") return "要是完整路徑，/ 或 ~/ 開頭";
	const r = resolve(expandHome(p));
	if (r === "/" || r === resolve(homedir())) return "不能是 / 或整個家目錄：那等於關掉專案外的確認，請列出確切的資料夾";
	if (existsSync(r) && !statSync(r).isDirectory()) return "這是檔案，不是資料夾";
	return undefined;
}

function readConfig(file) {
	try {
		const cfg = JSON.parse(readFileSync(file, "utf8"));
		return cfg && typeof cfg === "object" && !Array.isArray(cfg) ? cfg : undefined;
	} catch {
		return undefined;
	}
}

const [cmd, ...args] = process.argv.slice(2);
if (cmd === "defaults") {
	for (const f of DEFAULT_FOLDERS) console.log(f);
} else if (cmd === "check") {
	const why = folderProblem(args[0]);
	if (why) {
		console.log(why);
		process.exit(1);
	}
	const r = resolve(expandHome(args[0].trim()));
	console.log(existsSync(r) ? r : `${r}（還不存在，建立之後就適用）`);
} else if (cmd === "has") {
	const cfg = readConfig(args[0]);
	if (!cfg) console.log("unreadable");
	else if (cfg.allowWrite === undefined) console.log("unset");
	else console.log(`set ${Array.isArray(cfg.allowWrite) ? cfg.allowWrite.length : 0}`);
} else if (cmd === "write") {
	const [file, state, ...given] = args;
	const cfg = readConfig(file);
	if (!cfg) {
		console.log("unreadable");
		process.exit(0);
	}
	const folders = [];
	for (const f of given.map((x) => x.trim())) {
		if (folderProblem(f) || folders.some((x) => resolve(expandHome(x)) === resolve(expandHome(f)))) continue;
		folders.push(f);
	}
	cfg.allowWrite = folders;
	writeFileSync(file, `${JSON.stringify(cfg, null, 2)}\n`);
	// what pi compares: the list as config.ts resolves it
	const resolved = folders.map((f) => resolve(expandHome(f)));
	mkdirSync(state, { recursive: true, mode: 0o700 });
	const approvals = join(state, "allow-approvals.json");
	let all = {};
	try {
		all = JSON.parse(readFileSync(approvals, "utf8"));
	} catch {}
	all[`${resolve(file)}#allowWrite`] = createHash("sha256").update(JSON.stringify(resolved)).digest("hex");
	writeFileSync(approvals, JSON.stringify(all, null, 2), { mode: 0o600 });
	console.log(`written ${folders.length}`);
} else {
	console.error("usage: allow-write-setup.mjs defaults | check <folder> | has <atrium.json> | write <atrium.json> <state> <folder>...");
	process.exit(2);
}

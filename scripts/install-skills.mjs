#!/usr/bin/env node
// The development skills pi-atrium brings (skills/<name>/SKILL.md, Agent Skills format), put where pi reads
// them (install.sh: ~/.agents/skills, or PI_ATRIUM_SKILLS_DIR), and taken away again by uninstall.sh.
//
//   node scripts/install-skills.mjs install   --from <skills> --to <dir> --manifest <file> [--var NAME=VALUE]...
//   node scripts/install-skills.mjs uninstall --to <dir> --manifest <file>
//
// Your own skills are never touched. The manifest (in pi-atrium's state folder) records, for each skill this
// installed, a hash of what it wrote. On install, for each skill:
//   - not there yet                         copied, recorded
//   - there, the same as this version       recorded (nothing to copy)
//   - there, as this installed it before    replaced with this version (an update), recorded
//   - there and different (yours, or a copy you changed), or a symlink
//                                           left as it is, and no longer recorded (uninstall leaves it too)
// A skill recorded before that this version no longer brings is removed when it is still as installed.
// On uninstall, a recorded skill is removed only when it is still exactly as installed; the manifest goes.
//
// --var NAME=VALUE: every @NAME@ in a skill's .md files becomes VALUE (e.g. webwright's Python path).
// Plain node, no dependencies: install.sh and uninstall.sh run it before pi is set up or after it is gone.
import { createHash } from "node:crypto";
import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { pathToFileURL } from "node:url";

const NAME_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

/** Every regular file under dir, relative, sorted (symlinks and other kinds are not followed). */
function files(dir) {
	const out = [];
	const walk = (d) => {
		for (const e of readdirSync(d, { withFileTypes: true })) {
			const p = join(d, e.name);
			if (e.isDirectory()) walk(p);
			else if (e.isFile()) out.push(relative(dir, p));
		}
	};
	walk(dir);
	return out.sort();
}

/** What a skill folder holds, as one hash: each file's path and content. */
export function hashDir(dir) {
	const h = createHash("sha256");
	for (const f of files(dir)) {
		h.update(`${f}\0`);
		h.update(readFileSync(join(dir, f)));
		h.update("\0");
	}
	return h.digest("hex");
}

/** A skill's files with @NAME@ filled in (.md files only), as path -> content. */
export function render(dir, vars) {
	const out = new Map();
	for (const f of files(dir)) {
		let buf = readFileSync(join(dir, f));
		if (f.endsWith(".md")) {
			let t = buf.toString("utf8");
			for (const [k, v] of Object.entries(vars)) t = t.split(`@${k}@`).join(v);
			buf = Buffer.from(t, "utf8");
		}
		out.set(f, buf);
	}
	return out;
}

/** The hash hashDir would give the rendered files once written. */
export function hashRendered(rendered) {
	const h = createHash("sha256");
	for (const f of [...rendered.keys()].sort()) {
		h.update(`${f}\0`);
		h.update(rendered.get(f));
		h.update("\0");
	}
	return h.digest("hex");
}

function writeRendered(rendered, dest) {
	for (const [f, buf] of rendered) {
		mkdirSync(dirname(join(dest, f)), { recursive: true });
		writeFileSync(join(dest, f), buf);
	}
}

function readManifest(file) {
	try {
		const m = JSON.parse(readFileSync(file, "utf8"));
		return m && typeof m === "object" && m.skills && typeof m.skills === "object" ? m : { version: 1, skills: {} };
	} catch {
		return { version: 1, skills: {} };
	}
}

function writeManifest(file, m) {
	mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
	writeFileSync(file, `${JSON.stringify(m, null, 2)}\n`, { mode: 0o600 });
}

/** A path there that is a real folder (not a symlink, not a file): undefined when nothing is there. */
function kindAt(p) {
	try {
		const s = lstatSync(p);
		return s.isSymbolicLink() ? "link" : s.isDirectory() ? "dir" : "other";
	} catch {
		return undefined;
	}
}

/** Put the rendered skill at dest: written next to it first, then moved in (an old one moved out of the way). */
function place(rendered, dest) {
	const tmp = `${dest}.pi-atrium-new-${process.pid}`;
	rmSync(tmp, { recursive: true, force: true });
	writeRendered(rendered, tmp);
	if (existsSync(dest)) {
		const old = `${dest}.pi-atrium-old-${process.pid}`;
		renameSync(dest, old);
		renameSync(tmp, dest);
		rmSync(old, { recursive: true, force: true });
	} else renameSync(tmp, dest);
}

/** Install; returns one line per skill, in Traditional Chinese, for install.sh to print. */
export function install({ from, to, manifest, vars = {}, now = new Date().toISOString() }) {
	const m = readManifest(manifest);
	const lines = [];
	mkdirSync(to, { recursive: true });
	const names = readdirSync(from, { withFileTypes: true })
		.filter((e) => e.isDirectory() && NAME_RE.test(e.name) && existsSync(join(from, e.name, "SKILL.md")))
		.map((e) => e.name)
		.sort();
	const next = {};
	for (const name of names) {
		const rendered = render(join(from, name), vars);
		const want = hashRendered(rendered);
		const dest = join(to, name);
		const kind = kindAt(dest);
		const recorded = m.skills[name]?.dir === to ? m.skills[name].hash : undefined;
		if (kind === undefined) {
			place(rendered, dest);
			next[name] = { dir: to, hash: want, at: now };
			lines.push(`installed ${name}`);
			continue;
		}
		if (kind !== "dir") {
			lines.push(`kept ${name}（${kind === "link" ? "是 symlink" : "不是資料夾"}，當成你自己的，沒有動）`);
			continue;
		}
		const have = hashDir(dest);
		if (have === want) {
			next[name] = { dir: to, hash: want, at: m.skills[name]?.at ?? now };
			lines.push(`current ${name}`);
		} else if (recorded && have === recorded) {
			place(rendered, dest);
			next[name] = { dir: to, hash: want, at: now };
			lines.push(`updated ${name}`);
		} else {
			lines.push(`kept ${name}（已經有同名的 skill，跟這版不同：當成你自己的，沒有動）`);
		}
	}
	// recorded before, not brought any more: removed while still as installed
	for (const [name, e] of Object.entries(m.skills)) {
		if (names.includes(name) || e.dir !== to) {
			if (e.dir !== to && !(name in next)) next[name] = e; // another folder's record stays for its own uninstall
			continue;
		}
		const dest = join(to, name);
		if (kindAt(dest) === "dir" && hashDir(dest) === e.hash) {
			rmSync(dest, { recursive: true, force: true });
			lines.push(`removed ${name}（這版不再提供）`);
		}
	}
	writeManifest(manifest, { version: 1, skills: next });
	return lines;
}

/** Uninstall: only what this installed and nobody changed. Returns one line per recorded skill. */
export function uninstall({ to, manifest }) {
	if (!existsSync(manifest)) return [];
	const m = readManifest(manifest);
	const lines = [];
	const left = {};
	for (const [name, e] of Object.entries(m.skills)) {
		if (to && e.dir !== to) {
			left[name] = e;
			continue;
		}
		const dest = join(e.dir, name);
		const kind = kindAt(dest);
		if (kind === undefined) continue;
		if (kind === "dir" && hashDir(dest) === e.hash) {
			rmSync(dest, { recursive: true, force: true });
			lines.push(`removed ${name}`);
		} else lines.push(`kept ${name}（安裝後改過，沒有刪）`);
	}
	if (Object.keys(left).length) writeManifest(manifest, { version: 1, skills: left });
	else rmSync(manifest, { force: true });
	return lines;
}

function args(argv) {
	const out = { vars: {} };
	for (let i = 0; i < argv.length; i++) {
		const a = argv[i];
		const v = () => {
			if (i + 1 >= argv.length) throw new Error(`${a} 需要一個值`);
			return argv[++i];
		};
		if (a === "--from") out.from = v();
		else if (a === "--to") out.to = v();
		else if (a === "--manifest") out.manifest = v();
		else if (a === "--var") {
			const kv = v();
			const eq = kv.indexOf("=");
			if (eq < 1 || !/^[A-Z][A-Z0-9_]*$/.test(kv.slice(0, eq))) throw new Error(`--var 要寫成 NAME=VALUE：${kv}`);
			out.vars[kv.slice(0, eq)] = kv.slice(eq + 1);
		} else throw new Error(`不認得的參數：${a}`);
	}
	return out;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
	const [cmd, ...rest] = process.argv.slice(2);
	try {
		const a = args(rest);
		if (cmd === "install") {
			if (!a.from || !a.to || !a.manifest) throw new Error("install 要給 --from、--to、--manifest");
			for (const l of install(a)) console.log(l);
		} else if (cmd === "uninstall") {
			if (!a.manifest) throw new Error("uninstall 要給 --manifest");
			for (const l of uninstall(a)) console.log(l);
		} else throw new Error("用法：install-skills.mjs install|uninstall …");
	} catch (e) {
		console.error(`install-skills：${e.message}`);
		process.exit(2);
	}
}

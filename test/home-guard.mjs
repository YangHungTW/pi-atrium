// Loaded into every node process the tests start (test/run.sh sets NODE_OPTIONS=--import this file):
// records any fs call that names a path under the real ~/.pi (PIKIT_REAL_HOME) in PIKIT_HOME_GUARD_LOG,
// so run.sh can prove the tests never read or write the person's own settings, board or ledger.
// It only records; the call itself goes on as it would without the guard.
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const real = process.env.PIKIT_REAL_HOME;
const log = process.env.PIKIT_HOME_GUARD_LOG;
if (real && log) {
	const root = resolve(real, ".pi");
	const record = fs.appendFileSync;
	const watched = (p) => {
		let s;
		if (typeof p === "string") s = p;
		else if (p instanceof URL && p.protocol === "file:") s = fileURLToPath(p);
		else if (Buffer.isBuffer(p)) s = p.toString();
		else return false;
		const abs = resolve(s);
		return abs === root || abs.startsWith(`${root}/`);
	};
	const wrap = (owner, name) => {
		const fn = owner[name];
		if (typeof fn !== "function" || /^[A-Z]/.test(name) || fn.__homeGuard) return;
		const guarded = function (...args) {
			for (const a of args.slice(0, 2)) {
				if (watched(a)) {
					try {
						record(log, `${process.pid} ${name} ${resolve(String(a instanceof URL ? fileURLToPath(a) : a))}\n`);
					} catch {
						// the log itself must never break a test
					}
				}
			}
			return fn.apply(this, args);
		};
		Object.defineProperties(guarded, Object.getOwnPropertyDescriptors(fn));
		guarded.__homeGuard = true;
		owner[name] = guarded;
	};
	for (const name of Object.keys(fs)) wrap(fs, name);
	for (const name of Object.keys(fs.promises)) wrap(fs.promises, name);
	syncBuiltinESMExports(); // `import { readFileSync } from "node:fs"` sees the guarded functions too
}

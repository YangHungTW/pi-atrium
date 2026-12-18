#!/usr/bin/env node
// What install.sh and uninstall.sh ask about the Herdr App files pi-atrium brings.
//
//   node herdr-app.mjs same-layout <a> <b>   exit 0 when the two layout files are the same apart from the dispatcher pin
//                                            (the atrium mod writes the dispatcher's address into that one line)
//   node herdr-app.mjs same-mod <a> <b>      exit 0 when the two mod folders hold the same files pi-atrium ships
//                                            (Herdr writes jsconfig.json and *.d.ts into every mod folder: not compared)
//
// Exit 1: different, or a file missing or unreadable.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { unpinText } from "../herdr-mods/pi-atrium/lib.js";

const [cmd, a, b] = process.argv.slice(2);
const read = (p) => {
	try {
		return readFileSync(p, "utf8");
	} catch {
		return null;
	}
};
const herdrWrites = (f) => f === "jsconfig.json" || f.endsWith(".d.ts") || f.startsWith(".");
const shipped = (dir) => (existsSync(dir) && statSync(dir).isDirectory() ? readdirSync(dir).filter((f) => !herdrWrites(f)).sort() : null);

let same = false;
if (cmd === "same-layout") {
	const x = read(a);
	const y = read(b);
	same = x !== null && y !== null && unpinText(x) === unpinText(y);
} else if (cmd === "same-mod") {
	const x = shipped(a);
	const y = shipped(b);
	same = !!x && !!y && x.join("\n") === y.join("\n") && x.every((f) => read(join(a, f)) !== null && read(join(a, f)) === read(join(b, f)));
} else {
	console.error("usage: herdr-app.mjs same-layout|same-mod <a> <b>");
	process.exit(2);
}
process.exit(same ? 0 : 1);

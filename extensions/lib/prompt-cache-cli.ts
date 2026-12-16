/** install.sh's side of lib/prompt-cache.ts: plan|apply MODELS_JSON PROVIDER MODEL... (see there). */
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { apply, isObject, type Json, plan } from "./prompt-cache.ts";

/** models.json as an object: {} when there is none yet, null when it is not a JSON object. */
function read(file: string): Json | null {
	if (!existsSync(file)) return {};
	try {
		const v = JSON.parse(readFileSync(file, "utf8"));
		return isObject(v) ? v : null;
	} catch {
		return null;
	}
}

const [cmd, file, provider = "", ...models] = process.argv.slice(2);
if ((cmd !== "plan" && cmd !== "apply") || !file) {
	process.stderr.write("usage: prompt-cache-cli.ts plan|apply MODELS_JSON PROVIDER MODEL...\n");
	process.exit(2);
}
const current = read(file);
if (!current) {
	process.stderr.write(`${file} is not a JSON object\n`);
	process.exit(3);
}
const add = plan(current, provider, models);
// a whole new file, renamed over the old one: never half of models.json (it may hold API keys, hence 0600)
if (cmd === "apply" && add.length) {
	const tmp = `${file}.tmp-${process.pid}`;
	writeFileSync(tmp, `${JSON.stringify(apply(current, add), null, 2)}\n`, { mode: 0o600 });
	renameSync(tmp, file);
}
for (const a of add) process.stdout.write(`${a.provider}\t${a.id}\n`);


/**
 * Prints engine mode's sandbox profile for the working folder (bin/pi-atrium-env.sh, run_pi):
 *   node sandbox-cli.ts --tmp <pi's TMPDIR> --canary <folder that must stay unwritable>
 * A problem goes to stderr with exit 1: the launcher then refuses to start pi.
 */
import { sandboxPlaces, sandboxProfile } from "./sandbox.ts";

const args = process.argv.slice(2);
const opt = (name: string) => {
	const i = args.indexOf(name);
	return i >= 0 ? args[i + 1] : undefined;
};
const tmp = opt("--tmp");
const canary = opt("--canary");
if (!tmp || !canary) {
	process.stderr.write("用法：sandbox-cli.ts --tmp <資料夾> --canary <資料夾>\n");
	process.exit(1);
}
try {
	process.stdout.write(sandboxProfile(sandboxPlaces(process.env, process.cwd(), tmp), { canary }));
} catch (e) {
	process.stderr.write(`產生沙箱設定失敗：${(e as Error).message}\n`);
	process.exit(1);
}

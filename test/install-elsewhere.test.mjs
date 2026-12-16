// "Installing on another machine" (docs/install-elsewhere.md), checked by scripts/verify-fresh-install.sh:
// a git clone of HEAD (with what is not committed yet) installed into a throwaway HOME, engine info, a
// missing atrium.env, uninstall and --purge, the data only under PI_ATRIUM_DATA, no global pi without
// asking (--yes, --global-pi, the question in interactive mode), the warning for an old pi, provider mixed
// (atrium.env, provider/model checks, Bedrock only for amazon-bedrock/ models, pi auth check per model,
// pi auth check always with --no-refresh, the launchers' --model; one provider and skip as before, byte for
// byte; a single quote, newline or control character in any value written to atrium.env refused, nothing
// it hides run), no writes outside that folder
// and your own ~/.pi unchanged. This passes its PASS lines on to test/run.sh.
import "./no-real-remote.mjs";
import { spawn } from "node:child_process";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../scripts/verify-fresh-install.sh", import.meta.url));
// In a process group of its own, ended with everything it started whatever happens: when it hangs (500 s; on a
// busy Mac it alone has taken over 300 s, the gate allows 600), when this test is sent TERM, INT or HUP
// (test/run.sh ending a lane), or when it ends.
const child = spawn("bash", [script], {
	detached: true,
	stdio: ["ignore", "pipe", "pipe"],
	env: { ...process.env, PATH: `${dirname(process.execPath)}:${process.env.PATH}` },
});
let done = false;
const endGroup = () => {
	if (done) return;
	try {
		process.kill(-child.pid, "SIGKILL");
	} catch {}
};
process.on("exit", endGroup);
for (const sig of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(sig, () => process.exit(1));
let out = "";
child.stdout.on("data", (d) => (out += d));
child.stderr.on("data", (d) => (out += d));
const timer = setTimeout(() => {
	out += "\n（verify-fresh-install.sh 超過 500 秒，已停止）\n";
	endGroup();
}, 500_000);
const closed = new Promise((ok) => child.on("close", ok));
const status = await new Promise((ok) => child.on("exit", (code) => ok(code)));
clearTimeout(timer);
endGroup(); // anything it left running in its group (it could hold the output open)
done = true;
await closed;
process.stdout.write(out);
const ok = status === 0 && /^全部通過$/m.test(out) && !/^FAIL/m.test(out);
if (!ok) console.log(`FAIL  scripts/verify-fresh-install.sh exit ${status}`);
process.exit(ok ? 0 : 1);

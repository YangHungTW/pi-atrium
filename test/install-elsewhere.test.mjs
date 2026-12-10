// "Installing on another machine" (docs/install-elsewhere.md), checked by scripts/verify-fresh-install.sh:
// a git clone of HEAD (with what is not committed yet) installed into a throwaway HOME, engine info, a
// missing atrium.env, uninstall and --purge, the data only under PI_ATRIUM_DATA, no global pi without
// asking (--yes, --global-pi, the question in interactive mode), the warning for an old pi, provider mixed
// (atrium.env, provider/model checks, Bedrock only for amazon-bedrock/ models, pi auth check per model,
// pi auth check always with --no-refresh, the launchers' --model; one provider and skip as before, byte for
// byte; a single quote, newline or control character in any value written to atrium.env refused, nothing
// it hides run), no writes outside that folder
// and your own ~/.pi unchanged. This passes its PASS lines on to test/run.sh.
import { spawnSync } from "node:child_process";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../scripts/verify-fresh-install.sh", import.meta.url));
const r = spawnSync("bash", [script], {
	encoding: "utf8",
	env: { ...process.env, PATH: `${dirname(process.execPath)}:${process.env.PATH}` },
	timeout: 500_000, // only if it hangs: on a busy Mac it alone has taken over 300 s (the gate allows 600)
});
const out = `${r.stdout ?? ""}${r.stderr ?? ""}`;
process.stdout.write(out);
const ok = r.status === 0 && /^全部通過$/m.test(out) && !/^FAIL/m.test(out);
if (!ok) console.log(`FAIL  scripts/verify-fresh-install.sh exit ${r.status}${r.error ? ` (${r.error.message})` : ""}`);
process.exit(ok ? 0 : 1);

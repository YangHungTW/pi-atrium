// A lane for test/orphans.test.mjs: it leaves long processes behind the way a hung test would (a child node, a
// shell under it that ignores TERM, a sleep under that), says so once they run (a file in PIKIT_ORPHAN_READY,
// named after this lane's pid, holding the run's PIKIT_TEST_TMP: the run.sh work folder it is in), then waits.
// The file is written under another name and renamed, so it is never seen half written.
import { spawn } from "node:child_process";

const READY = `${process.env.PIKIT_ORPHAN_READY}/${process.pid}`;
const CHILD = `const sh = require("node:child_process").spawn("/bin/sh", ["-c", "trap '' TERM; sleep 300; :"], { stdio: "ignore" });
const fs = require("node:fs");
sh.on("spawn", () => (fs.writeFileSync(${JSON.stringify(`${READY}.part`)}, process.env.PIKIT_TEST_TMP), fs.renameSync(${JSON.stringify(`${READY}.part`)}, ${JSON.stringify(READY)})));
setTimeout(() => {}, 300000);`;
spawn(process.execPath, ["-e", CHILD], { stdio: "ignore" });
setTimeout(() => {}, 300_000);

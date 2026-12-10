// A lane for test/orphans.test.mjs: it leaves long processes behind the way a hung test would (a child node, a
// shell under it that ignores TERM, a sleep under that), says so once they run (a file in PIKIT_ORPHAN_READY),
// then waits.
import { spawn } from "node:child_process";

const READY = `${process.env.PIKIT_ORPHAN_READY}/${process.pid}`;
const CHILD = `const sh = require("node:child_process").spawn("/bin/sh", ["-c", "trap '' TERM; sleep 300; :"], { stdio: "ignore" });
sh.on("spawn", () => require("node:fs").writeFileSync(${JSON.stringify(READY)}, String(sh.pid)));
setTimeout(() => {}, 300000);`;
spawn(process.execPath, ["-e", CHILD], { stdio: "ignore" });
setTimeout(() => {}, 300_000);

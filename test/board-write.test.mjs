// Writing a requirement (extensions/lib/board-store.ts writeReq): under a lock, whole (a temporary file renamed
// into place), and refused when the file changed since the copy being written was read (BoardConflict), so two
// writers (the owner and the dispatcher, a watcher and a tool) never drop each other's change unseen.
import "./no-real-remote.mjs"; // first: git and pi sessions kept to the test folders and local remotes
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const TMP = process.env.PIKIT_TEST_TMP ?? mkdtempSync(join(tmpdir(), "pi-atrium-board-write-"));
const T = `${TMP}/board-write`;
rmSync(T, { recursive: true, force: true });
mkdirSync(T, { recursive: true });
for (const k of Object.keys(process.env)) if (k.startsWith("PI_ATRIUM_") || k === "HC_TERMINAL_ID") delete process.env[k];
Object.assign(process.env, { PI_ATRIUM_DATA: `${T}/data`, PI_ATRIUM_CONFIG: `${T}/atrium.json`, PI_ATRIUM_ROLE: "owner" });

const { BoardConflict, listReqs, readReq, writeReq } = await import("../extensions/lib/board-store.ts");
const { BOARD_DIR } = await import("../extensions/lib/common.ts");

let failures = 0;
function check(name, cond, extra = "") {
	if (!cond) failures++;
	console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : `  ${extra}`}`);
}
const show = (x) => JSON.stringify(x);
const AT = "2026-12-18T10:00:00.000Z";
const req = (id, over = {}) => ({ id, project: "shop", projectPath: "/p/shop", title: `T ${id}`, status: "implementing", branch: `req/${id}`, created: AT, updated: AT, prs: {}, verified: {}, history: [], ...over });
const file = (id) => join(BOARD_DIR, "shop", `${id}.json`);

// 1. revisions -----------------------------------------------------------------------------------
const fresh = req("a");
writeReq(fresh);
check("a new requirement is written as revision 1, and the object knows it", readReq("shop", "a").rev === 1 && fresh.rev === 1, show(readReq("shop", "a")));
fresh.title = "again";
writeReq(fresh);
check("the same object written again: revision 2", readReq("shop", "a").rev === 2 && readReq("shop", "a").title === "again");

// 2. a stale copy is refused, and what the other writer wrote stays --------------------------------
const owner = readReq("shop", "a");
const dispatcher = readReq("shop", "a");
dispatcher.plan = { approvedAt: AT, by: "person" };
writeReq(dispatcher);
owner.title = "owner's title";
let err;
try {
	writeReq(owner);
} catch (e) {
	err = e;
}
check("the owner's copy was read before the dispatcher wrote: refused with BoardConflict", err instanceof BoardConflict && err.read === 3 - 1 && err.now === 3, show({ err: String(err), read: err?.read, now: err?.now }));
check("…the message tells the agent to read again and redo it", /重新讀取需求/.test(err?.message ?? ""));
const now = readReq("shop", "a");
check("…nothing of the stale copy was written: the dispatcher's plan stays, the title is not the owner's", now.plan?.by === "person" && now.title === "again" && now.rev === 3, show(now));
const again = readReq("shop", "a");
again.title = "owner's title";
writeReq(again);
check("read again and redone: written, both changes there", readReq("shop", "a").title === "owner's title" && readReq("shop", "a").plan?.by === "person");

// 3. an object that was never read (no rev at all) is written as is: a new requirement, or one put together whole --
const whole = req("a", { title: "put together whole" });
writeReq(whole);
check("an object with no rev over an existing file: written (it was never read, so there is no copy to be stale)", readReq("shop", "a").title === "put together whole" && readReq("shop", "a").rev === 5 && whole.rev === 5, show(readReq("shop", "a")));
check("readReq always gives a rev, so whatever is read is checked", readReq("shop", "a").rev !== undefined);

// 4. files from before rev: revision 0 -----------------------------------------------------------
writeFileSync(file("old"), JSON.stringify(req("old")));
const old = readReq("shop", "old");
old.title = "moved on";
writeReq(old);
check("a file without rev (written before it) is read as 0 and written as 1", old.rev === 1 && readReq("shop", "old").rev === 1 && readReq("shop", "old").title === "moved on");

// 5. the lock: whole files, nothing left behind, a dead owner's lock taken over --------------------
check("no lock or temporary file left in the board folder", readdirSync(join(BOARD_DIR, "shop")).every((f) => f.endsWith(".json")), show(readdirSync(join(BOARD_DIR, "shop"))));
check("listReqs still lists exactly the requirements", listReqs("shop").map((r) => r.id).sort().join(",") === "a,old");
writeFileSync(`${file("a")}.lock`, "");
const past = new Date(Date.now() - 60_000);
utimesSync(`${file("a")}.lock`, past, past);
const r5 = readReq("shop", "a");
r5.title = "after a dead lock";
writeReq(r5);
check("a lock left over a minute ago by a process that died is taken over", readReq("shop", "a").title === "after a dead lock" && !existsSync(`${file("a")}.lock`));

// 6. several processes at once: every write either lands or is refused, none is lost unseen ---------
// Each child reads, waits a moment, adds its own history line and writes; on BoardConflict it reads again
// and retries. Without the check, the last writer would drop the others' lines.
writeReq(req("race"));
const N = 6;
const child = `
	const { BoardConflict, readReq, writeReq } = await import(${JSON.stringify(new URL("../extensions/lib/board-store.ts", import.meta.url).href)});
	const me = process.argv[1];
	for (let tries = 0; tries < 200; tries++) {
		const r = readReq("shop", "race");
		await new Promise((ok) => setTimeout(ok, Math.random() * 15));
		r.history.push({ ts: new Date().toISOString(), status: r.status, note: me, by: "owner" });
		try { writeReq(r); process.exit(0); } catch (e) { if (!(e instanceof BoardConflict)) { console.error(e); process.exit(2); } }
	}
	process.exit(3);
`;
const codes = await Promise.all(
	Array.from({ length: N }, (_, i) =>
		new Promise((ok) => {
			const p = spawn(process.execPath, ["--experimental-strip-types", "--no-warnings", "--input-type=module", "-e", child, `w${i}`], { env: process.env, stdio: ["ignore", "ignore", "inherit"] });
			p.on("exit", (code) => ok(code));
		}),
	),
);
const race = readReq("shop", "race");
const notes = race.history.map((h) => h.note).sort();
check(`${N} processes each add a line at once: all exit 0`, codes.every((c) => c === 0), show(codes));
check("…every line is on the board, none lost", notes.join(",") === Array.from({ length: N }, (_, i) => `w${i}`).sort().join(","), show(notes));
check("…and the revision counts every write", race.rev === N + 1, show(race.rev));
check("…the file parses (never half written)", (() => { try { JSON.parse(readFileSync(file("race"), "utf8")); return true; } catch { return false; } })());

console.log(failures ? `\n${failures} FAILED` : "\nall passed");
process.exit(failures ? 1 : 0);

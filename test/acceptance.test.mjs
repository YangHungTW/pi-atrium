// Acceptance (lib/acceptance.ts): what verify_report accepts, what it records, when open_pr may go ahead,
// the project setting, VERIFY.md and the PR footer. The watch's verifier-gone is in test/watchdog.test.mjs.
import "./no-real-remote.mjs";
const A = await import("../extensions/lib/acceptance.ts");

let failures = 0;
function check(name, cond, extra = "") {
	if (!cond) failures++;
	console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : `  ${extra}`}`);
}
const show = (x) => JSON.stringify(x);

const done = ["能加入商品", "能移除商品", "空購物車顯示提示"];
const item = (n, pass = true, evidence = [`curl -s localhost:3000/cart → 200，內容有第 ${n} 條`]) => ({ done: n, pass, how: `第 ${n} 條：實際操作`, evidence });
const all = (pass = true) => [item(1, pass), item(2), item(3)];

// 1. what a report must hold ---------------------------------------------------------------------
check("report: every item passing with evidence is a pass", A.reportError(done, "pass", all()) === undefined);
check("report: verdict must be pass or fail", /pass 或 fail/.test(A.reportError(done, "ok", all()) ?? ""));
check("report: an item missing is refused, naming it", /第 3 條沒有驗收結果/.test(A.reportError(done, "pass", [item(1), item(2)]) ?? ""), A.reportError(done, "pass", [item(1), item(2)]));
check("report: an item twice is refused", /報了兩次/.test(A.reportError(done, "pass", [item(1), item(1), item(2), item(3)]) ?? ""));
check("report: a number out of range is refused", /編號 1 到 3/.test(A.reportError(done, "pass", [item(0), item(2), item(3)]) ?? "") && /編號 1 到 3/.test(A.reportError(done, "pass", [item(4), item(2), item(3)]) ?? ""));
check("report: a fraction is refused", /不對/.test(A.reportError(done, "pass", [{ ...item(1), done: 1.5 }, item(2), item(3)]) ?? ""));
check("report: pass without evidence is refused", /沒有證據/.test(A.reportError(done, "pass", [item(1, true, []), item(2), item(3)]) ?? ""));
check("report: blank evidence counts as none", /沒有證據/.test(A.reportError(done, "pass", [item(1, true, ["  "]), item(2), item(3)]) ?? ""));
check("report: an item needs how", /how/.test(A.reportError(done, "fail", [{ ...item(1, false), how: " " }, item(2), item(3)]) ?? ""));
check("report: a fail item may have no evidence (could not check)", A.reportError(done, "fail", [item(1, false, []), item(2), item(3)]) === undefined);
check("report: verdict pass with a failing item is refused", /有 1 條沒過/.test(A.reportError(done, "pass", all(false)) ?? ""));
check("report: verdict fail with every item passing is refused", /每一條都過了/.test(A.reportError(done, "fail", all()) ?? ""));
check("report: an empty definition of done has nothing to accept", /完成定義是空的/.test(A.reportError([], "pass", []) ?? ""));

// 2. recording ---------------------------------------------------------------------------------------
const req = () => ({ project: "shop", id: "20261214-cart", title: "購物車", branch: "req/20261214-cart", spec: { done } });
const C1 = "a".repeat(40);
const C2 = "b".repeat(40);
const r = req();
const f1 = A.recordAcceptance(r, { verdict: "fail", items: [item(3), item(1, false), item(2)], notes: "  加入時偶爾 500  " }, "2026-12-14T02:00:00.000Z", C1, "v1");
check("record: round 1, fail, items in order, notes trimmed", f1.round === 1 && f1.verdict === "fail" && show(f1.items.map((i) => i.done)) === "[1,2,3]" && f1.notes === "加入時偶爾 500" && r.acceptance === f1, show(f1));
check("record: a fail counts", r.acceptanceFails === 1);
A.recordAcceptance(r, { verdict: "fail", items: all(false) }, "2026-12-14T03:00:00.000Z", C1, "v1");
check("record: fails in a row add up, rounds too", r.acceptanceFails === 2 && r.acceptance.round === 2 && !("notes" in r.acceptance));
const p3 = A.recordAcceptance(r, { verdict: "pass", items: all() }, "2026-12-14T04:00:00.000Z", C2, "v1");
check("record: a pass resets the count", r.acceptanceFails === 0 && p3.round === 3 && p3.commit === C2);

// 3. what open_pr asks --------------------------------------------------------------------------------
check("gate: none yet", /還沒有驗收.*verifier_start/.test(A.notAccepted(req(), C1, true) ?? ""));
const failed = req();
A.recordAcceptance(failed, { verdict: "fail", items: all(false) }, "2026-12-14T02:00:00.000Z", C1, "v1");
check("gate: a fail names the items", /沒過.*第 1 條/.test(A.notAccepted(failed, C1, true) ?? ""), A.notAccepted(failed, C1, true));
check("gate: a pass at HEAD goes ahead", A.notAccepted(r, C2, true) === undefined);
check("gate: a pass at another commit does not", /程式改過了/.test(A.notAccepted(r, C1, true) ?? "") && (A.notAccepted(r, C1, true) ?? "").includes(C2.slice(0, 12)));
check("gate: no HEAD to compare (done without a PR): a pass is enough", A.notAccepted(r, undefined, true) === undefined);
check("gate: off asks nothing", A.notAccepted(req(), C1, false) === undefined);

// 4. the setting -----------------------------------------------------------------------------------------
check("setting: absent is required", show(A.parseVerifySetting(undefined)) === show({ setting: { required: true } }));
check("setting: required false", show(A.parseVerifySetting({ required: false })) === show({ setting: { required: false } }));
const app = A.parseVerifySetting({ app: { start: " bin/dev ", url: "http://localhost:3000" } });
check("setting: app, start trimmed, required by default", show(app) === show({ setting: { required: true, app: { start: "bin/dev", url: "http://localhost:3000" } } }), show(app));
check("setting: not an object", "error" in A.parseVerifySetting(true) && "error" in A.parseVerifySetting([]));
check("setting: unknown key", /不認得 skip/.test(A.parseVerifySetting({ skip: true }).error ?? ""));
check("setting: required not boolean", /true 或 false/.test(A.parseVerifySetting({ required: "no" }).error ?? ""));
check("setting: app needs start and an http url", "error" in A.parseVerifySetting({ app: { url: "http://x" } }) && "error" in A.parseVerifySetting({ app: { start: "x", url: "ftp://x" } }) && "error" in A.parseVerifySetting({ app: { start: "x", url: "http://x", port: 1 } }));
check("required: default true", A.acceptanceRequired(undefined, {}) === true);
check("required: project says false", A.acceptanceRequired({ required: false }, {}) === false);
check("required: the test switch turns it off", A.acceptanceRequired({ required: true }, { PIKIT_TEST_SKIP_VERIFY: "1" }) === false);
check("required: only exactly 1", A.acceptanceRequired(undefined, { PIKIT_TEST_SKIP_VERIFY: "true" }) === true);

// 5. what people read ------------------------------------------------------------------------------------
const md = A.renderVerifyMd(failed, failed.acceptance);
check("VERIFY.md: verdict, round, commit", md.includes("結論：沒過　第 1 輪　commit aaaaaaaaaaaa"), md);
check("VERIFY.md: each item with its text, how and evidence", md.includes("### FAIL 1. 能加入商品") && md.includes("- 怎麼驗：第 1 條：實際操作") && md.includes("  - curl -s localhost:3000/cart → 200"), md);
check("VERIFY.md: a fail tells the worker what to do", md.includes("## 給 worker"));
check("VERIFY.md: a pass does not", !A.renderVerifyMd(r, r.acceptance).includes("## 給 worker"));
const multi = A.renderVerifyMd(r, { ...r.acceptance, items: [{ done: 1, pass: true, how: "x", evidence: ["line 1\nline 2"] }] });
check("VERIFY.md: multi-line evidence stays in its bullet", multi.includes("  - line 1\n    line 2"), multi);
const foot = A.footerSection(r, true);
check("footer: verdict and items", foot.includes("### 驗收") && foot.includes("通過（第 3 輪，commit bbbbbbbbbbbb）") && foot.includes("✅ 第 2 條"), foot);
check("footer: nothing recorded, nothing said", A.footerSection(req(), true) === "");
check("footer: turned off is said", A.footerSection(req(), false).includes("關閉了驗收"));
const m1 = A.ownerMessage(failed, failed.acceptance, "/wt/.pi-task/VERIFY.md");
check("owner: a fail names the items and the next step", m1.includes("沒過，第 1 條") && m1.includes("worker_start") && m1.includes("/wt/.pi-task/VERIFY.md"), m1);
const third = req();
for (let i = 0; i < A.MAX_FAILS; i++) A.recordAcceptance(third, { verdict: "fail", items: all(false) }, "2026-12-14T05:00:00.000Z", C1, "v1");
check(`owner: after ${A.MAX_FAILS} fails in a row, ask the person`, A.ownerMessage(third, third.acceptance, "x").includes("status=blocked"));
check("owner: a pass", A.ownerMessage(r, r.acceptance, "x").includes("通過（3 條"));

process.exit(failures ? 1 : 0);

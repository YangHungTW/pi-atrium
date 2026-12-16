// test/sandbox.test.mjs, part "rules": each rule of the profile left out, the hub rule's (with no-report). Its own process, so test/run.sh runs it beside the others.
process.env.PIKIT_SANDBOX_PART = "rules";
import "./no-real-remote.mjs";
await import("./sandbox.test.mjs");

// test/sandbox.test.mjs, part "rest": everyday work inside, the answers' sources, the launcher. Its own process, so test/run.sh runs it beside the others.
process.env.PIKIT_SANDBOX_PART = "rest";
await import("./sandbox.test.mjs");

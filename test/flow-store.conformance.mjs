// Run by test/flow-store.test.mjs through node:test's run(): provenflow's storeConformance against the
// file store, each test in its own directory under FLOW_STORE_DIR.
import { storeConformance } from "../packages/provenflow/testkit/conformance.ts";
import { FileStore } from "../extensions/lib/flow-store.ts";

const DIR = process.env.FLOW_STORE_DIR;
if (!DIR) throw new Error("FLOW_STORE_DIR is not set: run test/flow-store.test.mjs");
let n = 0;
storeConformance(() => new FileStore(`${DIR}/conformance-${++n}`), "FileStore");

// MemoryStore against the conformance tests every store must pass.
import { MemoryStore } from "../src/index.ts";
import { storeConformance } from "../testkit/conformance.ts";

storeConformance(() => new MemoryStore(), "MemoryStore");

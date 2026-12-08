/**
 * The requirement flow of pi-atrium, moved into the core as it was (provenflow S1): stages and their
 * order, what a board write means as events, what waits for the person, and the engine view.
 * The host keeps reading and writing files, the clock, asking the person and the words (messages.ts).
 * Exported from the package entry as `flow` (index.ts), so these names never meet the step() types.
 */
export * from "./board.ts";
export * from "./events.ts";
export * from "./messages.ts";
export * from "./requirement.ts";
export * from "./stages.ts";
export * from "./text.ts";
export * from "./view.ts";

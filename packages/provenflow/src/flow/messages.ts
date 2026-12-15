/**
 * What the flow says to people, as codes with their values. The core holds no text for people:
 * each host words a message in its own language (pi-atrium: extensions/lib/flow-text.ts) and hands
 * that wording back as a `Say` where a stored or shown string is needed (a stage's name on the board,
 * a status label, an attention detail).
 */
import type { BlockedOn, Status } from "./requirement.ts";
import type { StageType } from "./stages.ts";

/** A stage's name: its own label, else from its type and settings. */
export type StageNameMessage =
	| { code: "stage.label"; label: string }
	| { code: "stage.pr"; name: string }
	| { code: "stage.verify"; env: string }
	| { code: "stage.wait"; pr: string }
	| { code: "stage.hook"; run: string }
	/** approve, implement and gate: named after their type */
	| { code: "stage.type"; type: StageType };

/** Why a written flow is refused. `at` is the stage's position, from 1. */
export type FlowErrorMessage =
	/** a preset name ("acme") instead of a list of stages: not supported yet */
	| { code: "flow.preset"; preset: string }
	| { code: "flow.empty" }
	| { code: "flow.not_object"; at: number }
	| { code: "flow.bad_type"; at: number; type: string; allowed: readonly StageType[] }
	| { code: "flow.unknown_fields"; at: number; type: StageType; fields: string[]; allowed: string[] }
	| { code: "flow.pr_base"; at: number }
	| { code: "flow.env_repeated"; at: number; name: string }
	/** maxLines, maxFiles or timeoutSec */
	| { code: "flow.not_positive"; at: number; field: string }
	| { code: "flow.verify_env"; at: number }
	| { code: "flow.wait_for"; at: number }
	| { code: "flow.wait_pr"; at: number }
	| { code: "flow.hook_run"; at: number }
	| { code: "flow.bad_id"; at: number; id: string }
	| { code: "flow.id_repeated"; at: number; id: string };

/** Why a stage cannot run yet: the first earlier stage not done (for the agent). */
export type BlockedMessage =
	| { code: "blocked.verify"; env: string }
	| { code: "blocked.approve"; stage: StageNameMessage }
	| { code: "blocked.pr"; name: string }
	| { code: "blocked.stage"; stage: StageNameMessage; id: string };

export type FlowMessage =
	| StageNameMessage
	| FlowErrorMessage
	| BlockedMessage
	/** a requirement status, as the engine's statusLabel */
	| { code: "status"; status: Status }
	/** the label of a blocked requirement that has a reason */
	| ({ code: "status.blocked" } & BlockedOn)
	/** attention / on-hold detail of a blocked requirement whose reason is not a plain decision; note: its last note */
	| ({ code: "attention.blocked"; note: string } & BlockedOn)
	/** attention detail: the PRs that wait for verification */
	| { code: "attention.verify"; prs: { env: string; url: string }[] }
	/** attention detail: an experiment past its kill date */
	| { code: "attention.overdue"; days: number; metric: string };

export type FlowMessageCode = FlowMessage["code"];

/** The host's wording of a message. */
export type Say = (m: FlowMessage) => string;

// A record, so a code added to FlowMessage and left out here fails the type check.
const CODES: Record<FlowMessageCode, true> = {
	"stage.label": true,
	"stage.pr": true,
	"stage.verify": true,
	"stage.wait": true,
	"stage.hook": true,
	"stage.type": true,
	"flow.preset": true,
	"flow.empty": true,
	"flow.not_object": true,
	"flow.bad_type": true,
	"flow.unknown_fields": true,
	"flow.pr_base": true,
	"flow.env_repeated": true,
	"flow.not_positive": true,
	"flow.verify_env": true,
	"flow.wait_for": true,
	"flow.wait_pr": true,
	"flow.hook_run": true,
	"flow.bad_id": true,
	"flow.id_repeated": true,
	"blocked.verify": true,
	"blocked.approve": true,
	"blocked.pr": true,
	"blocked.stage": true,
	status: true,
	"status.blocked": true,
	"attention.blocked": true,
	"attention.verify": true,
	"attention.overdue": true,
};

/** Every message code, for hosts and tests that check their wording covers them all. */
export const FLOW_MESSAGE_CODES = Object.keys(CODES) as FlowMessageCode[];

/**
 * atrium's golden fixtures (atrium docs/flow-golden.md, test/fixtures/flow-golden/<scenario>.json)
 * as provenflow golden scenarios. No imports at run time, so a host can copy it with golden.ts.
 *
 * An atrium fixture is { scenario, sequence: rows }: a `do` row is a command the test gave, the `on`
 * rows after it are what changed until the next `do`. Converted: each `do` is one group (here, one
 * step with the command; the host's reports on the effects it causes are added once the core runs
 * plans), its `on` rows are that group's `changes`, compared as a multiset. Events, effects and
 * replies are not in atrium's fixtures, so the converted steps leave them unchecked.
 *
 * Time: atrium fixes the clock at 2026-01-01T00:00:00Z and moves it 10 s at each `do`.
 */
import type { Actor, FlowState } from "../src/types.ts";
import type { GoldenScenario, GoldenStep } from "./golden.ts";

/** Who is who in atrium's fixtures, as provenflow Actors. */
export const ATRIUM_ACTORS: Record<string, Actor> = {
	// the person: only the host may say so, after it has made sure at its door
	user: { kind: "person" },
	// the office's LLMs: Nadia leads (manager), Mika and Jun do the work; a check is done by a worker
	// who did not write it (atrium has no separate checker in these fixtures)
	Nadia: { kind: "agent", role: "manager", name: "Nadia", office: "main" },
	Mika: { kind: "agent", role: "worker", name: "Mika", office: "main" },
	Jun: { kind: "agent", role: "worker", name: "Jun", office: "main" },
	// the hub itself, and the parts of it that act on their own
	hub: { kind: "host", name: "hub" },
	"hub:verify": { kind: "host", name: "hub:verify" },
	"hub:gate": { kind: "host", name: "hub:gate" },
	"hub:pr": { kind: "host", name: "hub:pr" },
	"hub:restore": { kind: "host", name: "hub:restore" },
	"hub:auto-approve": { kind: "host", name: "hub:auto-approve" },
	routine: { kind: "host", name: "routine" },
};

/**
 * Each atrium `do` as a provenflow command type, the fields it carries, and who sends it when the
 * row has no `by` (follow_pr: the hub, looking at GitHub).
 */
export const ATRIUM_COMMANDS: Record<string, { type: string; fields: readonly string[]; by?: string }> = {
	submit_plan: { type: "plan.submit", fields: ["items", "gate"] },
	approve_plan: { type: "plan.approve", fields: [] },
	report_done: { type: "item.report", fields: ["item", "writes", "verdict"] },
	retry_item: { type: "item.retry", fields: ["item"] },
	revise: { type: "item.revise", fields: ["item"] },
	cancel_plan: { type: "plan.cancel", fields: [] },
	land: { type: "plan.land", fields: [] },
	open_pr: { type: "pr.open", fields: [] },
	follow_pr: { type: "pr.observed", fields: ["checks", "review"], by: "hub:pr" },
	merge_pr: { type: "pr.merge", fields: [] },
};

/** atrium's `on` rows and the fields each may carry besides on, from and to. */
export const ATRIUM_ROWS: Record<string, readonly string[]> = {
	plan: [],
	landed: [],
	item: ["item", "verdict"],
	verifyReworks: ["item"],
	reworks: ["item"],
	verify: ["item", "exit"],
	gate: ["exits"],
	history: ["what", "item"],
	conflicts: ["item"],
	land: ["result", "files", "checkoutUnchanged"],
	"pr.state": [],
	"pr.checks": [],
	"pr.review": [],
	"pr.fixes": [],
	"pr.stuck": [],
};

const T0 = Date.parse("2026-01-01T00:00:00.000Z");
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** An atrium fixture as a golden scenario. Throws, listing every problem, when its form is wrong. */
export function fromAtrium(fixture: unknown): GoldenScenario {
	const problems: string[] = [];
	if (!isObj(fixture) || typeof fixture.scenario !== "string" || !Array.isArray(fixture.sequence)) {
		throw new Error("atrium fixture: { scenario, sequence: [...] }");
	}
	const name = fixture.scenario;
	for (const k of Object.keys(fixture)) if (k !== "scenario" && k !== "sequence") problems.push(`unknown key ${k}`);
	const steps: GoldenStep[] = [];
	(fixture.sequence as unknown[]).forEach((row, i) => {
		const at = `sequence[${i}]`;
		if (!isObj(row)) return void problems.push(`${at}: an object`);
		if ((row.do === undefined) === (row.on === undefined)) return void problems.push(`${at}: exactly one of do and on`);
		if (row.do !== undefined) {
			const spec = typeof row.do === "string" && Object.hasOwn(ATRIUM_COMMANDS, row.do) ? ATRIUM_COMMANDS[row.do]! : undefined;
			if (!spec) return void problems.push(`${at}: unknown do ${JSON.stringify(row.do)}`);
			const by = row.by ?? spec.by;
			if (typeof by !== "string" || !Object.hasOwn(ATRIUM_ACTORS, by)) problems.push(`${at}: unknown by ${JSON.stringify(row.by)}`);
			const payload: Record<string, unknown> = {};
			for (const [k, v] of Object.entries(row)) {
				if (k === "do" || k === "by") continue;
				if (spec.fields.includes(k)) payload[k] = v;
				else problems.push(`${at}: ${row.do} has no field ${k}`);
			}
			const n = steps.length;
			steps.push({
				at: new Date(T0 + n * 10_000).toISOString(),
				group: `${n + 1}:${row.do}`,
				cmd: { type: spec.type, by: by as string, cmdId: `${name}-${n + 1}`, payload },
				changes: [],
			});
			return;
		}
		const allowed = typeof row.on === "string" && Object.hasOwn(ATRIUM_ROWS, row.on) ? ATRIUM_ROWS[row.on]! : undefined;
		if (!allowed) return void problems.push(`${at}: unknown on ${JSON.stringify(row.on)}`);
		for (const k of Object.keys(row)) if (!["on", "from", "to", ...allowed].includes(k)) problems.push(`${at}: ${row.on} has no field ${k}`);
		const last = steps.at(-1);
		if (!last) return void problems.push(`${at}: a change before the first do`);
		last.changes!.push(row);
	});
	if (!steps.length) problems.push("no do rows");
	if (problems.length) throw new Error(`atrium fixture ${name}:\n- ${problems.join("\n- ")}`);
	return {
		format: 2,
		name,
		description: `atrium docs/flow-golden.md, scenario ${name} (converted)`,
		actors: ATRIUM_ACTORS,
		steps,
	};
}

/** The command types atrium's fixtures need that the core does not handle yet (given its COMMAND_TYPES). */
export function missingCommands(known: readonly string[]): string[] {
	return [...new Set(Object.values(ATRIUM_COMMANDS).map((c) => c.type))].filter((t) => !known.includes(t));
}

/**
 * atrium's project(before, after), for what the core keeps so far: the rows atrium's recorder
 * writes when a plan changes (test/flow-golden.test.ts, stateOf and rowOf), as a projector for
 * runGolden. atrium's fixtures follow one plan, so the rows do not name it.
 *
 * - `plan`: the status, from null when the plan is new.
 * - `landed`: whether it went into the checkout (Plan.landed), from null when the plan is new.
 * - `land`: a land that did not go in, from the host's report (state.results): result, files and
 *   checkoutUnchanged as the host reported them in data; result defaults to the outcome.
 *
 * Items, verify, gate and pr.* rows come with the rules that keep them (S5).
 */
export function projectAtrium(before: FlowState, after: FlowState): Record<string, unknown>[] {
	const rows: Record<string, unknown>[] = [];
	for (const [id, p] of Object.entries(after.plans)) {
		const was = Object.hasOwn(before.plans, id) ? before.plans[id] : undefined;
		if (was?.status !== p.status) rows.push({ on: "plan", from: was?.status ?? null, to: p.status });
		const landed = Boolean(p.landed);
		const wasLanded = was ? Boolean(was.landed) : null;
		if (wasLanded !== landed) rows.push({ on: "landed", from: wasLanded, to: landed });
	}
	const known = new Set(before.results.map((r) => r.effectId));
	for (const r of after.results) {
		if (known.has(r.effectId) || r.kind !== "git.land" || r.outcome === "ok") continue;
		const row: Record<string, unknown> = { on: "land", result: typeof r.data?.result === "string" ? r.data.result : r.outcome };
		for (const k of ["files", "checkoutUnchanged"]) if (r.data && Object.hasOwn(r.data, k)) row[k] = r.data[k];
		rows.push(row);
	}
	return rows;
}

/**
 * pi-atrium settings: ~/.pi/atrium.json (PI_ATRIUM_CONFIG picks another file).
 *
 *   {
 *     "backpressure": { "maxAwaiting": null, "remindAt": 1 },   null: no limit on PRs waiting for you
 *     "prLimit": { "maxLines": 400, "maxFiles": 20, "countTests": false },   a PR's size limit for every project that sets none
 *                                                                (lib/project.ts); countTests false: test files are not counted
 *     "projectsRoot": "~/projects",                              a folder, or a list of folders
 *     "worktrees": null,                                         null: herdr's worktree folder
 *     "tasksRoot": "~/pi-tasks",
 *     "adminZones": [],                                          extra folders the admin may change
 *     "herdr": { "layout": null, "worktreeSpace": "click" },   worktreeSpace "auto": req_worktree opens a Herdr App space;
 *                                                                "click": not until the requirement is clicked in the Agents tree
 *     "watchdog": {                                              the dispatcher's watch on running requirements (lib/watchdog.ts)
 *       "stallMinutes": 120,         a requirement being worked on whose board has not changed this long is reported; null: off
 *       "goneMinutes": 10,           an owner or worker whose herdr terminal is gone this long after the last board change is reported
 *       "idleMinutes": 15            a requirement being worked on whose owner and agents all wait for input this long: the owner is
 *                                    told, the person after as long again; null: off
 *     },
 *     "load": { "maxPerCpu": null, "maxWaitMinutes": 5 },       worker_start, reviewer_start and verifier_start wait (at most maxWaitMinutes)
 *                                                                while the load average per CPU is above maxPerCpu; null: never wait
 *     "gate": {                                                  the test gate (lib/gate-core.ts)
 *       "reuseMinutes": 60           a full pass recorded for a requirement is used again, not run again, at the same commit
 *                                    with the same commands on a clean tree, for this long; null: always run
 *     },
 *     "owner": {                                                 the project owner's session (extensions/owner-context.ts)
 *       "compactAtTokens": 80000     once idle with more context than this, it compacts (the board and REQ.md keep the state);
 *                                    null: only pi's own compaction, when the context window is nearly full
 *       "interruptBudget": 3,        how often a small change may ask the person (permission and approval dialogs) before
 *                                    open_pr tells the owner to explain; null: no budget
 *       "simpleChangeLines": 200,    a change below this many lines (as the PR limit counts) is small; null: none is
 *       "preflight": true,           before a requirement's first worker starts, run the project's preflight commands and
 *                                    its gate in the untouched worktree; a failure starts no worker (lib/gate-core.ts)
 *       "maxActive": 3               requirements one project works on at once (planning to verifying); req_update refuses
 *                                    to start another and says to queue it; null: no limit
 *     },
 *     "review": {                                                the reviewer (lib/review-policy.ts)
 *       "smallChangeLines": null     a number: reviewer_start starts no reviewer for a change of at most that many lines that
 *                                    touches no sensitive path and weakens no test (the verifier still checks it); null: always
 *     },
 *     "dispatcher": {                                            the dispatcher's session (extensions/owner-context.ts)
 *       "compactAtTokens": 60000     the same for the dispatcher (the board keeps the state); null: pi's own only
 *     },
 *     "confirm": {                                               how often the person is asked (lib/confirm-policy.ts)
 *       "gateCmdsWithPlan": true,    gate and check commands are approved with the plan; false: asked on first run
 *       "autoStagingPr": true,       a PR that is not the last (prod) one opens without asking once the plan is approved
 *       "doubleConfirm": "prod"      say it, then press it, only on the step into prod; "all": on every approve / verify
 *     },
 *     "shellEnv": {                                              what the bash tool's and `!` commands get (lib/shell-env.ts)
 *       "allow": []                  more variables (a name, or a prefix ending in *) on top of the built-in list;
 *                                    a name with KEY, TOKEN, SECRET, PASSWORD, CREDENTIAL or AUTH in it, or AWS_*, is refused
 *     },
 *     "sandbox": {                                               engine mode's sandbox (lib/sandbox.ts): only adds limits
 *       "hubPorts": [],              more TCP ports the agents never reach, on top of the hub's 4800 (atrium's ATRIUM_PORT)
 *       "denyRead": []               more folders they never read, e.g. atrium's hub folder (its own worktrees stay readable)
 *     },
 *     "allowCommands": [],                                       commands the permission gate does not ask about, in every
 *                                                                project (lib/allowlist.ts); install.sh adds a default list once
 *     "allowWrite": []                                           folders the write and edit tools change without asking, on top of
 *                                                                the session's folder and the temp folders (permission-gate.ts)
 *   }
 *
 * Order: an environment variable that is set (atrium.env exports them too) > this file > built-in default.
 * Every field is optional. An unknown field or a wrong type is an error, never silently ignored:
 * the whole file is then left out (a wrong environment variable: that variable only), and the
 * error is shown at session start.
 * allowCommands and allowWrite have no environment variable: atrium.env is read by the launchers and is not where a
 * list that skips the permission gate belongs; they are set in this file only.
 * Models and AWS stay in atrium.env, which the launchers (bash) read.
 * Where the data lives (PI_ATRIUM_DATA, or PI_ATRIUM_BOARD, _LEDGER, _STATE...), the role and engine mode
 * (PI_ATRIUM_ENGINE, PI_ATRIUM_ADMIN, PI_ATRIUM_MANAGER) stay environment-only: they are set by the
 * launchers, atrium and the tests, not in this file.
 * With PI_ATRIUM_DATA (one office's data root) this file defaults to <PI_ATRIUM_DATA>/atrium.json and
 * tasksRoot to <PI_ATRIUM_DATA>/tasks.
 */
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { isEnvName, refusedName } from "./shell-env.ts";

export interface AtriumConfig {
	/** The PR size limit of a project whose settings give none (lib/project.ts; a project's own prLimit comes first). */
	prLimit: {
		maxLines: number;
		maxFiles: number;
		/** false: test files (lib/test-changes.ts isTestPath) count neither as lines nor as files. */
		countTests: boolean;
	};
	backpressure: {
		/** PRs that may wait for the person's verification before new ones stop. null: no limit. */
		maxAwaiting: number | null;
		/** Remind the person of the waiting count once it reaches this. */
		remindAt: number;
	};
	projectsRoot: string[];
	/** null: herdr's worktree folder (herdr-app settings). */
	worktrees: string | null;
	tasksRoot: string;
	adminZones: string[];
	herdr: {
		/** Herdr App layout to show when the dispatcher starts. null: leave the window as it is. */
		layout: string | null;
		/** "click": req_worktree opens no space (the atrium layout's Agents tree opens it on a click); "auto": it opens one. */
		worktreeSpace: WorktreeSpace;
	};
	/** The dispatcher's watch on requirements being worked on (lib/watchdog.ts). */
	watchdog: {
		/** Minutes without a board change before a requirement being worked on is reported as stalled. null: never. */
		stallMinutes: number | null;
		/** Minutes after the last board change before a gone owner or worker terminal is reported. */
		goneMinutes: number;
		/** Minutes the owner and every agent of a requirement being worked on all wait for input before the owner is told. null: never. */
		idleMinutes: number | null;
	};
	/** Waiting for the machine before an agent is started (lib/load.ts). */
	load: {
		/** The 1-minute load average per CPU above which worker_start, reviewer_start and verifier_start wait. null: never wait. */
		maxPerCpu: number | null;
		/** The longest such a wait; after it the agent is started anyway. */
		maxWaitMinutes: number;
	};
	/** The test gate (lib/gate-core.ts). */
	gate: {
		/** Minutes a requirement's recorded full pass may stand in for a run (same commit, commands, clean tree). null: never. */
		reuseMinutes: number | null;
	};
	/** The project owner's session (extensions/owner-context.ts). */
	owner: {
		/** Context tokens above which an idle owner compacts. null: never early (pi's own compaction only). */
		compactAtTokens: number | null;
		/** Requirements of one project in planning, plan_review, implementing or verifying at once. null: no limit. */
		maxActive: number | null;
		/** Run the preflight before a requirement's first worker starts (lib/gate-core.ts runPreflight). */
		preflight: boolean;
		/** How often a small change may interrupt the person before the owner must explain (lib/friction.ts). null: no budget. */
		interruptBudget: number | null;
		/** A change below this many lines is small. null: none is. */
		simpleChangeLines: number | null;
	};
	/** The reviewer (lib/review-policy.ts). */
	review: {
		/** Changed lines up to which a change without sensitive paths or weakened tests gets no reviewer. null: every change gets one. */
		smallChangeLines: number | null;
	};
	/** The dispatcher's session (extensions/owner-context.ts). */
	dispatcher: {
		/** Context tokens above which an idle dispatcher compacts. null: never early (pi's own compaction only). */
		compactAtTokens: number | null;
	};
	/** Fewer confirms; each setting at its old value (false, false, "all") behaves as before. */
	confirm: {
		/** Approving a plan also approves its gate and check commands (their hash); a change asks again. */
		gateCmdsWithPlan: boolean;
		/** Once the plan is approved, a PR before the last (prod) one opens without asking. */
		autoStagingPr: boolean;
		/** Where approve and verify still pop a dialog after the person said it: only into prod, or everywhere. */
		doubleConfirm: DoubleConfirm;
	};
	/** What the bash tool's and the person's `!` commands get from pi's environment (lib/shell-env.ts). */
	shellEnv: {
		/** Variables (a name, or a prefix ending in *) let through on top of the built-in list. */
		allow: string[];
	};
	/** Engine mode's sandbox (lib/sandbox.ts). Both only add limits: 4800 and the built-in secrets stay. */
	sandbox: {
		/** TCP ports the sandbox never connects to, on top of 4800. */
		hubPorts: number[];
		/** Folders the sandbox never reads (atrium's hub folder). */
		denyRead: string[];
	};
	/**
	 * Commands the permission gate does not ask about, in every project (lib/allowlist.ts): same matching as a
	 * project's allowCommands, never for its NEVER_ALLOWED rules or secrets. File only, no environment variable.
	 */
	allowCommands: string[];
	/**
	 * Folders (absolute, resolved) the write and edit tools change without the outside-the-project ask. Only that ask:
	 * pi-atrium's own files, the board, memory, secrets and a requirement's main checkout stay as they are.
	 * Not "/" nor the home folder itself. File only, no environment variable.
	 */
	allowWrite: string[];
}

export const WORKTREE_SPACE = ["click", "auto"] as const;
export type WorktreeSpace = (typeof WORKTREE_SPACE)[number];

export const DOUBLE_CONFIRM = ["prod", "all"] as const;
export type DoubleConfirm = (typeof DOUBLE_CONFIRM)[number];

export interface LoadedConfig {
	config: AtriumConfig;
	/** The file that was read (it may not exist). */
	file: string;
	/** Set when the file (left out whole) or an environment variable (left out alone) is wrong. */
	error?: string;
}

/** Environment variables that override a field, by field path. */
export const ENV_VARS = {
	"prLimit.maxLines": "PI_ATRIUM_PR_MAX_LINES",
	"prLimit.maxFiles": "PI_ATRIUM_PR_MAX_FILES",
	"prLimit.countTests": "PI_ATRIUM_PR_COUNT_TESTS",
	"backpressure.maxAwaiting": "PI_ATRIUM_MAX_AWAITING",
	"backpressure.remindAt": "PI_ATRIUM_REMIND_AT",
	projectsRoot: "PI_ATRIUM_PROJECTS_ROOT",
	worktrees: "PI_ATRIUM_WORKTREES",
	tasksRoot: "PI_ATRIUM_TASKS_ROOT",
	adminZones: "PI_ATRIUM_ADMIN_ZONES",
	"herdr.layout": "PI_ATRIUM_HERDR_LAYOUT",
	"herdr.worktreeSpace": "PI_ATRIUM_HERDR_WORKTREE_SPACE",
	"watchdog.stallMinutes": "PI_ATRIUM_STALL_MINUTES",
	"watchdog.goneMinutes": "PI_ATRIUM_GONE_MINUTES",
	"watchdog.idleMinutes": "PI_ATRIUM_IDLE_MINUTES",
	"load.maxPerCpu": "PI_ATRIUM_LOAD_MAX_PER_CPU",
	"load.maxWaitMinutes": "PI_ATRIUM_LOAD_MAX_WAIT_MINUTES",
	"gate.reuseMinutes": "PI_ATRIUM_GATE_REUSE_MINUTES",
	"owner.compactAtTokens": "PI_ATRIUM_OWNER_COMPACT_TOKENS",
	"owner.maxActive": "PI_ATRIUM_MAX_ACTIVE",
	"owner.preflight": "PI_ATRIUM_PREFLIGHT",
	"owner.interruptBudget": "PI_ATRIUM_INTERRUPT_BUDGET",
	"owner.simpleChangeLines": "PI_ATRIUM_SIMPLE_CHANGE_LINES",
	"dispatcher.compactAtTokens": "PI_ATRIUM_DISPATCHER_COMPACT_TOKENS",
	"review.smallChangeLines": "PI_ATRIUM_REVIEW_SMALL_CHANGE_LINES",
	"confirm.gateCmdsWithPlan": "PI_ATRIUM_GATE_CMDS_WITH_PLAN",
	"confirm.autoStagingPr": "PI_ATRIUM_AUTO_STAGING_PR",
	"confirm.doubleConfirm": "PI_ATRIUM_DOUBLE_CONFIRM",
	"shellEnv.allow": "PI_ATRIUM_SHELL_ENV_ALLOW",
	"sandbox.hubPorts": "PI_ATRIUM_SANDBOX_HUB_PORTS",
	"sandbox.denyRead": "PI_ATRIUM_SANDBOX_DENY_READ",
} as const;

type Env = Record<string, string | undefined>;

/**
 * One office's data root (PI_ATRIUM_DATA): state, board, ledger, memory, tasks, impossible.json,
 * atrium.json and pi's sessions all live under it. undefined: not set, everything under ~/.pi as before.
 */
export function dataDir(env: Env = process.env): string | undefined {
	const v = env.PI_ATRIUM_DATA?.trim();
	return v ? resolve(expandHome(v)) : undefined;
}

/**
 * Where a piece of pi-atrium data lives: its own variable if set, else `name` under PI_ATRIUM_DATA,
 * else `home` (the place under ~ it always had).
 */
export function dataPath(own: string | undefined, name: string, home: string, env: Env = process.env): string {
	if (own) return expandHome(own);
	const data = dataDir(env);
	return data ? join(data, name) : home;
}

/**
 * Engine mode: atrium (or another front end) drives this office. Only PI_ATRIUM_ENGINE=1 in this process's
 * own environment turns it on; the launchers keep the value they were started with over atrium.env, which
 * an agent could edit (bin/pi-atrium-env.sh). It also means PI_ATRIUM_ADMIN=0 and PI_ATRIUM_MANAGER=0.
 */
export function engineMode(env: Env = process.env): boolean {
	return env.PI_ATRIUM_ENGINE === "1";
}

/** Whether the admin (pi-admin, tasks of kind admin) may run: not in engine mode, not with PI_ATRIUM_ADMIN=0. */
export function adminEnabled(env: Env = process.env): boolean {
	return !engineMode(env) && env.PI_ATRIUM_ADMIN !== "0";
}

/** Whether the manager (the dispatcher, pi-dispatcher) may run: not in engine mode, not with PI_ATRIUM_MANAGER=0. */
export function managerEnabled(env: Env = process.env): boolean {
	return !engineMode(env) && env.PI_ATRIUM_MANAGER !== "0";
}

/**
 * Where the engine keeps the hashes of its pairing tokens (S4b b3): <PI_ATRIUM_DATA>/engine-auth, else
 * ~/.pi/engine-auth. No agent reads, writes or deletes it, approval or not (lib/rules.ts, permission-gate).
 */
export function engineAuthDir(env: Env = process.env): string {
	return resolve(dataPath(undefined, "engine-auth", join(homedir(), ".pi", "engine-auth"), env));
}

/**
 * Where the engine records the source of each answer it gives (answer, decide): <PI_ATRIUM_DATA>/engine-decisions,
 * else ~/.pi/engine-decisions. Written only by bin/pi-atrium, outside the sandbox; inside it, read only
 * (lib/sandbox.ts). lib/engine-decisions.ts.
 */
export function engineDecisionsDir(env: Env = process.env): string {
	return resolve(dataPath(undefined, "engine-decisions", join(homedir(), ".pi", "engine-decisions"), env));
}

export function configFile(env: Env = process.env): string {
	return dataPath(env.PI_ATRIUM_CONFIG, "atrium.json", join(homedir(), ".pi", "atrium.json"), env);
}

export function defaults(env: Env = process.env): AtriumConfig {
	return {
		prLimit: { maxLines: 400, maxFiles: 20, countTests: false },
		backpressure: { maxAwaiting: null, remindAt: 1 },
		projectsRoot: [join(homedir(), "projects")],
		worktrees: null,
		tasksRoot: dataPath(undefined, "tasks", join(homedir(), "pi-tasks"), env),
		adminZones: [],
		herdr: { layout: null, worktreeSpace: "click" },
		watchdog: { stallMinutes: 120, goneMinutes: 10, idleMinutes: 15 },
		load: { maxPerCpu: null, maxWaitMinutes: 5 },
		gate: { reuseMinutes: 60 },
		owner: { compactAtTokens: 80_000, maxActive: 3, preflight: true, interruptBudget: 3, simpleChangeLines: 200 },
		dispatcher: { compactAtTokens: 60_000 },
		review: { smallChangeLines: null },
		confirm: { gateCmdsWithPlan: true, autoStagingPr: true, doubleConfirm: "prod" },
		shellEnv: { allow: [] },
		sandbox: { hubPorts: [], denyRead: [] },
		allowCommands: [],
		allowWrite: [],
	};
}

/** Read the settings. Never throws: errors come back in `error`. */
export function loadConfig(env: Env = process.env): LoadedConfig {
	const file = configFile(env);
	const config = defaults(env);
	const errors: string[] = [];

	let raw: string | undefined;
	try {
		raw = readFileSync(file, "utf8");
	} catch (e) {
		if ((e as NodeJS.ErrnoException).code !== "ENOENT") errors.push(`讀不到設定檔 ${file}：${(e as Error).message}`);
	}
	if (raw !== undefined) {
		let parsed: unknown;
		try {
			parsed = JSON.parse(raw);
		} catch (e) {
			errors.push(`設定檔 ${file} 不是合法的 JSON：${(e as Error).message}`);
		}
		if (parsed !== undefined) {
			const fromFile = parseFile(parsed);
			if ("error" in fromFile) errors.push(`設定檔 ${file}：${fromFile.error}`);
			else apply(config, fromFile);
		}
	}

	const fromEnv = parseEnv(env);
	errors.push(...fromEnv.errors);
	apply(config, fromEnv.fields);

	return { config, file, ...(errors.length ? { error: errors.join("\n") } : {}) };
}

/** Current settings (read on every call, so a changed file applies without a restart). */
export function config(): AtriumConfig {
	return loadConfig().config;
}

// --- parsing ---------------------------------------------------------------------

type Fields = {
	maxAwaiting?: number | null;
	remindAt?: number;
	projectsRoot?: string[];
	worktrees?: string | null;
	tasksRoot?: string;
	adminZones?: string[];
	layout?: string | null;
	worktreeSpace?: WorktreeSpace;
	stallMinutes?: number | null;
	goneMinutes?: number;
	idleMinutes?: number | null;
	maxPerCpu?: number | null;
	maxWaitMinutes?: number;
	reuseMinutes?: number | null;
	compactAtTokens?: number | null;
	dispatcherCompactAtTokens?: number | null;
	smallChangeLines?: number | null;
	maxActive?: number | null;
	interruptBudget?: number | null;
	simpleChangeLines?: number | null;
	ownerPreflight?: boolean;
	prMaxLines?: number;
	prMaxFiles?: number;
	prCountTests?: boolean;
	gateCmdsWithPlan?: boolean;
	autoStagingPr?: boolean;
	doubleConfirm?: DoubleConfirm;
	shellAllow?: string[];
	hubPorts?: number[];
	denyRead?: string[];
	allowCommands?: string[];
	allowWrite?: string[];
};

const FIELDS: Record<string, readonly string[]> = {
	"": ["prLimit", "backpressure", "projectsRoot", "worktrees", "tasksRoot", "adminZones", "herdr", "watchdog", "load", "gate", "owner", "dispatcher", "review", "confirm", "shellEnv", "sandbox", "allowCommands", "allowWrite"],
	prLimit: ["maxLines", "maxFiles", "countTests"],
	backpressure: ["maxAwaiting", "remindAt"],
	herdr: ["layout", "worktreeSpace"],
	watchdog: ["stallMinutes", "goneMinutes", "idleMinutes"],
	load: ["maxPerCpu", "maxWaitMinutes"],
	gate: ["reuseMinutes"],
	owner: ["compactAtTokens", "maxActive", "preflight", "interruptBudget", "simpleChangeLines"],
	dispatcher: ["compactAtTokens"],
	review: ["smallChangeLines"],
	confirm: ["gateCmdsWithPlan", "autoStagingPr", "doubleConfirm"],
	shellEnv: ["allow"],
	sandbox: ["hubPorts", "denyRead"],
};

function isObject(v: unknown): v is Record<string, unknown> {
	return !!v && typeof v === "object" && !Array.isArray(v);
}

function unknownFields(o: Record<string, unknown>, at: string): string | undefined {
	const allowed = FIELDS[at]!;
	const extra = Object.keys(o).filter((k) => !allowed.includes(k));
	if (!extra.length) return undefined;
	return `${at ? `${at} ` : ""}不認得這些欄位：${extra.join("、")}。可用：${allowed.join("、")}`;
}

function parseFile(raw: unknown): Fields | { error: string } {
	if (!isObject(raw)) return { error: "最外層要是一個 JSON 物件" };
	const bad = unknownFields(raw, "");
	if (bad) return { error: bad };
	const out: Fields = {};

	if (raw.prLimit !== undefined) {
		const l = raw.prLimit;
		if (!isObject(l)) return { error: 'prLimit 要是物件，例如 { "maxLines": 400, "maxFiles": 20, "countTests": false }' };
		const bad0 = unknownFields(l, "prLimit");
		if (bad0) return { error: bad0 };
		for (const [k, to] of [["maxLines", "prMaxLines"], ["maxFiles", "prMaxFiles"]] as const) {
			if (l[k] === undefined) continue;
			if (!positiveInt(l[k])) return { error: `prLimit.${k} 要是正整數` };
			out[to] = l[k] as number;
		}
		if (l.countTests !== undefined) {
			if (typeof l.countTests !== "boolean") return { error: "prLimit.countTests 要是 true 或 false" };
			out.prCountTests = l.countTests;
		}
	}
	if (raw.backpressure !== undefined) {
		const b = raw.backpressure;
		if (!isObject(b)) return { error: "backpressure 要是物件，例如 { \"maxAwaiting\": null, \"remindAt\": 1 }" };
		const bad2 = unknownFields(b, "backpressure");
		if (bad2) return { error: bad2 };
		if (b.maxAwaiting !== undefined) {
			if (b.maxAwaiting !== null && !positiveInt(b.maxAwaiting)) return { error: "backpressure.maxAwaiting 要是正整數，或 null（無上限）" };
			out.maxAwaiting = b.maxAwaiting as number | null;
		}
		if (b.remindAt !== undefined) {
			if (!positiveInt(b.remindAt)) return { error: "backpressure.remindAt 要是正整數" };
			out.remindAt = b.remindAt as number;
		}
	}
	if (raw.projectsRoot !== undefined) {
		const p = raw.projectsRoot;
		const list = typeof p === "string" ? [p] : Array.isArray(p) ? p : undefined;
		if (!list?.length || !list.every(isPath)) return { error: "projectsRoot 要是資料夾路徑（/ 或 ~/ 開頭），或路徑的陣列" };
		out.projectsRoot = list as string[];
	}
	if (raw.worktrees !== undefined) {
		if (raw.worktrees !== null && !isPath(raw.worktrees)) return { error: "worktrees 要是資料夾路徑（/ 或 ~/ 開頭），或 null（用 herdr 的 worktree 資料夾）" };
		out.worktrees = raw.worktrees as string | null;
	}
	if (raw.tasksRoot !== undefined) {
		if (!isPath(raw.tasksRoot)) return { error: "tasksRoot 要是資料夾路徑（/ 或 ~/ 開頭）" };
		out.tasksRoot = raw.tasksRoot;
	}
	if (raw.adminZones !== undefined) {
		if (!Array.isArray(raw.adminZones) || !raw.adminZones.every(isPath)) return { error: "adminZones 要是資料夾路徑（/ 或 ~/ 開頭）的陣列" };
		out.adminZones = raw.adminZones as string[];
	}
	if (raw.herdr !== undefined) {
		const h = raw.herdr;
		if (!isObject(h)) return { error: "herdr 要是物件，例如 { \"layout\": null }" };
		const bad2 = unknownFields(h, "herdr");
		if (bad2) return { error: bad2 };
		if (h.layout !== undefined) {
			if (h.layout !== null && !isLayoutName(h.layout)) return { error: "herdr.layout 要是 layout 名稱（英數、. _ -），或 null" };
			out.layout = h.layout as string | null;
		}
		if (h.worktreeSpace !== undefined) {
			if (!isWorktreeSpace(h.worktreeSpace)) return { error: `herdr.worktreeSpace 要是 ${WORKTREE_SPACE.map((v) => `"${v}"`).join(" 或 ")}` };
			out.worktreeSpace = h.worktreeSpace;
		}
	}
	if (raw.watchdog !== undefined) {
		const w = raw.watchdog;
		if (!isObject(w)) return { error: 'watchdog 要是物件，例如 { "stallMinutes": 120, "goneMinutes": 10 }' };
		const bad2 = unknownFields(w, "watchdog");
		if (bad2) return { error: bad2 };
		if (w.stallMinutes !== undefined) {
			if (w.stallMinutes !== null && !positiveInt(w.stallMinutes)) return { error: "watchdog.stallMinutes 要是正整數（分鐘），或 null（不檢查）" };
			out.stallMinutes = w.stallMinutes as number | null;
		}
		if (w.goneMinutes !== undefined) {
			if (!positiveInt(w.goneMinutes)) return { error: "watchdog.goneMinutes 要是正整數（分鐘）" };
			out.goneMinutes = w.goneMinutes as number;
		}
		if (w.idleMinutes !== undefined) {
			if (w.idleMinutes !== null && !positiveInt(w.idleMinutes)) return { error: "watchdog.idleMinutes 要是正整數（分鐘），或 null（不檢查）" };
			out.idleMinutes = w.idleMinutes as number | null;
		}
	}
	if (raw.load !== undefined) {
		const l = raw.load;
		if (!isObject(l)) return { error: 'load 要是物件，例如 { "maxPerCpu": 2, "maxWaitMinutes": 5 }' };
		const badL = unknownFields(l, "load");
		if (badL) return { error: badL };
		if (l.maxPerCpu !== undefined) {
			if (l.maxPerCpu !== null && !(typeof l.maxPerCpu === "number" && Number.isFinite(l.maxPerCpu) && l.maxPerCpu > 0)) return { error: "load.maxPerCpu 要是大於 0 的數字（每顆 CPU 的負載），或 null（不等）" };
			out.maxPerCpu = l.maxPerCpu as number | null;
		}
		if (l.maxWaitMinutes !== undefined) {
			if (!positiveInt(l.maxWaitMinutes)) return { error: "load.maxWaitMinutes 要是正整數（分鐘）" };
			out.maxWaitMinutes = l.maxWaitMinutes as number;
		}
	}
	if (raw.gate !== undefined) {
		const g = raw.gate;
		if (!isObject(g)) return { error: 'gate 要是物件，例如 { "reuseMinutes": 60 }' };
		const bad2 = unknownFields(g, "gate");
		if (bad2) return { error: bad2 };
		if (g.reuseMinutes !== undefined) {
			if (g.reuseMinutes !== null && !positiveInt(g.reuseMinutes)) return { error: "gate.reuseMinutes 要是正整數（分鐘），或 null（每次都重跑）" };
			out.reuseMinutes = g.reuseMinutes as number | null;
		}
	}
	if (raw.owner !== undefined) {
		const o = raw.owner;
		if (!isObject(o)) return { error: 'owner 要是物件，例如 { "compactAtTokens": 80000 }' };
		const bad2 = unknownFields(o, "owner");
		if (bad2) return { error: bad2 };
		if (o.compactAtTokens !== undefined) {
			if (o.compactAtTokens !== null && !positiveInt(o.compactAtTokens)) return { error: "owner.compactAtTokens 要是正整數（token 數），或 null（不提早 compact）" };
			out.compactAtTokens = o.compactAtTokens as number | null;
		}
		if (o.maxActive !== undefined) {
			if (o.maxActive !== null && !positiveInt(o.maxActive)) return { error: "owner.maxActive 要是正整數（同時進行的需求數），或 null（不限）" };
			out.maxActive = o.maxActive as number | null;
		}
		if (o.preflight !== undefined) {
			if (typeof o.preflight !== "boolean") return { error: "owner.preflight 要是 true 或 false" };
			out.ownerPreflight = o.preflight;
		}
		for (const k of ["interruptBudget", "simpleChangeLines"] as const) {
			if (o[k] === undefined) continue;
			if (o[k] !== null && !positiveInt(o[k])) return { error: `owner.${k} 要是正整數，或 null（不設）` };
			out[k] = o[k] as number | null;
		}
	}
	if (raw.dispatcher !== undefined) {
		const d = raw.dispatcher;
		if (!isObject(d)) return { error: 'dispatcher 要是物件，例如 { "compactAtTokens": 60000 }' };
		const bad3 = unknownFields(d, "dispatcher");
		if (bad3) return { error: bad3 };
		if (d.compactAtTokens !== undefined) {
			if (d.compactAtTokens !== null && !positiveInt(d.compactAtTokens)) return { error: "dispatcher.compactAtTokens 要是正整數（token 數），或 null（不提早 compact）" };
			out.dispatcherCompactAtTokens = d.compactAtTokens as number | null;
		}
	}
	if (raw.review !== undefined) {
		const v = raw.review;
		if (!isObject(v)) return { error: 'review 要是物件，例如 { "smallChangeLines": 30 }' };
		const bad4 = unknownFields(v, "review");
		if (bad4) return { error: bad4 };
		if (v.smallChangeLines !== undefined) {
			if (v.smallChangeLines !== null && !positiveInt(v.smallChangeLines)) return { error: "review.smallChangeLines 要是正整數（行數），或 null（每個變更都 review）" };
			out.smallChangeLines = v.smallChangeLines as number | null;
		}
	}
	if (raw.confirm !== undefined) {
		const c = raw.confirm;
		if (!isObject(c)) return { error: 'confirm 要是物件，例如 { "gateCmdsWithPlan": true, "autoStagingPr": true, "doubleConfirm": "prod" }' };
		const bad2 = unknownFields(c, "confirm");
		if (bad2) return { error: bad2 };
		for (const k of ["gateCmdsWithPlan", "autoStagingPr"] as const) {
			if (c[k] === undefined) continue;
			if (typeof c[k] !== "boolean") return { error: `confirm.${k} 要是 true 或 false` };
			out[k] = c[k];
		}
		if (c.doubleConfirm !== undefined) {
			if (!isDoubleConfirm(c.doubleConfirm)) return { error: `confirm.doubleConfirm 要是 ${DOUBLE_CONFIRM.map((v) => `"${v}"`).join(" 或 ")}` };
			out.doubleConfirm = c.doubleConfirm;
		}
	}
	if (raw.shellEnv !== undefined) {
		const e = raw.shellEnv;
		if (!isObject(e)) return { error: 'shellEnv 要是物件，例如 { "allow": ["MY_VAR", "MY_PREFIX_*"] }' };
		const bad2 = unknownFields(e, "shellEnv");
		if (bad2) return { error: bad2 };
		if (e.allow !== undefined) {
			const why = allowError(e.allow);
			if (why) return { error: `shellEnv.allow ${why}` };
			out.shellAllow = e.allow as string[];
		}
	}
	if (raw.sandbox !== undefined) {
		const b = raw.sandbox;
		if (!isObject(b)) return { error: 'sandbox 要是物件，例如 { "hubPorts": [4801], "denyRead": ["~/atrium/data"] }' };
		const bad2 = unknownFields(b, "sandbox");
		if (bad2) return { error: bad2 };
		if (b.hubPorts !== undefined) {
			if (!Array.isArray(b.hubPorts) || !b.hubPorts.every(isPort)) return { error: "sandbox.hubPorts 要是埠號（1 到 65535 的整數）的陣列" };
			out.hubPorts = b.hubPorts as number[];
		}
		if (b.denyRead !== undefined) {
			if (!Array.isArray(b.denyRead) || !b.denyRead.every(isPath)) return { error: "sandbox.denyRead 要是資料夾路徑（/ 或 ~/ 開頭）的陣列" };
			out.denyRead = b.denyRead as string[];
		}
	}
	if (raw.allowCommands !== undefined) {
		const a = raw.allowCommands;
		if (!Array.isArray(a) || !a.every((c) => typeof c === "string" && c.trim() !== "" && !/[\n\r]/.test(c)))
			return { error: 'allowCommands 要是指令字串的陣列（不能是空字串、不能換行），例如 ["rm -rf node_modules"]' };
		out.allowCommands = a as string[];
	}
	if (raw.allowWrite !== undefined) {
		const a = raw.allowWrite;
		if (!Array.isArray(a) || !a.every(isPath)) return { error: 'allowWrite 要是資料夾路徑（/ 或 ~/ 開頭）的陣列，例如 ["~/notes"]' };
		const whole = (a as string[]).find((x) => {
			const r = resolve(expandHome(x));
			return r === "/" || r === resolve(homedir());
		});
		if (whole !== undefined) return { error: `allowWrite 不能是 / 或整個家目錄（${whole}）：那等於關掉專案外的確認，請列出確切的資料夾` };
		out.allowWrite = a as string[];
	}
	return out;
}

/** Why a list for shellEnv.allow is refused, or undefined when it is fine. */
function allowError(v: unknown): string | undefined {
	if (!Array.isArray(v) || !v.every(isEnvName)) return '要是環境變數名稱的陣列（英數和 _，結尾可以加 * 表示開頭相符），例如 ["MY_VAR", "MY_PREFIX_*"]';
	const refused = v.map((n) => [n, refusedName(n)] as const).filter(([, why]) => why);
	if (refused.length) return `不能加：${refused.map(([n, why]) => `${n}（${why}）`).join("、")}`;
	return undefined;
}

/**
 * An empty variable counts as not set: atrium.env may export '' for "use the default".
 * A wrong variable is left out on its own; the others still apply.
 */
function parseEnv(env: Env): { fields: Fields; errors: string[] } {
	const get = (name: string) => {
		const v = env[name]?.trim();
		return v ? v : undefined;
	};
	const out: Fields = {};
	const errors: string[] = [];
	const max = get(ENV_VARS["backpressure.maxAwaiting"]);
	if (max !== undefined) {
		if (max === "none") out.maxAwaiting = null;
		else if (/^[1-9]\d*$/.test(max)) out.maxAwaiting = Number(max);
		else errors.push(`${ENV_VARS["backpressure.maxAwaiting"]}=${max} 不對：要是正整數，或 none（無上限）`);
	}
	const remind = get(ENV_VARS["backpressure.remindAt"]);
	if (remind !== undefined) {
		if (/^[1-9]\d*$/.test(remind)) out.remindAt = Number(remind);
		else errors.push(`${ENV_VARS["backpressure.remindAt"]}=${remind} 不對：要是正整數`);
	}
	const roots = get(ENV_VARS.projectsRoot);
	if (roots !== undefined) out.projectsRoot = roots.split(":").filter(Boolean);
	const wt = get(ENV_VARS.worktrees);
	if (wt !== undefined) out.worktrees = wt;
	const tasks = get(ENV_VARS.tasksRoot);
	if (tasks !== undefined) out.tasksRoot = tasks;
	const zones = get(ENV_VARS.adminZones);
	if (zones !== undefined) out.adminZones = zones.split(":").filter(Boolean);
	const layout = get(ENV_VARS["herdr.layout"]);
	if (layout !== undefined) {
		if (isLayoutName(layout)) out.layout = layout;
		else errors.push(`${ENV_VARS["herdr.layout"]}=${layout} 不對：要是 layout 名稱（英數、. _ -）`);
	}
	const space = get(ENV_VARS["herdr.worktreeSpace"]);
	if (space !== undefined) {
		if (isWorktreeSpace(space)) out.worktreeSpace = space;
		else errors.push(`${ENV_VARS["herdr.worktreeSpace"]}=${space} 不對：要是 ${WORKTREE_SPACE.join(" 或 ")}`);
	}
	const stall = get(ENV_VARS["watchdog.stallMinutes"]);
	if (stall !== undefined) {
		if (stall === "none") out.stallMinutes = null;
		else if (/^[1-9]\d*$/.test(stall)) out.stallMinutes = Number(stall);
		else errors.push(`${ENV_VARS["watchdog.stallMinutes"]}=${stall} 不對：要是正整數（分鐘），或 none（不檢查）`);
	}
	const gone = get(ENV_VARS["watchdog.goneMinutes"]);
	if (gone !== undefined) {
		if (/^[1-9]\d*$/.test(gone)) out.goneMinutes = Number(gone);
		else errors.push(`${ENV_VARS["watchdog.goneMinutes"]}=${gone} 不對：要是正整數（分鐘）`);
	}
	const idle = get(ENV_VARS["watchdog.idleMinutes"]);
	if (idle !== undefined) {
		if (idle === "none") out.idleMinutes = null;
		else if (/^[1-9]\d*$/.test(idle)) out.idleMinutes = Number(idle);
		else errors.push(`${ENV_VARS["watchdog.idleMinutes"]}=${idle} 不對：要是正整數（分鐘），或 none（不檢查）`);
	}
	const perCpu = get(ENV_VARS["load.maxPerCpu"]);
	if (perCpu !== undefined) {
		if (perCpu === "none") out.maxPerCpu = null;
		else if (/^\d+(\.\d+)?$/.test(perCpu) && Number(perCpu) > 0) out.maxPerCpu = Number(perCpu);
		else errors.push(`${ENV_VARS["load.maxPerCpu"]}=${perCpu} 不對：要是大於 0 的數字，或 none（不等）`);
	}
	const loadWait = get(ENV_VARS["load.maxWaitMinutes"]);
	if (loadWait !== undefined) {
		if (/^[1-9]\d*$/.test(loadWait)) out.maxWaitMinutes = Number(loadWait);
		else errors.push(`${ENV_VARS["load.maxWaitMinutes"]}=${loadWait} 不對：要是正整數（分鐘）`);
	}
	const reuse = get(ENV_VARS["gate.reuseMinutes"]);
	if (reuse !== undefined) {
		if (reuse === "none") out.reuseMinutes = null;
		else if (/^[1-9]\d*$/.test(reuse)) out.reuseMinutes = Number(reuse);
		else errors.push(`${ENV_VARS["gate.reuseMinutes"]}=${reuse} 不對：要是正整數（分鐘），或 none（每次都重跑）`);
	}
	const compact = get(ENV_VARS["owner.compactAtTokens"]);
	if (compact !== undefined) {
		if (compact === "none") out.compactAtTokens = null;
		else if (/^[1-9]\d*$/.test(compact)) out.compactAtTokens = Number(compact);
		else errors.push(`${ENV_VARS["owner.compactAtTokens"]}=${compact} 不對：要是正整數（token 數），或 none（不提早 compact）`);
	}
	const active = get(ENV_VARS["owner.maxActive"]);
	if (active !== undefined) {
		if (active === "none") out.maxActive = null;
		else if (/^[1-9]\d*$/.test(active)) out.maxActive = Number(active);
		else errors.push(`${ENV_VARS["owner.maxActive"]}=${active} 不對：要是正整數（同時進行的需求數），或 none（不限）`);
	}
	const pre = get(ENV_VARS["owner.preflight"]);
	if (pre !== undefined) {
		if (pre === "true" || pre === "false") out.ownerPreflight = pre === "true";
		else errors.push(`${ENV_VARS["owner.preflight"]}=${pre} 不對：要是 true 或 false`);
	}
	for (const k of ["interruptBudget", "simpleChangeLines"] as const) {
		const name = ENV_VARS[`owner.${k}`];
		const v = get(name);
		if (v === undefined) continue;
		if (v === "none") out[k] = null;
		else if (/^[1-9]\d*$/.test(v)) out[k] = Number(v);
		else errors.push(`${name}=${v} 不對：要是正整數，或 none（不設）`);
	}
	const small = get(ENV_VARS["review.smallChangeLines"]);
	if (small !== undefined) {
		if (small === "none") out.smallChangeLines = null;
		else if (/^[1-9]\d*$/.test(small)) out.smallChangeLines = Number(small);
		else errors.push(`${ENV_VARS["review.smallChangeLines"]}=${small} 不對：要是正整數（行數），或 none（每個變更都 review）`);
	}
	const dCompact = get(ENV_VARS["dispatcher.compactAtTokens"]);
	if (dCompact !== undefined) {
		if (dCompact === "none") out.dispatcherCompactAtTokens = null;
		else if (/^[1-9]\d*$/.test(dCompact)) out.dispatcherCompactAtTokens = Number(dCompact);
		else errors.push(`${ENV_VARS["dispatcher.compactAtTokens"]}=${dCompact} 不對：要是正整數（token 數），或 none（不提早 compact）`);
	}
	for (const [k, to] of [["maxLines", "prMaxLines"], ["maxFiles", "prMaxFiles"]] as const) {
		const name = ENV_VARS[`prLimit.${k}`];
		const v = get(name);
		if (v === undefined) continue;
		if (/^[1-9]\d*$/.test(v)) out[to] = Number(v);
		else errors.push(`${name}=${v} 不對：要是正整數`);
	}
	const countTests = get(ENV_VARS["prLimit.countTests"]);
	if (countTests !== undefined) {
		if (countTests === "true" || countTests === "false") out.prCountTests = countTests === "true";
		else errors.push(`${ENV_VARS["prLimit.countTests"]}=${countTests} 不對：要是 true 或 false`);
	}
	for (const k of ["gateCmdsWithPlan", "autoStagingPr"] as const) {
		const name = ENV_VARS[`confirm.${k}`];
		const v = get(name);
		if (v === undefined) continue;
		if (v === "true" || v === "false") out[k] = v === "true";
		else errors.push(`${name}=${v} 不對：要是 true 或 false`);
	}
	const double = get(ENV_VARS["confirm.doubleConfirm"]);
	if (double !== undefined) {
		if (isDoubleConfirm(double)) out.doubleConfirm = double;
		else errors.push(`${ENV_VARS["confirm.doubleConfirm"]}=${double} 不對：要是 ${DOUBLE_CONFIRM.join(" 或 ")}`);
	}
	const allow = get(ENV_VARS["shellEnv.allow"]);
	if (allow !== undefined) {
		const list = allow.split(/[\s,:]+/).filter(Boolean);
		const why = allowError(list);
		if (why) errors.push(`${ENV_VARS["shellEnv.allow"]}=${allow} 不對：${why}`);
		else out.shellAllow = list;
	}
	const ports = get(ENV_VARS["sandbox.hubPorts"]);
	if (ports !== undefined) {
		const list = ports.split(/[\s,:]+/).filter(Boolean);
		if (list.every((x) => /^\d+$/.test(x) && isPort(Number(x)))) out.hubPorts = list.map(Number);
		else errors.push(`${ENV_VARS["sandbox.hubPorts"]}=${ports} 不對：要是埠號（1 到 65535），用逗號或冒號分開`);
	}
	const deny = get(ENV_VARS["sandbox.denyRead"]);
	if (deny !== undefined) {
		const list = deny.split(":").filter(Boolean);
		if (list.every(isPath)) out.denyRead = list;
		else errors.push(`${ENV_VARS["sandbox.denyRead"]}=${deny} 不對：要是資料夾路徑（/ 或 ~/ 開頭），用冒號分開`);
	}
	return { fields: out, errors };
}

function apply(c: AtriumConfig, p: Fields): void {
	if (p.maxAwaiting !== undefined) c.backpressure.maxAwaiting = p.maxAwaiting;
	if (p.remindAt !== undefined) c.backpressure.remindAt = p.remindAt;
	if (p.projectsRoot !== undefined) c.projectsRoot = p.projectsRoot.map((x) => resolve(expandHome(x)));
	if (p.worktrees !== undefined) c.worktrees = p.worktrees === null ? null : resolve(expandHome(p.worktrees));
	if (p.tasksRoot !== undefined) c.tasksRoot = resolve(expandHome(p.tasksRoot));
	if (p.adminZones !== undefined) c.adminZones = p.adminZones.map((x) => resolve(homedir(), expandHome(x)));
	if (p.layout !== undefined) c.herdr.layout = p.layout;
	if (p.worktreeSpace !== undefined) c.herdr.worktreeSpace = p.worktreeSpace;
	if (p.stallMinutes !== undefined) c.watchdog.stallMinutes = p.stallMinutes;
	if (p.goneMinutes !== undefined) c.watchdog.goneMinutes = p.goneMinutes;
	if (p.idleMinutes !== undefined) c.watchdog.idleMinutes = p.idleMinutes;
	if (p.maxPerCpu !== undefined) c.load.maxPerCpu = p.maxPerCpu;
	if (p.maxWaitMinutes !== undefined) c.load.maxWaitMinutes = p.maxWaitMinutes;
	if (p.reuseMinutes !== undefined) c.gate.reuseMinutes = p.reuseMinutes;
	if (p.compactAtTokens !== undefined) c.owner.compactAtTokens = p.compactAtTokens;
	if (p.maxActive !== undefined) c.owner.maxActive = p.maxActive;
	if (p.ownerPreflight !== undefined) c.owner.preflight = p.ownerPreflight;
	if (p.interruptBudget !== undefined) c.owner.interruptBudget = p.interruptBudget;
	if (p.simpleChangeLines !== undefined) c.owner.simpleChangeLines = p.simpleChangeLines;
	if (p.dispatcherCompactAtTokens !== undefined) c.dispatcher.compactAtTokens = p.dispatcherCompactAtTokens;
	if (p.smallChangeLines !== undefined) c.review.smallChangeLines = p.smallChangeLines;
	if (p.prMaxLines !== undefined) c.prLimit.maxLines = p.prMaxLines;
	if (p.prMaxFiles !== undefined) c.prLimit.maxFiles = p.prMaxFiles;
	if (p.prCountTests !== undefined) c.prLimit.countTests = p.prCountTests;
	if (p.gateCmdsWithPlan !== undefined) c.confirm.gateCmdsWithPlan = p.gateCmdsWithPlan;
	if (p.autoStagingPr !== undefined) c.confirm.autoStagingPr = p.autoStagingPr;
	if (p.doubleConfirm !== undefined) c.confirm.doubleConfirm = p.doubleConfirm;
	if (p.shellAllow !== undefined) c.shellEnv.allow = p.shellAllow;
	if (p.hubPorts !== undefined) c.sandbox.hubPorts = p.hubPorts;
	if (p.denyRead !== undefined) c.sandbox.denyRead = p.denyRead.map((x) => resolve(expandHome(x)));
	if (p.allowCommands !== undefined) c.allowCommands = p.allowCommands;
	if (p.allowWrite !== undefined) c.allowWrite = p.allowWrite.map((x) => resolve(expandHome(x)));
}

function isWorktreeSpace(v: unknown): v is WorktreeSpace {
	return (WORKTREE_SPACE as readonly unknown[]).includes(v);
}

function isDoubleConfirm(v: unknown): v is DoubleConfirm {
	return (DOUBLE_CONFIRM as readonly unknown[]).includes(v);
}

function isPort(v: unknown): v is number {
	return typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= 65535;
}

function positiveInt(v: unknown): v is number {
	return typeof v === "number" && Number.isInteger(v) && v > 0;
}

function isPath(v: unknown): v is string {
	return typeof v === "string" && (v.startsWith("/") || v === "~" || v.startsWith("~/"));
}

function isLayoutName(v: unknown): v is string {
	return typeof v === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(v);
}

/** A leading ~ is the home folder. common.ts re-exports it (common.ts imports this file, not the other way). */
export function expandHome(p: string): string {
	return p === "~" || p.startsWith("~/") ? join(homedir(), p.slice(1)) : p;
}

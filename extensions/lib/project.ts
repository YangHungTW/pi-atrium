/**
 * Per-project settings shared by every worktree of the project.
 *
 * First match wins:
 *   1. <dir>/.pi/project.json                committed with the project
 *   2. <dir>/.pi-task/project.json           this checkout only
 *   3. <main checkout>/.pi-task/project.json shared by every worktree (via git common dir)
 * A legacy gate.json at the same places still provides `gate`.
 *
 * {
 *   "gate": { "commands": ["bin/lint", "bin/test-changed"], "timeoutSec": 900,
 *             "full": ["bin/rails test"], "fullTimeoutSec": 3600 },
 *                          commands: every run of the gate. full (optional): only before a PR (open_pr). Each command
 *                          gets PI_ATRIUM_BASE and PI_ATRIUM_CHANGED_LIST (lib/gate-core.ts), to run what the change touches.
 *   "branchFrom": "main",
 *   "environments": [ { "name": "staging", "base": "staging" }, { "name": "prod", "base": "main" } ],
 *   "prLimit": { "maxLines": 400, "maxFiles": 20, "exclude": ["*.lock", "db/schema.rb"] },
 *   "flow": [ ... ]   optional, see lib/flow.ts; when present, it decides the environments
 *   "provider": "gitlab"   optional, see lib/providers.ts; default: from the origin remote
 *   "worktreeFiles": { "copy": [".env"], "link": ["node_modules"] }
 *                          optional: gitignored files req_worktree puts in each new worktree from the main
 *                          checkout, copied or as a symlink (lib/worktree-files.ts)
 *   "preflight": [ "gh auth status", "bin/docker_bundle build" ],
 *                          optional: checked once before a requirement's first worker starts, with the gate
 *   "allowCommands": [ "bin/seed-test *" ]
 *                          optional: commands the permission gate does not ask about, once you approve the
 *                          list (lib/allowlist.ts)
 *   "verify": { "required": true, "app": { "start": "bin/dev", "url": "http://localhost:3000" } }
 *                          optional: acceptance (lib/acceptance.ts). required (default true): open_pr needs the
 *                          verifier's pass at the commit it opens. app: how the verifier starts the service and
 *                          where it answers, for items it checks in a browser. Read from the main checkout's
 *                          settings for required, so a branch cannot turn its own acceptance off.
 * }
 */
import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { Environment } from "../../packages/provenflow/src/flow/requirement.ts";
import { QUICK_CMD_MS } from "./common.ts";
import { config } from "./config.ts";
import { defaultFlow, flowEnvironments, parseFlow, type Stage } from "./flow.ts";
import { checkAllowCommands } from "./allowlist.ts";
import { parseVerifySetting, type VerifySetting } from "./acceptance.ts";
import { parseProviderSetting, type ProviderSetting } from "./providers.ts";
import { checkWorktreeFiles, type WorktreeFiles } from "./worktree-files.ts";

export interface GateConfig {
	/** Run every time (run_gate, the gate stage, open_pr): keep them quick. */
	commands: string[];
	timeoutSec?: number;
	/** The full gate: run only before a PR is opened or pushed (open_pr), or on request (run_gate full=true). None: not run. */
	full?: string[];
	/** Default 3600. */
	fullTimeoutSec?: number;
}

export type { Environment } from "../../packages/provenflow/src/flow/requirement.ts";

export interface PrLimit {
	maxLines: number;
	maxFiles: number;
	exclude: string[];
	/** false (the default): test files (lib/test-changes.ts isTestPath) count neither as lines nor as files. */
	countTests: boolean;
}

export interface ProjectConfig {
	gate?: GateConfig;
	branchFrom: string;
	environments: Environment[];
	prLimit: PrLimit;
	/** The stages every requirement goes through. */
	flow: Stage[];
	/** true: written in the settings file (needs the person's approval); false: derived from environments. */
	flowWritten: boolean;
	/** Where PRs are opened (undefined: detect from the remote). */
	provider?: ProviderSetting;
	/** Gitignored files req_worktree copies or links into each new worktree. */
	worktreeFiles?: WorktreeFiles;
	/** Commands the permission gate does not ask about, once the person approves the list. */
	allowCommands?: string[];
	/**
	 * Checked once before a requirement's first worker starts (lib/gate-core.ts runPreflight), with the gate: is the
	 * environment ready? Credentials, the image builds, services answer. Every one runs; all failures are reported.
	 */
	preflight?: string[];
	/** Default 900, for each preflight command. */
	preflightTimeoutSec?: number;
	/** Acceptance (lib/acceptance.ts); undefined: the defaults (required, no app). */
	verify?: VerifySetting;
}

export const DEFAULT_PR_LIMIT: PrLimit = {
	maxLines: 400,
	maxFiles: 20,
	countTests: false,
	exclude: [
		"*.lock",
		"package-lock.json",
		"pnpm-lock.yaml",
		"yarn.lock",
		"Gemfile.lock",
		"go.sum",
		"db/schema.rb",
		"db/structure.sql",
		"*.snap",
		"*.min.js",
		"*.min.css",
	],
};

/** A project's limit before its own settings: the lists above, with the person's numbers from atrium.json (lib/config.ts prLimit). */
export function defaultPrLimit(): PrLimit {
	return { ...DEFAULT_PR_LIMIT, ...config().prLimit };
}

export const DEFAULT_ENVIRONMENTS: Environment[] = [
	{ name: "staging", base: "staging" },
	{ name: "prod", base: "main" },
];

type Exec = (cmd: string, args: string[], opts?: { cwd?: string; timeout?: number }) => Promise<{ stdout: string; code: number }>;

/** The main checkout of a repo, from any of its worktrees. */
export async function mainCheckout(exec: Exec, dir: string): Promise<string | undefined> {
	const r = await exec("git", ["-C", dir, "rev-parse", "--path-format=absolute", "--git-common-dir"], { timeout: QUICK_CMD_MS });
	const common = r.code === 0 ? r.stdout.trim() : "";
	return common && basename(common) === ".git" ? dirname(common) : undefined;
}

function candidates(dir: string, main: string | undefined, name: string): string[] {
	const list = [join(dir, ".pi", name), join(dir, ".pi-task", name)];
	if (main && main !== dir) list.push(join(main, ".pi-task", name));
	return list;
}

export interface LoadedProject {
	/** File the settings came from (undefined: defaults only). */
	file?: string;
	/** File the gate came from, if any. */
	gateFile?: string;
	config: ProjectConfig;
	mainRoot?: string;
	error?: string;
}

export async function loadProject(exec: Exec, dir: string): Promise<LoadedProject> {
	const main = await mainCheckout(exec, dir);
	const file = candidates(dir, main, "project.json").find((f) => existsSync(f));
	let raw: Partial<ProjectConfig> = {};
	if (file) {
		try {
			raw = JSON.parse(readFileSync(file, "utf8")) as Partial<ProjectConfig>;
		} catch (e) {
			return { file, config: defaults(), mainRoot: main, error: `${file} 不是合法 JSON：${(e as Error).message}` };
		}
	}
	const environments = validEnvs(raw.environments) ?? DEFAULT_ENVIRONMENTS;
	const config: ProjectConfig = {
		branchFrom: typeof raw.branchFrom === "string" && raw.branchFrom ? raw.branchFrom : "main",
		environments,
		prLimit: { ...defaultPrLimit(), ...(raw.prLimit ?? {}) },
		flow: defaultFlow(environments),
		flowWritten: false,
	};
	const provider = parseProviderSetting((raw as { provider?: unknown }).provider);
	if (provider && "error" in provider) return { file, config, mainRoot: main, error: `${file}：${provider.error}` };
	if (provider) config.provider = provider;
	if ((raw as { flow?: unknown }).flow !== undefined) {
		const parsed = parseFlow((raw as { flow?: unknown }).flow);
		if ("error" in parsed) return { file, config, mainRoot: main, error: `${file}：${parsed.error}` };
		config.flow = parsed.stages;
		config.flowWritten = true;
		config.environments = flowEnvironments(parsed.stages);
	}
	const rawFiles = (raw as { worktreeFiles?: unknown }).worktreeFiles;
	if (rawFiles !== undefined) {
		const bad = checkWorktreeFiles(rawFiles);
		if (bad) return { file, config, mainRoot: main, error: `${file}：${bad}` };
		const f = rawFiles as Partial<WorktreeFiles>;
		config.worktreeFiles = { copy: f.copy ?? [], link: f.link ?? [] };
	}
	const rawPre = (raw as { preflight?: unknown }).preflight;
	if (rawPre !== undefined) {
		if (!Array.isArray(rawPre) || !rawPre.every((c) => typeof c === "string" && c.trim())) return { file, config, mainRoot: main, error: `${file} 的 preflight 必須是字串陣列（每個都是一條指令）` };
		config.preflight = rawPre as string[];
	}
	const rawPreTimeout = (raw as { preflightTimeoutSec?: unknown }).preflightTimeoutSec;
	if (rawPreTimeout !== undefined) {
		if (!(typeof rawPreTimeout === "number" && Number.isFinite(rawPreTimeout) && rawPreTimeout > 0)) return { file, config, mainRoot: main, error: `${file} 的 preflightTimeoutSec 必須是正數（秒）` };
		config.preflightTimeoutSec = rawPreTimeout;
	}
	const rawAllow = (raw as { allowCommands?: unknown }).allowCommands;
	if (rawAllow !== undefined) {
		const bad = checkAllowCommands(rawAllow);
		if (bad) return { file, config, mainRoot: main, error: `${file}：${bad}` };
		config.allowCommands = rawAllow as string[];
	}
	const rawVerify = (raw as { verify?: unknown }).verify;
	if (rawVerify !== undefined) {
		const v = parseVerifySetting(rawVerify);
		if ("error" in v) return { file, config, mainRoot: main, error: `${file}：${v.error}` };
		config.verify = v.setting;
	}
	let gateFile: string | undefined;
	if (raw.gate) {
		config.gate = raw.gate;
		gateFile = file;
	} else {
		const legacy = candidates(dir, main, "gate.json").find((f) => existsSync(f));
		if (legacy) {
			try {
				config.gate = JSON.parse(readFileSync(legacy, "utf8")) as GateConfig;
				gateFile = legacy;
			} catch (e) {
				return { file: legacy, config, mainRoot: main, error: `${legacy} 不是合法 JSON：${(e as Error).message}` };
			}
		}
	}
	if (config.gate && (!Array.isArray(config.gate.commands) || !config.gate.commands.every((c) => typeof c === "string"))) {
		return { file: gateFile, config, mainRoot: main, error: `${gateFile} 的 gate.commands 必須是字串陣列` };
	}
	const full = config.gate?.full;
	if (full !== undefined && (!Array.isArray(full) || !full.every((c) => typeof c === "string" && c.trim()))) {
		return { file: gateFile, config, mainRoot: main, error: `${gateFile} 的 gate.full 必須是字串陣列（每個都是一條指令）` };
	}
	const fullTimeout = config.gate?.fullTimeoutSec;
	if (fullTimeout !== undefined && !(typeof fullTimeout === "number" && Number.isFinite(fullTimeout) && fullTimeout > 0)) {
		return { file: gateFile, config, mainRoot: main, error: `${gateFile} 的 gate.fullTimeoutSec 必須是正數（秒）` };
	}
	return { file, gateFile, config, mainRoot: main };
}

function defaults(): ProjectConfig {
	return { branchFrom: "main", environments: DEFAULT_ENVIRONMENTS, prLimit: defaultPrLimit(), flow: defaultFlow(DEFAULT_ENVIRONMENTS), flowWritten: false };
}

function validEnvs(v: unknown): Environment[] | undefined {
	if (!Array.isArray(v) || v.length === 0) return undefined;
	const ok = v.every((e) => e && typeof e.name === "string" && typeof e.base === "string");
	return ok ? (v as Environment[]) : undefined;
}

/** Glob with * and ** only, matched against a repo-relative path or its basename. */
export function matchesGlob(path: string, glob: string): boolean {
	const re = new RegExp(
		`^${glob
			.replace(/[.+^${}()|[\]\\]/g, "\\$&")
			.replace(/\*\*/g, "\u0000")
			.replace(/\*/g, "[^/]*")
			.replace(/\u0000/g, ".*")}$`,
	);
	return re.test(path) || (!glob.includes("/") && re.test(basename(path)));
}

/**
 * The flow written in <dir>/.pi/project.json (or .pi-task/project.json), else the default one for its
 * environments; undefined when the settings cannot be read. Synchronous and without git, for the
 * engine (bin/pi-atrium), which reads requirements recorded before they kept their own flow.
 */
export function projectFlowSync(dir: string): Stage[] | undefined {
	const file = candidates(dir, undefined, "project.json").find((f) => existsSync(f));
	let raw: { environments?: unknown; flow?: unknown } = {};
	if (file) {
		try {
			raw = JSON.parse(readFileSync(file, "utf8")) as typeof raw;
		} catch {
			return undefined;
		}
	}
	if (raw.flow !== undefined) {
		const parsed = parseFlow(raw.flow);
		return "error" in parsed ? undefined : parsed.stages;
	}
	return defaultFlow(validEnvs(raw.environments) ?? DEFAULT_ENVIRONMENTS);
}

/**
 * Gate core, shared by the `run_gate` tool and `open_pr` (which re-runs the gate before pushing).
 *
 * Gate commands are shell commands from a file, so they run only after you approve that exact
 * command list once. Any change asks again. This stops a client repo (or a prompt-injected agent)
 * from running arbitrary commands through the gate.
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { appendLedger, STATE_DIR } from "./common.ts";
import { type GateConfig, loadProject } from "./project.ts";

const APPROVALS = join(STATE_DIR, "gate-approvals.json");

interface StepResult {
	command: string;
	code: number;
	killed: boolean;
	tail: string;
}

function loadApprovals(): Record<string, string> {
	try {
		return JSON.parse(readFileSync(APPROVALS, "utf8")) as Record<string, string>;
	} catch {
		return {};
	}
}

function fingerprint(cfg: GateConfig): string {
	return createHash("sha256").update(JSON.stringify({ c: cfg.commands, t: cfg.timeoutSec ?? null })).digest("hex");
}

async function approved(file: string, cfg: GateConfig, ctx: ExtensionContext | undefined): Promise<true | string> {
	const approvals = loadApprovals();
	const fp = fingerprint(cfg);
	if (approvals[file] === fp) return true;
	if (!ctx?.hasUI) return `閘門設定 ${file} 還沒經過使用者核准（或內容有變）。請使用者在互動模式執行 /gate 核准。`;
	const ok = await ctx.ui.confirm(
		approvals[file] ? "閘門指令有變更，要允許執行嗎？" : "第一次執行這個閘門，要允許這些指令嗎？",
		`${file}\n\n${cfg.commands.map((c) => `$ ${c}`).join("\n")}`,
		{ blockedKind: "permission" },
	);
	appendLedger({ type: "gate-approval", file, decision: ok ? "approved" : "denied", commands: cfg.commands });
	if (!ok) return `使用者未核准閘門指令：${file}`;
	approvals[file] = fp;
	mkdirSync(STATE_DIR, { recursive: true, mode: 0o700 });
	writeFileSync(APPROVALS, JSON.stringify(approvals, null, 2), { mode: 0o600 });
	return true;
}

function tail(text: string, lines = 40): string {
	return text.trimEnd().split("\n").slice(-lines).join("\n");
}

export interface GateResult {
	pass: boolean;
	report: string;
	steps: StepResult[];
}

export async function runGate(
	pi: ExtensionAPI,
	dir: string,
	ctx: ExtensionContext | undefined,
	signal?: AbortSignal,
): Promise<GateResult> {

	const project = await loadProject(pi.exec.bind(pi), dir);
	if (project.error) return { pass: false, report: project.error, steps: [] };
	const cfg = project.config.gate;
	if (!cfg || !project.gateFile || cfg.commands.length === 0) {
		const where = project.mainRoot ? `${project.mainRoot}/.pi-task/project.json` : `${dir}/.pi-task/project.json`;
		return {
			pass: false,
			report: `找不到閘門設定。請在 ${where} 加上 "gate"，例如 {"gate":{"commands":["bin/rails test"]}}`,
			steps: [],
		};
	}
	const ok = await approved(project.gateFile, cfg, ctx);
	if (ok !== true) return { pass: false, report: ok, steps: [] };

	const timeout = (cfg.timeoutSec ?? 900) * 1000;
	const steps: StepResult[] = [];
	for (const command of cfg.commands) {
		const r = await pi.exec("sh", ["-c", command], { cwd: dir, timeout, signal });
		steps.push({ command, code: r.code, killed: r.killed, tail: tail(`${r.stdout}\n${r.stderr}`) });
		if (r.code !== 0) break;
	}
	const pass = steps.length === cfg.commands.length && steps.every((s) => s.code === 0);
	const lines = [`閘門${pass ? "通過" : "未通過"}：${dir}`];
	for (const s of steps) {
		lines.push(`\n$ ${s.command}\n→ exit ${s.code}${s.killed ? "（逾時或被中止）" : ""}`);
		if (s.code !== 0) lines.push(s.tail);
	}
	const skipped = cfg.commands.slice(steps.length);
	if (skipped.length) lines.push(`\n未執行：${skipped.join("、")}`);
	appendLedger({ type: "gate-run", dir, pass, failed: steps.find((s) => s.code !== 0)?.command ?? null });
	return { pass, report: lines.join("\n"), steps };
}

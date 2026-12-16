// Types of names.js for extensions/lib/agent-names.ts (the mod itself is plain JS).
export const PERSON_NAMES: string[];
export function agentRole(base: string): { role: string; id: string; what: string } | null;
export function personNames(bases: string[], extra?: string[]): Map<string, string>;
export function agentLabel(base: string, person?: string): string;
export interface NameReq {
	project: string;
	id: string;
	open?: boolean;
	worktree?: string | null;
}
export function nameBases(reqs: NameReq[]): string[];
export function displayNames(reqs: NameReq[], extra?: string[]): Map<string, string>;
export function withTerminal(label: string, terminal?: string | null): string;

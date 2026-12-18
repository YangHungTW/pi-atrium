// Types of names.js for extensions/lib/agent-names.ts (the mod itself is plain JS).
export const PERSON_NAMES: string[];
export function agentRole(base: string): { role: string; id: string; what: string } | null;
export function parseRegister(text: string | null | undefined): Record<string, string>;
export function register(reg: Record<string, string>, base: string): Record<string, string>;
export function agentLabel(base: string, person?: string, opts?: { brief?: boolean }): string;
export function withTerminal(label: string, terminal?: string | null): string;

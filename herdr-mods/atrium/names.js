// Agents' display names, "worker - Mina · space-on-demand": a role word, a person's name and what it works on.
// No imports: the atrium mod (lib.js) and pi-atrium's extensions (extensions/lib/agent-names.ts) share this file, so
// the Herdr App and the messages call an agent the same. Only for showing: herdr terminal names stay the addresses.

/** Short, easy to say, ASCII, not read as a word or an abbreviation. */
export const PERSON_NAMES = (
	"Ada Mina Kai Leo Nora Iris Omar Yuki Theo Lena Ravi Zoe Hugo Ivy Arlo Sara Finn Mila Ben Ella Jon Nia Otto Rosa " +
	"Sam Tara Ugo Vera Wes Yara Eli Lia Abe Bea Cal Dana Emil Fay Gus Hana Ian Jade Ken Lou Mae Ned Ola Pia " +
	"Quin Enzo Sia Tom Uma Vic Wren Xia Ruby Zed Aiko Lyra Cleo Dov Eva Flo Gia Gwen Ines Cora Rhea Lars Jude Nell " +
	"Oren Paz Rae Drew Tess Ula Vin Wil Ari Bram Nico Dex Edie Fern Gil Beth Ilse Juno Kip Lark Milo Noor Opal Penn"
).split(" ");

/** [herdr name prefix, role word]: admin- before a-. */
const ROLES = [
	["admin-", "admin"],
	["owner-", "owner"],
	["w-", "worker"],
	["r-", "reviewer"],
	["v-", "verifier"],
	["a-", "assistant"],
];

/**
 * A pi-atrium terminal name without the office prefix ("w-20261216-agent-names", "owner-shop", "dispatcher") as
 * { role, id, what }: `what` is the project for an owner, the id without its date for the others ("agent-names").
 * null for any other name.
 */
export function agentRole(base) {
	if (base === "dispatcher") return { role: "dispatcher", id: "", what: "" };
	for (const [prefix, role] of ROLES) {
		if (typeof base !== "string" || !base.startsWith(prefix) || base.length === prefix.length) continue;
		const id = base.slice(prefix.length);
		return { role, id, what: role === "owner" ? id : id.replace(/^\d{8}-(?=.)/, "") };
	}
	return null;
}

/** FNV-1a: the same number for the same base on every run, in node and in the Herdr App. */
function hash(s) {
	let h = 0x811c9dc5;
	for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193) >>> 0;
	return h;
}

/** A base's n-th choice of name, from its own hash only: its name, then that name and a letter, then a number. */
function choice(base, n) {
	const h = hash(base);
	const name = PERSON_NAMES[h % PERSON_NAMES.length];
	if (!n) return name;
	return n <= 26 ? `${name} ${String.fromCharCode(65 + ((Math.floor(h / PERSON_NAMES.length) + n) % 26))}` : `${name} ${n - 26}`;
}

/**
 * A person's name for each base, all different: each takes the first of its own choices (choice) that no base before it
 * took. `bases` in the order given (nameBases: oldest first), then `extra` by id. So an agent's name never depends on
 * a newer one: one that comes later, or goes, changes no name before it. Only two with the same first name tell apart:
 * the newer one gets a letter ("Mina K"), and gets "Mina" back if the older one goes. (Two requirements of the same
 * day go in id order; an owner goes at its project's oldest open requirement.)
 */
export function personNames(bases, extra = []) {
	const id = (b) => agentRole(b).id;
	const first = [...new Set(bases)].filter((b) => agentRole(b));
	const later = [...new Set(extra)].filter((b) => agentRole(b) && !first.includes(b)).sort((a, b) => (id(a) < id(b) ? -1 : id(a) > id(b) ? 1 : a < b ? -1 : 1));
	const taken = new Set();
	const out = new Map();
	for (const b of [...first, ...later]) {
		let n = 0;
		while (taken.has(choice(b, n))) n++;
		taken.add(choice(b, n));
		out.set(b, choice(b, n));
	}
	return out;
}

/** "worker - Mina · agent-names", "dispatcher - Kai"; a person name not given: the role word alone. */
export function agentLabel(base, person) {
	const r = agentRole(base);
	if (!r) return base;
	return `${r.role}${person ? ` - ${person}` : ""}${r.what ? ` · ${r.what}` : ""}`;
}

/**
 * The agents to name together, oldest first, from pi-atrium status's (or the board's) requirements: the dispatcher;
 * then by requirement id (ids start with their date): a task's assistant; a project's owner at its oldest open
 * requirement, and a requirement with a worktree, its worker, reviewer and verifier.
 */
export function nameBases(reqs) {
	const open = (reqs ?? []).filter((r) => r && r.open !== false && typeof r.id === "string");
	const key = (r) => `${r.id}\0${r.project}`;
	const out = ["dispatcher"];
	for (const r of open.sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0))) {
		if (r.project === "_tasks") out.push(`a-${r.id}`);
		else out.push(`owner-${r.project}`, ...(r.worktree ? [`w-${r.id}`, `r-${r.id}`, `v-${r.id}`] : []));
	}
	return [...new Set(out)];
}

/** base → "role - Name · what" for every base in nameBases(reqs), then `extra`: bases that run although the board does not list them (a finished requirement's agent, an admin). */
export function displayNames(reqs, extra = []) {
	const persons = personNames(nameBases(reqs), extra);
	return new Map([...persons].map(([b, p]) => [b, agentLabel(b, p)]));
}

/** The label with the terminal id kept in parentheses: "worker - Mina · agent-names (t3p)". */
export const withTerminal = (label, terminal) => (terminal ? `${label} (${terminal})` : label);

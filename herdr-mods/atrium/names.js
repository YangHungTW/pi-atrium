// Agents' display names, "worker - Mina · space-on-demand": a role word, a person's name and what it works on.
// No imports: the atrium mod (lib.js) and pi-atrium's extensions (extensions/lib/agent-names.ts) share this file, so
// the Herdr App and the messages call an agent the same. Only for showing: herdr terminal names stay the addresses.

/** Short, easy to say, ASCII. A base keeps its name while the set of agents it is named among stays the same. */
export const PERSON_NAMES = (
	"Ada Mina Kai Leo Nora Iris Omar Yuki Theo Lena Ravi Zoe Hugo Ivy Max Sara Finn Mila Ben Ella Jon Nia Otto Rosa " +
	"Sam Tara Ugo Vera Wes Yara Eli Lia Abe Bea Cal Dana Emil Fay Gus Hana Ian Jade Ken Lou Mae Ned Ola Pia " +
	"Quin Rex Sia Tom Uma Vic Wren Xia Yan Zed Aiko Bo Cleo Dov Eva Flo Gia Hal Ines Joy Kit Lars Mo Nell " +
	"Oren Paz Rae Sol Tess Ula Vin Wil Ari Bram Cy Dex Edie Fern Gil Hope Ilse Juno Kip Lark Milo Noor Opal Penn"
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
const ROLE_RANK = { dispatcher: 0, owner: 1, worker: 2, reviewer: 3, verifier: 4, assistant: 5, admin: 6 };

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

/**
 * A person's name for each base, all different: each takes the name its hash points at, or the next free one. The
 * dispatcher picks first, then owners, then the others by id (ids start with their date: the older ones first), so a
 * newer agent never takes an older one's name; `extra` after all of `bases`, so they never change a name in `bases`.
 * More bases than names: the names again with 2, 3…
 */
export function personNames(bases, extra = []) {
	const key = (b) => {
		const r = agentRole(b);
		return [r.role === "dispatcher" ? 0 : r.role === "owner" ? 1 : 2, r.id, ROLE_RANK[r.role]];
	};
	const order = (a, b) => {
		const [x, y] = [key(a), key(b)];
		return x[0] - y[0] || (x[1] < y[1] ? -1 : x[1] > y[1] ? 1 : 0) || x[2] - y[2];
	};
	const first = [...new Set(bases)].filter((b) => agentRole(b)).sort(order);
	const list = [...first, ...[...new Set(extra)].filter((b) => agentRole(b) && !first.includes(b)).sort(order)];
	const taken = new Set();
	const out = new Map();
	for (const b of list) {
		const start = hash(b) % PERSON_NAMES.length;
		for (let i = 0; ; i++) {
			const round = Math.floor(i / PERSON_NAMES.length);
			const name = `${PERSON_NAMES[(start + i) % PERSON_NAMES.length]}${round ? round + 1 : ""}`;
			if (taken.has(name)) continue;
			taken.add(name);
			out.set(b, name);
			break;
		}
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
 * The agents to name together, from pi-atrium status's (or the board's) requirements: the dispatcher; for each open
 * requirement with a worktree, its owner, worker, reviewer and verifier; for each open task, its assistant.
 */
export function nameBases(reqs) {
	const out = ["dispatcher"];
	for (const r of reqs ?? []) {
		if (!r || r.open === false || typeof r.id !== "string") continue;
		if (r.project === "_tasks") out.push(`a-${r.id}`);
		else if (r.worktree) out.push(`owner-${r.project}`, `w-${r.id}`, `r-${r.id}`, `v-${r.id}`);
		else out.push(`owner-${r.project}`);
	}
	return out;
}

/** base → "role - Name · what" for every base in nameBases(reqs), then `extra`: bases that run although the board does not list them (a finished requirement's agent, an admin). */
export function displayNames(reqs, extra = []) {
	const persons = personNames(nameBases(reqs), extra);
	return new Map([...persons].map(([b, p]) => [b, agentLabel(b, p)]));
}

/** The label with the terminal id kept in parentheses: "worker - Mina · agent-names (t3p)". */
export const withTerminal = (label, terminal) => (terminal ? `${label} (${terminal})` : label);

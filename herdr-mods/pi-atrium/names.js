// Agents' display names, "worker - Mina · space-on-demand": a role word, a person's name and what it works on.
// No imports: the atrium mod (lib.js) and pi-atrium's extensions (extensions/lib/agent-names.ts) share this file, so
// the Herdr App and the messages call an agent the same. Only for showing: herdr terminal names stay the addresses.
// The person's name is kept in a register (<state>/agent-names.json, herdr name without the office prefix → name):
// given once, the first time pi-atrium names that agent, never changed or taken back. The extensions write it, the mod
// only reads it.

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
	["q-", "researcher"],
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

/** The register as read from its file: { base: name } with string names only; anything else, {}. */
export function parseRegister(text) {
	let r;
	try {
		r = JSON.parse(text ?? "");
	} catch {
		return {};
	}
	if (!r || typeof r !== "object" || Array.isArray(r)) return {};
	return Object.fromEntries(Object.entries(r).filter(([b, n]) => agentRole(b) && typeof n === "string" && n));
}

/**
 * The register with `base` in it: unchanged when it has it (or it is no pi-atrium name), else with the base's first
 * choice no one in the register has. Nothing in it ever changes, so no agent coming or going renames another, and no
 * two in it are alike, whether they run or not. Once the plain names are taken, new ones get a letter ("Mina K").
 */
export function register(reg, base) {
	if (Object.hasOwn(reg, base) || !agentRole(base)) return reg;
	const taken = new Set(Object.values(reg));
	let n = 0;
	while (taken.has(choice(base, n))) n++;
	return { ...reg, [base]: choice(base, n) };
}

/**
 * "worker - Mina · agent-names", "dispatcher - Kai"; no person name (not in the register yet): "worker · agent-names".
 * brief: without the project or requirement ("worker - Mina"), for where that is already shown (the Agents tree).
 */
export function agentLabel(base, person, { brief = false } = {}) {
	const r = agentRole(base);
	if (!r) return base;
	return `${r.role}${person ? ` - ${person}` : ""}${r.what && !brief ? ` · ${r.what}` : ""}`;
}

/** The label with the terminal id kept in parentheses: "worker - Mina · agent-names (t3p)". */
export const withTerminal = (label, terminal) => (terminal ? `${label} (${terminal})` : label);

/**
 * Where a project's checkout is, by its board key (the dispatcher's owner_dispatch and the screens use it).
 */
import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { projectRoots, slug } from "./common.ts";

/** The project's checkout: a git repo directly in a projects root whose name makes this key (as projects_list). */
export function projectPath(project: string): string | undefined {
	for (const root of projectRoots()) {
		if (!existsSync(root)) continue;
		for (const name of readdirSync(root)) {
			if (name.startsWith(".") || name.endsWith(".wt") || slug(name) !== project) continue;
			try {
				if (statSync(join(root, name, ".git")).isDirectory()) return join(root, name);
			} catch {}
		}
	}
	return undefined;
}

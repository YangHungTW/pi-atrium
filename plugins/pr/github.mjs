#!/usr/bin/env node
// GitHub (github.com or Enterprise), through the gh CLI and its login.
import { rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main, run } from "./_lib.mjs";

await main({
	create_pr({ dir, base, head, title, body }) {
		const file = join(tmpdir(), `pi-atrium-pr-${process.pid}-${Date.now()}.md`);
		writeFileSync(file, body ?? "", { mode: 0o600 });
		try {
			const out = run("gh", ["pr", "create", "--base", base, "--head", head, "--title", title, "--body-file", file], { cwd: dir });
			const url = out.trim().split("\n").filter(Boolean).at(-1) ?? "";
			if (!/^https?:\/\//.test(url)) throw new Error(`gh pr create 沒有回傳網址：${out.trim()}`);
			return { url };
		} finally {
			rmSync(file, { force: true });
		}
	},
	pr_status({ dir, url }) {
		const state = run("gh", ["pr", "view", url, "--json", "state", "-q", ".state"], { cwd: dir }).trim();
		return { state };
	},
});

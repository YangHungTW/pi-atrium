#!/usr/bin/env node
// GitLab (gitlab.com or self-hosted), through the glab CLI and its login (glab auth login).
import { main, prNumber, run } from "./_lib.mjs";

const STATE = { opened: "OPEN", locked: "OPEN", merged: "MERGED", closed: "CLOSED" };

await main({
	create_pr({ dir, base, head, title, body }) {
		const out = run(
			"glab",
			["api", "--method", "POST", "projects/:id/merge_requests", "-f", `source_branch=${head}`, "-f", `target_branch=${base}`, "-f", `title=${title}`, "-f", `description=${body ?? ""}`],
			{ cwd: dir },
		);
		const url = JSON.parse(out).web_url;
		if (!url) throw new Error(`GitLab 沒有回傳 MR 網址：${out.slice(0, 300)}`);
		return { url };
	},
	pr_status({ dir, url }) {
		const iid = prNumber(url, /\/merge_requests\/(\d+)/);
		const mr = JSON.parse(run("glab", ["api", `projects/:id/merge_requests/${iid}`], { cwd: dir }));
		return { state: STATE[mr.state] ?? String(mr.state).toUpperCase() };
	},
});

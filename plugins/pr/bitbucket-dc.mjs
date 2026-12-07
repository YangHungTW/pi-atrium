#!/usr/bin/env node
// Bitbucket Data Center / Server (self-hosted), REST API 1.0 with an HTTP access token:
//   BITBUCKET_DC_TOKEN=...           (repository write)
// The server address comes from the project setting { "provider": { "name": "bitbucket-dc", "url": "https://bitbucket.example.com" } },
// or https://<host of the git remote>.
import { http, main, needCredential, parseRemote, prNumber } from "./_lib.mjs";

const STATE = { OPEN: "OPEN", MERGED: "MERGED", DECLINED: "CLOSED" };

function repo(remote, options) {
	const { host, path } = parseRemote(remote);
	const parts = path.replace(/^scm\//, "").split("/");
	if (parts.length !== 2) throw new Error(`看不懂 Bitbucket repo：${remote}`);
	const [project, slug] = parts;
	const key = project.startsWith("~") ? project : project.toUpperCase();
	const base = (options?.url ?? `https://${host}`).replace(/\/+$/, "");
	return `${base}/rest/api/1.0/projects/${encodeURIComponent(key)}/repos/${encodeURIComponent(slug)}`;
}

const auth = () => ({ Authorization: `Bearer ${needCredential("BITBUCKET_DC_TOKEN", "Bitbucket HTTP access token")}` });

await main({
	async create_pr({ remote, base, head, title, body, options }) {
		const pr = await http("POST", `${repo(remote, options)}/pull-requests`, {
			headers: auth(),
			body: { title, description: body ?? "", fromRef: { id: `refs/heads/${head}` }, toRef: { id: `refs/heads/${base}` } },
		});
		const url = pr.links?.self?.[0]?.href;
		if (!url) throw new Error("Bitbucket 沒有回傳 PR 網址");
		return { url };
	},
	async pr_status({ remote, url, options }) {
		const id = prNumber(url, /\/pull-requests\/(\d+)/);
		const pr = await http("GET", `${repo(remote, options)}/pull-requests/${id}`, { headers: auth() });
		return { state: STATE[pr.state] ?? pr.state };
	},
});

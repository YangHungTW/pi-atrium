#!/usr/bin/env node
// Bitbucket Cloud (bitbucket.org), REST API 2.0 with an Atlassian API token:
//   BITBUCKET_EMAIL=you@example.com
//   BITBUCKET_API_TOKEN=...          (scopes: read and write pull requests)
import { http, main, needCredential, parseRemote, prNumber } from "./_lib.mjs";

const API = process.env.PI_ATRIUM_BITBUCKET_API ?? "https://api.bitbucket.org/2.0";
const STATE = { OPEN: "OPEN", MERGED: "MERGED", DECLINED: "CLOSED", SUPERSEDED: "CLOSED" };

function auth() {
	const email = needCredential("BITBUCKET_EMAIL", "Bitbucket 帳號 email");
	const token = needCredential("BITBUCKET_API_TOKEN", "Bitbucket API token");
	return { Authorization: `Basic ${Buffer.from(`${email}:${token}`).toString("base64")}` };
}

function repo(remote) {
	const { path } = parseRemote(remote);
	const [workspace, slug] = path.split("/");
	if (!workspace || !slug) throw new Error(`看不懂 Bitbucket repo：${remote}`);
	return `${API}/repositories/${encodeURIComponent(workspace)}/${encodeURIComponent(slug)}`;
}

await main({
	async create_pr({ remote, base, head, title, body }) {
		const pr = await http("POST", `${repo(remote)}/pullrequests`, {
			headers: auth(),
			body: { title, description: body ?? "", source: { branch: { name: head } }, destination: { branch: { name: base } } },
		});
		const url = pr.links?.html?.href;
		if (!url) throw new Error("Bitbucket 沒有回傳 PR 網址");
		return { url };
	},
	async pr_status({ remote, url }) {
		const id = prNumber(url, /\/pull-requests\/(\d+)/);
		const pr = await http("GET", `${repo(remote)}/pullrequests/${id}`, { headers: auth() });
		return { state: STATE[pr.state] ?? pr.state };
	},
});

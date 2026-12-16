/**
 * prompt-cache: tell pi how long Claude's prompt cache lives on Amazon Bedrock and OpenRouter.
 *
 * pi keeps an idle prompt cache warm (setting cacheWarming) only for models whose catalog entry declares
 * promptCache: the cache lifetime of the short and long retention tiers. pi's catalog declares it for Claude on
 * Anthropic's own API, not on Bedrock or OpenRouter, though both cache Claude the same way (5 minutes, 1 hour
 * with PI_CACHE_RETENTION=long). install.sh adds it for the role models in atrium.env, in models.json's
 * providers.<provider>.modelOverrides.<model id>.promptCache, after asking. A promptCache already there is never
 * changed; the rest of models.json stays as it is.
 *
 * CLI (install.sh): prompt-cache-cli.ts plan|apply MODELS_JSON PROVIDER MODEL...
 *   PROVIDER is atrium.env's PI_ATRIUM_PROVIDER ("" when each model is provider/model).
 *   plan prints one line per model it would add (provider<TAB>id), apply adds them and prints the same.
 *   A models.json that is not a JSON object: exit 3, nothing written.
 */
/** Anthropic's lifetimes, in seconds, for pi's short and long retention tiers. */
export const CLAUDE_PROMPT_CACHE = { short: 300, long: 3600 } as const;

/** A model whose cache lifetime pi's catalog leaves out: Claude on Bedrock (ids like us.anthropic.claude-…, not
 * application inference profile ARNs, which do not name the model) or on OpenRouter (anthropic/claude-…). */
export function needsPromptCache(provider: string, id: string): boolean {
	if (provider === "amazon-bedrock") return /^([a-z]+\.)?anthropic\.claude-/.test(id);
	if (provider === "openrouter") return /^~?anthropic\/claude-/.test(id);
	return false;
}

/** provider and model id as the launchers pass them: --provider PROVIDER --model MODEL, else MODEL is provider/id. */
export function splitModel(provider: string, model: string): { provider: string; id: string } | null {
	if (!model) return null;
	if (provider) return { provider, id: model };
	const slash = model.indexOf("/");
	return slash > 0 && slash < model.length - 1 ? { provider: model.slice(0, slash), id: model.slice(slash + 1) } : null;
}

export type Json = Record<string, unknown>;
export const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);

/** The models to add promptCache for: Claude on Bedrock or OpenRouter, once each, without one in models.json yet. */
export function plan(modelsJson: Json, provider: string, models: string[]): { provider: string; id: string }[] {
	const out: { provider: string; id: string }[] = [];
	for (const m of models) {
		const s = splitModel(provider, m);
		if (!s || !needsPromptCache(s.provider, s.id)) continue;
		if (out.some((o) => o.provider === s.provider && o.id === s.id)) continue;
		const providers = isObject(modelsJson.providers) ? modelsJson.providers : {};
		const p = isObject(providers[s.provider]) ? (providers[s.provider] as Json) : {};
		const overrides = isObject(p.modelOverrides) ? p.modelOverrides : {};
		const o = overrides[s.id];
		if (isObject(o) && o.promptCache !== undefined) continue;
		out.push(s);
	}
	return out;
}

/** modelsJson with promptCache added for each, every other field kept. */
export function apply(modelsJson: Json, add: { provider: string; id: string }[]): Json {
	const next: Json = { ...modelsJson };
	const providers: Json = isObject(next.providers) ? { ...next.providers } : {};
	for (const { provider, id } of add) {
		const p: Json = isObject(providers[provider]) ? { ...(providers[provider] as Json) } : {};
		const overrides: Json = isObject(p.modelOverrides) ? { ...p.modelOverrides } : {};
		const o: Json = isObject(overrides[id]) ? { ...(overrides[id] as Json) } : {};
		o.promptCache = { ...CLAUDE_PROMPT_CACHE };
		overrides[id] = o;
		p.modelOverrides = overrides;
		providers[provider] = p;
	}
	next.providers = providers;
	return next;
}

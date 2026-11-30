// One place c0upons asks a model for text or JSON.
//
// @profullstack/ai-providers sends every call to the c0mpute peer network
// first and falls back to OpenAI / Anthropic (alternating) only when their
// keys are set. The shared Anthropic key is dead and the vendors are not being
// topped up, so c0mpute is the provider that normally answers. Peer nodes are
// slower than a vendor (tens of seconds to minutes); callers that a person or
// a webhook sender waits on must budget for that.
//
// Env: C0MPUTE_API_KEY (account key), C0MPUTE_TIMEOUT_MS, C0MPUTE_MODELS,
// C0MPUTE_DISABLED=1, OPENAI_API_KEY, ANTHROPIC_API_KEY.
//
// No framework imports, so the Node tests can load it with type stripping.
import { generateObject, getAi, ProviderError, AllProvidersFailedError } from '@profullstack/ai-providers';

export { getAi, ProviderError, AllProvidersFailedError };

/** JSON matching `jsonSchema`, from whichever provider answers first. */
export async function aiJson<T = unknown>(opts: {
  user: string;
  jsonSchema: Record<string, unknown>;
  system?: string;
  name?: string;
  maxTokens?: number;
  timeoutMs?: number;
  feature: string;
}): Promise<{ object: T; provider: string; model: string }> {
  const r = await generateObject<T>({
    ...(opts.system ? { system: opts.system } : {}),
    user: opts.user,
    jsonSchema: opts.jsonSchema,
    ...(opts.name ? { name: opts.name } : {}),
    maxTokens: opts.maxTokens ?? 2048,
    ...(opts.timeoutMs ? { timeoutMs: opts.timeoutMs } : {}),
    feature: opts.feature,
  });
  return { object: r.object, provider: r.provider, model: r.model };
}

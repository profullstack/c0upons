// One place c0upons asks a model for text or JSON.
//
// @profullstack/ai-providers sends every call to the c0mpute peer network, and
// this router has
// no paid vendor behind it, whatever keys are set. Peer nodes are
// slower than a vendor (tens of seconds to minutes); callers that a person or
// a webhook sender waits on must budget for that.
//
// Env: C0MPUTE_API_KEY (account key), C0MPUTE_TIMEOUT_MS, C0MPUTE_MODELS,
// C0MPUTE_DISABLED=1.
//
// No framework imports, so the Node tests can load it with type stripping.
import { createAiProviders, type AiRouter } from '@profullstack/ai-providers';

// Made on first use, so the env a test or a deploy sets is the one it reads.
let router: AiRouter | undefined;
const c0mpute = () => (router ??= createAiProviders({ paidFallback: false }));

/** JSON matching `jsonSchema`, from c0mpute. */
export async function aiJson<T = unknown>(opts: {
  user: string;
  jsonSchema: Record<string, unknown>;
  system?: string;
  name?: string;
  maxTokens?: number;
  timeoutMs?: number;
  feature: string;
}): Promise<{ object: T; provider: string; model: string }> {
  const r = await c0mpute().generateObject<T>({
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

import { createHash } from 'node:crypto';

import { listProviderModels } from '../../integrations/provider-models.js';

/**
 * Models an administrator-configured external provider actually serves.
 *
 * The CLI's own model detection reports whatever its local config holds - for a
 * freshly pointed OpenCode that is a single `default` entry, which the BYOK run
 * path refuses because it has no model id to send upstream. Asking the provider
 * for its catalog is the only way the picker can offer something runnable.
 */
export interface ExternalModelOption {
  modelKey: string;
  name: string;
}

const CACHE_TTL_MS = 5 * 60_000;
const cache = new Map<string, { at: number; models: ExternalModelOption[] }>();

export async function listExternalProviderModels(input: {
  agentId: string;
  protocol: 'openai' | 'anthropic';
  baseUrl: string;
  apiKey: string;
}): Promise<ExternalModelOption[]> {
  const baseUrl = input.baseUrl.trim().replace(/\/+$/u, '');
  const apiKey = input.apiKey.trim();
  if (!baseUrl || !apiKey) return [];

  // The key itself never becomes a cache key; a digest is enough to separate two
  // credentials pointing at the same host.
  const fingerprint = createHash('sha256').update(apiKey).digest('hex').slice(0, 12);
  const cacheKey = [input.agentId, input.protocol, baseUrl, fingerprint].join('|');
  const cached = cache.get(cacheKey);
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.models;

  // The picker waits on this call, so it gets a shorter budget than a run does.
  // A provider slower than this is reported as no listing and retried next open.
  const response = await listProviderModels({
    protocol: input.protocol,
    baseUrl,
    apiKey,
    signal: AbortSignal.timeout(4_000),
  }).catch(() => null);

  const models = response?.ok && Array.isArray(response.models)
    ? response.models
        .map((model) => ({
          modelKey: String(model.id ?? '').trim(),
          name: String(model.label ?? model.id ?? '').trim(),
        }))
        .filter((model) => model.modelKey.length > 0
          && model.modelKey.toLowerCase() !== 'default')
    : [];

  // Only a successful listing is cached; a provider that was down is retried on
  // the next open rather than leaving the picker empty for five minutes.
  if (models.length > 0) cache.set(cacheKey, { at: Date.now(), models });
  return models;
}

export function clearExternalModelCache(): void {
  cache.clear();
}
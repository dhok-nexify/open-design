/** @module nextore/agents/policy-runtime */
import type { NextoreAgentPolicy, NextoreAgentProtocol } from './policy.js';
import type { NextoreModelSource } from '@open-design/contracts';
import {
  createNextoreAgentPolicyCache,
  defaultNextoreAgentPolicy,
  type NextoreAgentPolicyCache,
  type NextoreAgentPolicyDeps,
} from './policy-cache.js';

/**
 * Process-wide handle on the administrator's agent allowlist.
 *
 * Three very different places need the same answer — the `/api/agents` probe,
 * the run admission gate, and the run starter that has to point an
 * administrator-added runtime at the platform endpoint. They sit in upstream
 * route modules that must not learn about the NexTore module, so a single
 * configured cache keeps one truth without threading a dependency through each.
 */
let cache: NextoreAgentPolicyCache | null = null;
let fallback: NextoreAgentPolicy = defaultNextoreAgentPolicy();

export function configureNextoreAgentPolicy(deps: NextoreAgentPolicyDeps): void {
  cache = createNextoreAgentPolicyCache(deps);
  fallback = defaultNextoreAgentPolicy(deps.options);
}

/** Test seam: drop the configured policy so the next read falls back to the default. */
export function resetNextoreAgentPolicy(): void {
  cache = null;
  fallback = defaultNextoreAgentPolicy();
}

/**
 * Drop the cached snapshot while keeping the configured loader.
 *
 * The module calls this right after an administrator saves its Agent page, so
 * the next run reads the new declaration instead of waiting out the TTL. It is
 * deliberately distinct from `resetNextoreAgentPolicy`: that one removes the
 * loader itself and is only a test seam.
 *
 * Returns whether a configured cache existed; `false` means this process never
 * had a policy to refresh (upstream edition, or no module client).
 */
export function invalidateNextoreAgentPolicy(): boolean {
  if (!cache) return false;
  cache.reset();
  return true;
}

export async function nextoreAgentPolicy(
  accessToken?: string | null,
): Promise<NextoreAgentPolicy> {
  if (!cache) return fallback;
  return cache.snapshot(accessToken);
}

export async function enabledNextoreAgentIds(
  accessToken?: string | null,
): Promise<ReadonlySet<string>> {
  if (!cache) return fallback.enabled;
  return cache.enabled(accessToken);
}

/** How an enabled runtime reaches the platform model surface. */
export interface NextoreAgentBroker {
  protocol: NextoreAgentProtocol;
  /** Credential sources the administrator allowed for this runtime. */
  sources: ReadonlySet<NextoreModelSource>;
  /**
   * Surface template the administrator published for this protocol, when the
   * protocol needs one; `null` for protocols the run provider already resolved.
   */
  endpointTemplate: string | null;
}

/**
 * The broker an enabled runtime was declared with, or null when the runtime is
 * not part of the allowlist.
 *
 * Null is not an error: the caller uses it to decide whether it may hand the
 * platform endpoint to that process. The built-in runtime answers `openai-chat`
 * so a caller never has to special-case it.
 */
export async function nextoreAgentBroker(
  accessToken: string | null | undefined,
  agentId: string | null | undefined,
): Promise<NextoreAgentBroker | null> {
  const id = typeof agentId === 'string' ? agentId.trim() : '';
  if (!id) return null;
  const policy = await nextoreAgentPolicy(accessToken);
  const protocol = policy.protocols.get(id);
  if (!protocol) return null;
  return {
    protocol,
    sources: policy.sources.get(id) ?? new Set(['platform'] as const),
    endpointTemplate: policy.endpoints.get(protocol) ?? null,
  };
}

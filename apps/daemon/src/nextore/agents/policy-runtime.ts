/** @module nextore/agents/policy-runtime */
import { DEFAULT_NEXTORE_AGENT_ID } from './policy.js';
import {
  createNextoreAgentPolicyCache,
  type NextoreAgentPolicyCache,
  type NextoreAgentPolicyDeps,
} from './policy-cache.js';

/**
 * Process-wide handle on the administrator's agent allowlist.
 *
 * Two very different places need the same answer — the `/api/agents` probe and
 * the run admission gate — and they sit in upstream route modules that must not
 * learn about the NexTore module. A single configured cache keeps one truth
 * without threading a dependency through both.
 */
let cache: NextoreAgentPolicyCache | null = null;

export function configureNextoreAgentPolicy(deps: NextoreAgentPolicyDeps): void {
  cache = createNextoreAgentPolicyCache(deps);
}

/** Test seam: drop the configured policy so the next read falls back to the default. */
export function resetNextoreAgentPolicy(): void {
  cache = null;
}

export async function enabledNextoreAgentIds(
  accessToken?: string | null,
): Promise<ReadonlySet<string>> {
  if (!cache) return new Set<string>([DEFAULT_NEXTORE_AGENT_ID]);
  return cache.enabled(accessToken);
}

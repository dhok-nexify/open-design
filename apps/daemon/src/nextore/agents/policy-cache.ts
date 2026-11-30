/** @module nextore/agents/policy-cache */
import {
  resolveNextoreAgentPolicy,
  type NextoreAgentPolicy,
  type NextoreAgentPolicyOptions,
  type NextoreAgentPolicySource,
} from './policy.js';

export interface NextoreAgentPolicyDeps {
  /**
   * Read the administrator's declaration from the module for one access token.
   * Both the runtimes and the surfaces they may use, so one round trip answers
   * everything the run path needs.
   */
  load: (accessToken: string) => Promise<NextoreAgentPolicySource>;
  /** Fallback surfaces for a module that does not publish them. */
  options?: NextoreAgentPolicyOptions;
  /** How long a resolved policy may be reused. Defaults to 60 seconds. */
  ttlMs?: number;
  now?: () => number;
}

export interface NextoreAgentPolicyCache {
  snapshot(accessToken: string | null | undefined): Promise<NextoreAgentPolicy>;
  enabled(accessToken: string | null | undefined): Promise<ReadonlySet<string>>;
  reset(): void;
}

/**
 * Cache one resolved policy.
 *
 * The declaration is a global administrator setting, so a short TTL is enough
 * and per-request reads would add a module round trip to every run. A failure
 * to read it never widens the policy: with no successful read the answer is the
 * built-in runtime alone.
 *
 * The snapshot carries the protocol of each enabled runtime as well as the
 * allowlist, because the run starter needs the protocol to point the runtime at
 * the platform endpoint and must not re-read the module to learn it.
 */
export function createNextoreAgentPolicyCache(deps: NextoreAgentPolicyDeps): NextoreAgentPolicyCache {
  const fallback = resolveNextoreAgentPolicy([], deps.options);
  let cached: { policy: NextoreAgentPolicy; at: number } | null = null;
  let inFlight: Promise<NextoreAgentPolicy> | null = null;

  const snapshot = async (accessToken: string | null | undefined) => {
    if (!accessToken) return fallback;
    const now = deps.now ?? Date.now;
    if (cached && now() - cached.at < (deps.ttlMs ?? 60_000)) return cached.policy;
    if (inFlight) return inFlight;

    inFlight = (async () => {
      try {
        const declared = await deps.load(accessToken);
        const policy = resolveNextoreAgentPolicy(declared, deps.options);
        cached = { policy, at: now() };
        return policy;
      } catch {
        // Fail closed. A stale positive is still bounded by the TTL, so it is
        // safer than widening to every runtime because NexTore blinked.
        return cached?.policy ?? fallback;
      } finally {
        inFlight = null;
      }
    })();
    return inFlight;
  };

  return {
    snapshot,
    async enabled(accessToken) {
      return (await snapshot(accessToken)).enabled;
    },
    reset() {
      cached = null;
      inFlight = null;
    },
  };
}

/** The snapshot used when no policy is configured at all (upstream, or tests). */
export function defaultNextoreAgentPolicy(
  options: NextoreAgentPolicyOptions = {},
): NextoreAgentPolicy {
  return resolveNextoreAgentPolicy([], options);
}

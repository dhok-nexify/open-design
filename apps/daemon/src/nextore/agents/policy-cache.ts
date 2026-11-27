/** @module nextore/agents/policy-cache */
import {
  DEFAULT_NEXTORE_AGENT_ID,
  resolveEnabledAgentIds,
  type NextoreAgentDeclaration,
} from './policy.js';

export interface NextoreAgentPolicyDeps {
  /** Read the administrator's declaration from the module for one access token. */
  load: (accessToken: string) => Promise<readonly NextoreAgentDeclaration[]>;
  /** How long a resolved policy may be reused. Defaults to 60 seconds. */
  ttlMs?: number;
  now?: () => number;
}

export interface NextoreAgentPolicyCache {
  enabled(accessToken: string | null | undefined): Promise<ReadonlySet<string>>;
  reset(): void;
}

/**
 * Cache one resolved allowlist.
 *
 * The declaration is a global administrator setting, so a short TTL is enough
 * and per-request reads would add a module round trip to every run. A failure
 * to read it never widens the policy: with no successful read the answer is the
 * built-in runtime alone.
 */
export function createNextoreAgentPolicyCache(deps: NextoreAgentPolicyDeps): NextoreAgentPolicyCache {
  const fallback: ReadonlySet<string> = new Set<string>([DEFAULT_NEXTORE_AGENT_ID]);
  let cached: { enabled: ReadonlySet<string>; at: number } | null = null;
  let inFlight: Promise<ReadonlySet<string>> | null = null;

  return {
    async enabled(accessToken) {
      if (!accessToken) return fallback;
      const now = deps.now ?? Date.now;
      if (cached && now() - cached.at < (deps.ttlMs ?? 60_000)) return cached.enabled;
      if (inFlight) return inFlight;

      inFlight = (async () => {
        try {
          const declared = await deps.load(accessToken);
          const enabled = resolveEnabledAgentIds(declared);
          cached = { enabled, at: now() };
          return enabled;
        } catch {
          // Fail closed. A stale positive is still bounded by the TTL, so it is
          // safer than widening to every runtime because NexTore blinked.
          return cached?.enabled ?? fallback;
        } finally {
          inFlight = null;
        }
      })();
      return inFlight;
    },
    reset() {
      cached = null;
      inFlight = null;
    },
  };
}

import type { Edition } from '@open-design/contracts';

import { BYOK_OPENCODE_AGENT_ID } from '../runtimes/byok-opencode.js';

/**
 * How the edition constrains the agent chosen for a run.
 *
 * - `null` — upstream: the request and the detection fallback decide.
 * - `{ agentId }` — the run must use this id. In the NexTore edition that is
 *   always the administrator's runtime; members have no picker, so a caller
 *   cannot override it.
 */
export type EditionAgentGate = null | { agentId: string };

/**
 * The NexTore edition runs the daemon-owned BYOK OpenCode runtime unless an
 * administrator chose another runtime on the module's Agent page.
 *
 * `allowedAgentIds` and `defaultAgentId` come from the resolved policy (see
 * `nextore/agents/policy.ts`); omitting them keeps the historical
 * single-runtime behavior, which is also what a daemon that could not read the
 * policy falls back to.
 */
export function editionAgentGate(
  edition: Edition,
  requested: string | null | undefined,
  allowedAgentIds?: ReadonlySet<string> | null,
  defaultAgentId?: string | null,
): EditionAgentGate {
  if (edition !== 'nextore') return null;

  const enabled = allowedAgentIds && allowedAgentIds.size > 0
    ? allowedAgentIds
    : new Set<string>([BYOK_OPENCODE_AGENT_ID]);

  // The administrator's choice is the installation's runtime: members no longer
  // pick one, so a request can only confirm it. The built-in runtime is also the
  // "no choice" answer — an older client that still names it gets the
  // administrator's runtime instead of a refusal.
  const chosen = typeof defaultAgentId === 'string' ? defaultAgentId.trim() : '';
  const effective = chosen && enabled.has(chosen) ? chosen : BYOK_OPENCODE_AGENT_ID;

  // Members have no runtime picker in this edition, so `requested` is at most a
  // stale value from a client that still remembered the removed picker. Running
  // the administrator's runtime and reporting it is the only outcome the member
  // can act on; refusing would leave them stuck with no UI to fix it.
  void requested;
  return { agentId: effective };
}

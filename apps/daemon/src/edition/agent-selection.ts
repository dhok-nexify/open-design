import type { Edition } from '@open-design/contracts';

import { BYOK_OPENCODE_AGENT_ID } from '../runtimes/byok-opencode.js';

/**
 * How the edition constrains the agent chosen for a run.
 *
 * - `null` — upstream: the request and the detection fallback decide.
 * - `{ agentId }` — the run must use this id.
 * - `{ reject }` — the caller named a runtime this edition does not ship;
 *   answering 400 is better than silently running a different one, because the
 *   client would otherwise believe its chosen agent executed the task.
 */
export type EditionAgentGate =
  | null
  | { agentId: string }
  | { reject: string };

/**
 * The NexTore edition runs the daemon-owned BYOK OpenCode runtime unless an
 * administrator enabled another runtime through the module's agent allowlist.
 *
 * `allowedAgentIds` is the resolved allowlist (see `nextore/agents/policy.ts`);
 * omitting it keeps the historical single-runtime behavior, which is also what
 * a daemon that could not read the policy falls back to.
 */
export function editionAgentGate(
  edition: Edition,
  requested: string | null | undefined,
  allowedAgentIds?: ReadonlySet<string> | null,
): EditionAgentGate {
  if (edition !== 'nextore') return null;

  const enabled = allowedAgentIds && allowedAgentIds.size > 0
    ? allowedAgentIds
    : new Set<string>([BYOK_OPENCODE_AGENT_ID]);

  // The built-in runtime is the edition's own execution path, so it is always a
  // legal target even when the declaration forgot to name it.
  const trimmed = requested?.trim();
  if (trimmed && trimmed !== BYOK_OPENCODE_AGENT_ID && !enabled.has(trimmed)) {
    return { reject: trimmed };
  }
  return { agentId: trimmed || BYOK_OPENCODE_AGENT_ID };
}

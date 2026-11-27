/** @module nextore/agents/policy */
import { BYOK_OPENCODE_AGENT_ID } from '../../runtimes/byok-opencode.js';

/**
 * Agent policy for the NexTore edition.
 *
 * An administrator declares, in the Designer module's settings, which agent
 * runtimes they are willing to expose and which protocol each one speaks. The
 * daemon does not trust that declaration blindly: a runtime is only enabled
 * when its declared protocol is one this build can actually broker.
 *
 * The built-in `byok-opencode` runtime is always enabled. It is the edition's
 * own execution path — the one that keeps model traffic on the NexTore Prompt
 * API — so a wrong or empty declaration can never leave Designer without a way
 * to run.
 */

export const DEFAULT_NEXTORE_AGENT_ID = BYOK_OPENCODE_AGENT_ID;

/**
 * Protocols this daemon can broker today.
 *
 * `anthropic-messages` and `acp` are accepted *declarations* (the module stores
 * them so an administrator can express intent and the settings page can report
 * it), but they are not enabled: the Anthropic gateway and the ACP bridge are a
 * separate project. Enabling them here would advertise a runtime that then
 * fails at spawn time, which is exactly the "false entry point" the allowlist
 * exists to prevent.
 */
export const SUPPORTED_NEXTORE_AGENT_PROTOCOLS: readonly string[] = ['openai-chat'];

export interface NextoreAgentDeclaration {
  agentId: string;
  protocol: string;
  /** The module's own verdict; a caller may not upgrade it by omitting the field. */
  supported?: boolean;
}

export interface NextoreAgentsResponse {
  agents?: NextoreAgentDeclaration[];
  defaultAgentId?: string;
  supportedProtocols?: string[];
}

export function isSupportedNextoreAgentProtocol(protocol: string | null | undefined): boolean {
  const normalized = typeof protocol === 'string' ? protocol.trim().toLowerCase() : '';
  return normalized.length > 0 && SUPPORTED_NEXTORE_AGENT_PROTOCOLS.includes(normalized);
}

/**
 * The ids a run may name, derived from the administrator's declaration.
 *
 * Anything not enabled here is refused rather than silently substituted: a
 * caller that asked for `claude` must learn the capability is absent.
 */
export function resolveEnabledAgentIds(
  declared: readonly NextoreAgentDeclaration[] | null | undefined,
): ReadonlySet<string> {
  const enabled = new Set<string>([DEFAULT_NEXTORE_AGENT_ID]);
  for (const entry of declared ?? []) {
    const agentId = typeof entry?.agentId === 'string' ? entry.agentId.trim() : '';
    if (!agentId) continue;
    // The module marks entries it knows this daemon cannot broker yet.
    if (entry.supported === false) continue;
    if (!isSupportedNextoreAgentProtocol(entry.protocol)) continue;
    enabled.add(agentId);
  }
  return enabled;
}

/** The ids an administrator declared but this build cannot run, for diagnostics. */
export function listRefusedAgentDeclarations(
  declared: readonly NextoreAgentDeclaration[] | null | undefined,
): NextoreAgentDeclaration[] {
  return (declared ?? []).filter((entry) => {
    const agentId = typeof entry?.agentId === 'string' ? entry.agentId.trim() : '';
    if (!agentId) return false;
    return entry.supported === false || !isSupportedNextoreAgentProtocol(entry.protocol);
  });
}

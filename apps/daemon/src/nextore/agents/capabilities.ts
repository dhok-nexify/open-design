/** @module nextore/agents/capabilities */
import type { ByokChatProviderConfig, NextoreModelSource } from '@open-design/contracts';

import { agentCliGatewayKeys } from '../../app-config.js';
import { BYOK_OPENCODE_AGENT_ID } from '../../runtimes/byok-opencode.js';
import { PROFILE_BACKED_AGENT_IDS } from './profile-backed.js';
import { nextoreProtocolRefusal, type NextoreAgentProtocol } from './policy.js';

/**
 * Whether one credential source can serve one runtime right now, and why not.
 *
 * The NexTore edition ships one execution path but the upstream runtime list is
 * ~27 CLIs. Listing them all is only honest if each row says what it can
 * actually do, and that answer is derived rather than hand-curated:
 *
 * - `external` needs a gateway the CLI honours. The daemon already declares
 *   which agents accept a base URL plus a credential (the same allowlist that
 *   decides which settings keys survive a write), so that map is the truth.
 * - Some runtimes carry their provider inside a profile the daemon provisions;
 *   they are listed explicitly because no environment pair describes them.
 * - Anything else authenticates through its own vendor login, which this
 *   edition does not offer, and says so instead of presenting a control that
 *   would fail.
 */

export interface NextoreRuntimeSourceSupport {
  available: boolean;
  /** Stable lower-snake reason when `available` is false. */
  reason?: string;
}

export type NextoreRuntimeSourceMap = Record<
  NextoreModelSource,
  NextoreRuntimeSourceSupport
>;

const pick = (env: Record<string, string>, keys: readonly string[]): string => {
  for (const key of keys) {
    const value = env[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return '';
};

export function nextoreExternalSupport(
  agentId: string,
  env: Record<string, string>,
): NextoreRuntimeSourceSupport {
  if (PROFILE_BACKED_AGENT_IDS.has(agentId)) return { available: true };
  const keys = agentCliGatewayKeys(agentId);
  if (!keys) return { available: false, reason: 'vendor_login_required' };
  const baseUrl = pick(env, keys.baseUrl);
  const apiKey = pick(env, keys.auth);
  return baseUrl && apiKey
    ? { available: true }
    : { available: false, reason: 'external_provider_not_configured' };
}

/**
 * The installed external pair for one runtime, or null when none is set.
 *
 * A profile-backed runtime takes the installation's OpenAI-compatible channel
 * through the same two variables a gateway runtime reads, so the answer is
 * derived once here and both consumers stay in step.
 */
function externalProviderPair(
  agentId: string,
  env: Record<string, string>,
): { protocol: 'openai'; baseUrl: string; apiKey: string } | null {
  if (PROFILE_BACKED_AGENT_IDS.has(agentId)) {
    const baseUrl = pick(env, ['OPENAI_BASE_URL', 'OPENAI_API_BASE']);
    const apiKey = pick(env, ['OPENAI_API_KEY']);
    return baseUrl && apiKey ? { protocol: 'openai', baseUrl, apiKey } : null;
  }
  const keys = agentCliGatewayKeys(agentId);
  if (!keys) return null;
  const baseUrl = pick(env, keys.baseUrl);
  const apiKey = pick(env, keys.auth);
  return baseUrl && apiKey ? { protocol: 'openai', baseUrl, apiKey } : null;
}

/**
 * The run-scoped provider an external OpenAI-shaped runtime needs.
 *
 * The built-in runtime and the profile-backed ones (pi, DeepSeek Harness) all
 * reach an OpenAI-compatible endpoint, so they share one answer: the adapter
 * either builds the child configuration from it or writes it into the
 * runtime's own provider file before spawning. Anthropic-shaped runtimes read
 * the environment directly, so they correctly report no provider here.
 */
export function nextoreExternalProvider(
  agentId: string,
  env: Record<string, string>,
  modelKey: string,
): ByokChatProviderConfig | null {
  if (agentId !== BYOK_OPENCODE_AGENT_ID && !PROFILE_BACKED_AGENT_IDS.has(agentId)) return null;
  const pair = externalProviderPair(agentId, env);
  if (!pair) return null;
  return { protocol: 'openai', apiKey: pair.apiKey, baseUrl: pair.baseUrl, model: modelKey };
}

export function nextorePlatformSupport(
  protocol: NextoreAgentProtocol | null,
  endpoints: ReadonlyMap<NextoreAgentProtocol, string>,
  agentId?: string | null,
): NextoreRuntimeSourceSupport {
  // A profile-backed runtime is bridged by writing its own provider config
  // (see profile-platform-bridge), so the module's protocol verdict does not
  // apply: it reaches the same platform gateway Claude and OpenCode use.
  if (agentId && PROFILE_BACKED_AGENT_IDS.has(agentId)) return { available: true };
  if (!protocol) return { available: false, reason: 'protocol_unsupported' };
  const refusal = nextoreProtocolRefusal(protocol, endpoints);
  return refusal ? { available: false, reason: refusal } : { available: true };
}

export function nextoreRuntimeSourceMap(
  agentId: string,
  env: Record<string, string>,
  protocol: NextoreAgentProtocol | null,
  endpoints: ReadonlyMap<NextoreAgentProtocol, string>,
): NextoreRuntimeSourceMap {
  return {
    platform: nextorePlatformSupport(protocol, endpoints, agentId),
    external: nextoreExternalSupport(agentId, env),
  };
}

export function isProfileBackedAgent(agentId: string): boolean {
  return PROFILE_BACKED_AGENT_IDS.has(agentId);
}

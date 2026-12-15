/** @module nextore/agents/policy */
import {
  isNextoreModelSource,
  type NextoreModelSource,
} from '@open-design/contracts';

import { BYOK_OPENCODE_AGENT_ID } from '../../runtimes/byok-opencode.js';
import { parseEndpointTemplate } from '../models/endpoint-template.js';
import { parseNextoreInstallables } from './install.js';
import { nextoreRuntimeBringsOwnProvider } from './profile-backed.js';

/**
 * Agent policy for the NexTore edition.
 *
 * An administrator declares, on the module's Agent page, which agent runtimes
 * they are willing to expose, which protocol each one speaks, and — for the
 * protocols whose surface is theirs to publish — where that surface lives. The
 * daemon does not trust the declaration blindly: a runtime is only enabled when
 * its declared protocol is one this build can broker *and* an endpoint for that
 * protocol is available.
 *
 * The built-in `byok-opencode` runtime is always enabled. It is the edition's
 * own execution path — the one that keeps model traffic on the NexTore Prompt
 * API — so a wrong or empty declaration can never leave Designer without a way
 * to run.
 */

export const DEFAULT_NEXTORE_AGENT_ID = BYOK_OPENCODE_AGENT_ID;

/**
 * Protocols the module may declare.
 *
 * `openai-chat` is brokered by the module's model endpoint and needs no extra
 * configuration. `anthropic-messages` is brokered only when an endpoint for it
 * is published: the daemon will not guess a path on the OpenAI endpoint and
 * speak Messages at it. `acp` has no broker at all — those runtimes execute
 * their own model calls, so pointing them at the platform needs per-agent
 * support that does not exist yet.
 */
export const NEXTORE_AGENT_PROTOCOLS = [
  'openai-chat',
  'anthropic-messages',
  // Google's generateContent surface, brokered the same way Messages is: the
  // module publishes the endpoint, the daemon injects it plus the member
  // credential, and the CLI runs in its gateway auth mode.
  'gemini-generate-content',
  'acp',
] as const;

export type NextoreAgentProtocol = (typeof NEXTORE_AGENT_PROTOCOLS)[number];

/** Why a declared runtime was not enabled; surfaced so the reason is answerable. */
export type NextoreAgentRefusalReason =
  /** The module itself marked the entry unsupported for this daemon. */
  | 'module_verdict'
  /** The declaration names a protocol this build does not know. */
  | 'protocol_unsupported'
  /** A brokered protocol whose surface the administrator has not published. */
  | 'endpoint_not_configured'
  /** A protocol that needs a bridge this build does not ship. */
  | 'bridge_unavailable';

export interface NextoreAgentDeclaration {
  agentId: string;
  protocol: string;
  /** The module's own verdict; a caller may not upgrade it by omitting the field. */
  supported?: boolean;
  /**
   * Credential sources the administrator allowed for this runtime. Omitted
   * means both, which keeps older modules usable while the setting rolls out.
   */
  sources?: string[];
}

/** One model surface the administrator published for a protocol. */
export interface NextoreProtocolEndpoint {
  protocol: string;
  baseUrl: string;
}

export interface NextoreAgentsResponse {
  agents?: NextoreAgentDeclaration[];
  defaultAgentId?: string;
  supportedProtocols?: string[];
  /** Surfaces published on the administrator's Agent page, read live. */
  protocolEndpoints?: NextoreProtocolEndpoint[];
  /** Pinned packages the administrator allows Designer to install. */
  installables?: { agentId: string; packageSpec?: string; package?: string }[];
}

/** Everything the module answers about the capability, in one read. */
export interface NextoreAgentPolicySource {
  agents?: readonly NextoreAgentDeclaration[] | null;
  /**
   * The one runtime this installation runs. The module resolves it from the
   * administrator's single choice on the Agent page; anything it does not
   * enable falls back to the built-in runtime.
   */
  defaultAgentId?: string | null;
  protocolEndpoints?: readonly NextoreProtocolEndpoint[] | null;
  /**
   * Pinned packages the administrator allows Designer to install, read from
   * the module. Anything unpinned is dropped here rather than rejected, so a
   * loose entry in the settings field cannot become an install target.
   */
  installables?: readonly { agentId: string; packageSpec?: string; package?: string }[] | null;
}

/**
 * Map the module's `/api/designer/agents` answer onto the policy source.
 *
 * Every field the module publishes has to survive this hop. Dropping one is not
 * cosmetic: when `defaultAgentId` was left behind, the allowlist still listed
 * the administrator's runtime while the run gate resolved to the built-in
 * runtime, so the page said one CLI and the run started another.
 *
 * A missing or malformed field becomes `null`/an empty list rather than being
 * trusted, and the resolver decides what that means.
 */
export function nextoreAgentPolicySourceFromResponse(
  response: NextoreAgentsResponse | null | undefined,
): NextoreAgentPolicySource {
  const answered = response ?? {};
  return {
    agents: Array.isArray(answered.agents) ? answered.agents : [],
    defaultAgentId: typeof answered.defaultAgentId === 'string' ? answered.defaultAgentId : null,
    protocolEndpoints: Array.isArray(answered.protocolEndpoints) ? answered.protocolEndpoints : [],
    installables: Array.isArray(answered.installables) ? answered.installables : [],
  };
}

/**
 * Deployment fallbacks for a module version that predates published endpoints.
 *
 * Not the primary source: an endpoint an administrator can change must live on
 * the page, not in a process environment that needs a restart to change.
 */
export interface NextoreAgentPolicyOptions {
  anthropicBaseUrl?: string | null;
}

export interface NextoreAgentRefusal {
  agentId: string;
  protocol: string;
  reason: NextoreAgentRefusalReason;
}

export interface NextoreAgentPolicy {
  /** The runtime every run of this installation uses; members cannot override it. */
  defaultAgentId: string;
  enabled: ReadonlySet<string>;
  /** Protocol of every enabled runtime; the built-in one is present too. */
  protocols: ReadonlyMap<string, NextoreAgentProtocol>;
  /** Credential sources each enabled runtime may use. */
  sources: ReadonlyMap<string, ReadonlySet<NextoreModelSource>>;
  /** Usable surface per protocol, already validated and normalized. */
  endpoints: ReadonlyMap<NextoreAgentProtocol, string>;
  /** agentId -> pinned package spec, for runtimes the administrator allows installing. */
  installables: ReadonlyMap<string, string>;
  refused: readonly NextoreAgentRefusal[];
}

export function normalizeNextoreAgentProtocol(
  protocol: string | null | undefined,
): NextoreAgentProtocol | null {
  const normalized = typeof protocol === 'string' ? protocol.trim().toLowerCase() : '';
  return (NEXTORE_AGENT_PROTOCOLS as readonly string[]).includes(normalized)
    ? normalized as NextoreAgentProtocol
    : null;
}

function normalizeSource(
  input: NextoreAgentPolicySource | readonly NextoreAgentDeclaration[] | null | undefined,
): NextoreAgentPolicySource {
  if (Array.isArray(input)) return { agents: input };
  return (input ?? {}) as NextoreAgentPolicySource;
}

/**
 * Merge the surfaces the module published with the deployment fallbacks.
 *
 * A malformed entry is dropped rather than thrown: it belongs to a remote
 * payload, and the run path must stay deterministic. A dropped surface simply
 * leaves its protocol unconfigured, which the refusal reason already explains.
 */
export function resolveProtocolEndpoints(
  source: NextoreAgentPolicySource,
  options: NextoreAgentPolicyOptions = {},
): ReadonlyMap<NextoreAgentProtocol, string> {
  const endpoints = new Map<NextoreAgentProtocol, string>();

  for (const entry of source.protocolEndpoints ?? []) {
    const protocol = normalizeNextoreAgentProtocol(entry?.protocol);
    if (protocol !== 'anthropic-messages' && protocol !== 'gemini-generate-content') continue;
    // `openai-chat` is resolved per run from the module endpoint, so a published
    // template for it would be ignored anyway; keep the map to what it can hold.
    if (endpoints.has(protocol)) continue;
    const parsed = parseEndpointTemplate(entry?.baseUrl);
    if (parsed.ok) endpoints.set(protocol, parsed.value);
  }

  const fallback = parseEndpointTemplate(options.anthropicBaseUrl);
  if (fallback.ok && !endpoints.has('anthropic-messages')) {
    endpoints.set('anthropic-messages', fallback.value);
  }

  return endpoints;
}

/**
 * The reason a known protocol cannot be brokered with these surfaces, or `null`
 * when it can. Kept as one function so the allowlist and the diagnostics can
 * never disagree about why a runtime is absent.
 */
export function nextoreProtocolRefusal(
  protocol: NextoreAgentProtocol,
  endpoints: ReadonlyMap<NextoreAgentProtocol, string>,
): NextoreAgentRefusalReason | null {
  if (protocol === 'openai-chat') return null;
  if (protocol === 'anthropic-messages') {
    return endpoints.has('anthropic-messages') ? null : 'endpoint_not_configured';
  }
  if (protocol === 'gemini-generate-content') {
    return endpoints.has('gemini-generate-content') ? null : 'endpoint_not_configured';
  }
  return 'bridge_unavailable';
}

/**
 * Resolve one module answer into the allowlist, the protocol per runtime, the
 * usable surfaces and the refusals with reasons.
 *
 * Anything not enabled here is refused rather than silently substituted: a
 * caller that asked for `claude` must learn the capability is absent.
 */
export function resolveNextoreAgentPolicy(
  input: NextoreAgentPolicySource | readonly NextoreAgentDeclaration[] | null | undefined,
  options: NextoreAgentPolicyOptions = {},
): NextoreAgentPolicy {
  const source = normalizeSource(input);
  const endpoints = resolveProtocolEndpoints(source, options);
  const enabled = new Set<string>([DEFAULT_NEXTORE_AGENT_ID]);
  const protocols = new Map<string, NextoreAgentProtocol>([
    [DEFAULT_NEXTORE_AGENT_ID, 'openai-chat'],
  ]);
  const sources = new Map<string, ReadonlySet<NextoreModelSource>>([
    [DEFAULT_NEXTORE_AGENT_ID, new Set(['platform', 'external'] as const)],
  ]);
  const installables = new Map<string, string>(
    parseNextoreInstallables(source.installables).map(
      (entry) => [entry.agentId, entry.packageSpec] as const,
    ),
  );
  const refused: NextoreAgentRefusal[] = [];

  for (const entry of source.agents ?? []) {
    const agentId = typeof entry?.agentId === 'string' ? entry.agentId.trim() : '';
    if (!agentId) continue;
    const protocol = normalizeNextoreAgentProtocol(entry.protocol);
    const agentSources = normalizeAgentSources(entry.sources);
    const protocolRefusal = protocol === null
      ? null
      : nextoreProtocolRefusal(protocol, endpoints);
    const refusal = entry.supported === false
      ? 'module_verdict' as const
      : protocol === null
        ? 'protocol_unsupported' as const
        // An external provider does not need the platform's Messages surface.
        // Keep the runtime admitted when at least that source is allowed; the
        // catalog will mark platform unavailable instead of hiding the agent.
        : protocolRefusal === 'endpoint_not_configured' && agentSources.has('external')
          ? null
            // An ACP runtime has no platform bridge, but one that carries its own
            // provider configuration (pi, deepseek-harness) is still runnable through
            // the external source. Refusing it here would hide a runtime the
            // administrator explicitly exposed; the catalog marks platform
            // unavailable instead, so the member sees the reason next to the switch.
            : protocolRefusal === 'bridge_unavailable' && nextoreRuntimeBringsOwnProvider(agentId)
              ? null
              : protocolRefusal;
    if (refusal !== null) {
      refused.push({ agentId, protocol: protocol ?? entry.protocol ?? '', reason: refusal });
      continue;
    }
    // A duplicate declaration must not downgrade an earlier usable one.
    if (protocols.has(agentId)) continue;
    enabled.add(agentId);
    protocols.set(agentId, protocol as NextoreAgentProtocol);
    sources.set(agentId, agentSources);
  }

  // The page offers one runtime, so the module publishes exactly one default.
  // A value this daemon cannot run is dropped rather than trusted: the built-in
  // runtime is the only answer that is always executable.
  const published = typeof source.defaultAgentId === 'string'
    ? source.defaultAgentId.trim()
    : '';
  const defaultAgentId = published && enabled.has(published)
    ? published
    : DEFAULT_NEXTORE_AGENT_ID;

  return { defaultAgentId, enabled, protocols, sources, endpoints, installables, refused };
}

const DEFAULT_AGENT_SOURCES: ReadonlySet<NextoreModelSource> = new Set(['platform', 'external']);

function normalizeAgentSources(value: unknown): ReadonlySet<NextoreModelSource> {
  if (!Array.isArray(value)) return DEFAULT_AGENT_SOURCES;
  const sources = new Set<NextoreModelSource>();
  for (const entry of value) {
    if (isNextoreModelSource(entry)) sources.add(entry);
  }
  return sources.size > 0 ? sources : DEFAULT_AGENT_SOURCES;
}

export function resolveEnabledAgentIds(
  input: NextoreAgentPolicySource | readonly NextoreAgentDeclaration[] | null | undefined,
  options: NextoreAgentPolicyOptions = {},
): ReadonlySet<string> {
  return resolveNextoreAgentPolicy(input, options).enabled;
}

/** The declarations an administrator made but this build cannot run, for diagnostics. */
export function listRefusedAgentDeclarations(
  input: NextoreAgentPolicySource | readonly NextoreAgentDeclaration[] | null | undefined,
  options: NextoreAgentPolicyOptions = {},
): readonly NextoreAgentRefusal[] {
  return resolveNextoreAgentPolicy(input, options).refused;
}

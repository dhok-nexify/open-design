/** @module nextore/models/platform-runtime-env */
import type { ByokChatProviderConfig } from '@open-design/contracts';

import type { NextoreAgentProtocol } from '../agents/policy.js';
import { fillEndpointTemplate, modelIdFromKey } from './endpoint-template.js';

/**
 * Environment contract between the edition and an administrator-added runtime.
 *
 * The edition has exactly one model source: the module's model endpoint,
 * authorized by the member's session token. A runtime the module declares as
 * brokered is, by definition, a runtime that reads its provider from the
 * environment — that is what makes the declaration brokered at all. Handing it
 * the same base URL, token and catalog key the built-in runtime gets is what
 * makes the member's tier/model choice apply to it, and what keeps model traffic
 * on the platform instead of falling back to that CLI's own vendor account.
 *
 * Two protocol families are wired:
 *
 * - `openai-chat` reads the module's OpenAI-compatible endpoint, whose address
 *   the run provider already resolved.
 * - `anthropic-messages` reads the Messages surface the administrator published
 *   for that protocol. It is configuration carried by the module, never a path
 *   guessed on the OpenAI endpoint.
 * - `gemini-generate-content` reads the Gemini surface the module publishes and
 *   switches the CLI into its gateway auth mode: `GOOGLE_GEMINI_BASE_URL` makes
 *   the CLI treat the URL as its API host, and `GEMINI_API_KEY` is the member's
 *   platform credential.
 *
 * `acp` has no adapter: those runtimes perform their own model calls, so the
 * policy refuses them instead of pretending to point them somewhere.
 */

/** Protocols this module knows how to inject an endpoint for. */
export type NextoreBrokeredProtocol = Extract<
  NextoreAgentProtocol,
  'openai-chat' | 'anthropic-messages' | 'gemini-generate-content'
>;

export interface NextoreRuntimeEndpoint {
  protocol: NextoreBrokeredProtocol;
  baseUrl: string;
  apiKey: string;
}

export interface NextoreRuntimeEndpointInput {
  protocol: NextoreAgentProtocol | null | undefined;
  /** Provider the edition resolved for this run (OpenAI-shaped, tier/model path). */
  provider: ByokChatProviderConfig | null | undefined;
  /**
   * Template the administrator published for this protocol on the module's Agent
   * page. Required for `anthropic-messages`, ignored for `openai-chat`.
   */
  endpointTemplate?: string | null;
  /** The catalog key of the run (`fast`, `expert`, `model:42`). */
  modelKey?: string | null;
  tier?: string | null;
}

export function nextoreRuntimeEndpoint(
  input: NextoreRuntimeEndpointInput,
): NextoreRuntimeEndpoint | null {
  const provider = input.provider;
  const apiKey = provider && typeof provider.apiKey === 'string' ? provider.apiKey.trim() : '';
  if (!apiKey) return null;

  if (input.protocol === 'openai-chat') {
    const baseUrl = provider && typeof provider.baseUrl === 'string' ? provider.baseUrl.trim() : '';
    return baseUrl ? { protocol: 'openai-chat', baseUrl, apiKey } : null;
  }

  if (input.protocol === 'anthropic-messages') {
    const template = typeof input.endpointTemplate === 'string' ? input.endpointTemplate.trim() : '';
    if (!template) return null;
    const baseUrl = fillEndpointTemplate(template, {
      tier: input.tier ?? null,
      modelId: modelIdFromKey(input.modelKey),
    }).trim();
    return baseUrl ? { protocol: 'anthropic-messages', baseUrl, apiKey } : null;
  }

  if (input.protocol === 'gemini-generate-content') {
    const template = typeof input.endpointTemplate === 'string' ? input.endpointTemplate.trim() : '';
    if (!template) return null;
    // The path is the model selector, so it must never be empty: a caller that
    // sent only a tier (no modelKey) still addresses that tier rather than a
    // placeholder the module would answer with a 404.
    const modelId = modelIdFromKey(input.modelKey) || (input.tier ?? '');
    const baseUrl = fillEndpointTemplate(template, {
      tier: input.tier ?? null,
      modelId,
    }).trim();
    return baseUrl ? { protocol: 'gemini-generate-content', baseUrl, apiKey } : null;
  }

  return null;
}

/**
 * Render the endpoint as child-process environment.
 *
 * `proxyUrlFor` lets the caller route the call through the daemon model proxy
 * when sandboxed egress owns it (NXD-P01), so the capability token — not the
 * session token — is what reaches the runtime in that mode.
 */
export function nextoreRuntimeEnv(
  endpoint: NextoreRuntimeEndpoint | null | undefined,
  proxyUrlFor?: (baseUrl: string) => string,
): Record<string, string> {
  if (!endpoint) return {};
  const baseUrl = proxyUrlFor ? proxyUrlFor(endpoint.baseUrl) : endpoint.baseUrl;
  if (!baseUrl) return {};

  if (endpoint.protocol === 'anthropic-messages') {
    // Gateways accept the bearer as `ANTHROPIC_AUTH_TOKEN`; the SDK also reads
    // `ANTHROPIC_API_KEY`, so both carry the same session-derived credential.
    return {
      ANTHROPIC_BASE_URL: baseUrl,
      ANTHROPIC_AUTH_TOKEN: endpoint.apiKey,
      ANTHROPIC_API_KEY: endpoint.apiKey,
    };
  }

  if (endpoint.protocol === 'gemini-generate-content') {
    // Setting the base URL is what selects the CLI's "gateway" auth type; the
    // API key is then only a credential to that gateway, never a Google one.
    return {
      GOOGLE_GEMINI_BASE_URL: baseUrl,
      GEMINI_API_KEY: endpoint.apiKey,
    };
  }

  return {
    OPENAI_BASE_URL: baseUrl,
    OPENAI_API_BASE: baseUrl,
    OPENAI_API_KEY: endpoint.apiKey,
  };
}

import type { Edition } from '@open-design/contracts';

import { parseEndpointTemplate } from './models/endpoint-template.js';

export interface NextoreConfig {
  baseUrl: string;
  oauthClientId: string;
  designerBaseUrl: string;
  secretFile: string;
  trustProxy: string | null;
  /**
   * Fallback Messages surface for a module that does not publish one yet.
   *
   * The primary source is the administrator's Agent page, read live through the
   * agent policy; this value is consulted only when the module answers without
   * a `anthropic-messages` surface. May contain `{tier}` / `{modelId}`.
   */
  anthropicBaseUrl?: string | null;
}

function required(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name]?.trim();
  if (!value) throw new Error(`${name} is required when OD_EDITION=nextore.`);
  return value;
}

function normalizeHttpUrl(name: string, value: string, requireOrigin = false): string {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error(`${name} must be an absolute http(s) URL.`);
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`${name} must use http or https.`);
  }
  if (parsed.username || parsed.password) {
    throw new Error(`${name} must not contain embedded credentials.`);
  }
  if (parsed.search || parsed.hash) {
    throw new Error(`${name} must not contain a query string or fragment.`);
  }
  if (requireOrigin && parsed.pathname !== '/' && parsed.pathname !== '') {
    throw new Error(`${name} must point to an origin without a path.`);
  }

  const pathname = parsed.pathname.replace(/\/+$/, '');
  return `${parsed.origin}${pathname}`;
}

/**
 * Optional Messages surface template.
 *
 * Only a fallback: the administrator publishes surfaces on the module's Agent
 * page and the daemon reads them live. This exists for a module version that
 * does not publish them yet, so it must fail fast on a malformed value rather
 * than silently disabling a protocol.
 */
const ANTHROPIC_BASE_URL = 'NEXTORE_ANTHROPIC_BASE_URL';

function readAnthropicBaseUrl(env: NodeJS.ProcessEnv): string | null {
  const raw = env[ANTHROPIC_BASE_URL];
  if (!raw?.trim()) return null;
  const parsed = parseEndpointTemplate(raw);
  if (parsed.ok) return parsed.value;
  switch (parsed.reason) {
    case 'scheme':
      throw new Error(`${ANTHROPIC_BASE_URL} must use http or https.`);
    case 'credentials':
      throw new Error(`${ANTHROPIC_BASE_URL} must not contain embedded credentials.`);
    case 'query':
      throw new Error(`${ANTHROPIC_BASE_URL} must not contain a query string or fragment.`);
    default:
      throw new Error(`${ANTHROPIC_BASE_URL} must be an absolute http(s) URL.`);
  }
}

/**
 * Read and validate the NexTore edition configuration at process startup.
 * Upstream does not require any NexTore settings, so it returns null.
 */
export function readNextoreConfig(
  env: NodeJS.ProcessEnv = process.env,
  edition: Edition,
): NextoreConfig | null {
  if (edition !== 'nextore') return null;

  return {
    baseUrl: normalizeHttpUrl('NEXTORE_BASE_URL', required(env, 'NEXTORE_BASE_URL'), true),
    oauthClientId: required(env, 'NEXTORE_OAUTH_CLIENT_ID'),
    designerBaseUrl: normalizeHttpUrl(
      'DESIGNER_BASE_URL',
      required(env, 'DESIGNER_BASE_URL'),
      true,
    ),
    secretFile: required(env, 'DESIGNER_SECRET_FILE'),
    trustProxy: env.TRUST_PROXY?.trim() || null,
    anthropicBaseUrl: readAnthropicBaseUrl(env),
  };
}

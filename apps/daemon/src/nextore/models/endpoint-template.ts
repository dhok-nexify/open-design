/** @module nextore/models/endpoint-template */

/**
 * One model surface an administrator publishes for a protocol.
 *
 * `{tier}` and `{modelId}` are the only placeholders: they let the operator
 * decide how a run's model is addressed (path segment, subdomain, whatever the
 * gateway needs) without the daemon inventing a path on someone else's server.
 */
export type EndpointTemplateProblem =
  | 'empty'
  | 'not_absolute'
  | 'scheme'
  | 'credentials'
  | 'query';

export type EndpointTemplateResult =
  | { ok: true; value: string }
  | { ok: false; reason: EndpointTemplateProblem };

const PLACEHOLDER = /\{(?:tier|modelId)\}/g;

/**
 * Validate an endpoint template without touching the stored value.
 *
 * The placeholders live in the path and `URL` percent-encodes braces, so the
 * structural checks run on a copy with the placeholders replaced; the returned
 * value keeps them intact. Two callers need this with different failure
 * handling: process configuration must fail fast, a module payload must be
 * dropped without taking a run down, so the reason is returned instead of thrown.
 */
export function parseEndpointTemplate(value: unknown): EndpointTemplateResult {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw) return { ok: false, reason: 'empty' };

  let parsed: URL;
  try {
    parsed = new URL(raw.replace(PLACEHOLDER, 'x'));
  } catch {
    return { ok: false, reason: 'not_absolute' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, reason: 'scheme' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, reason: 'credentials' };
  }
  if (parsed.search || parsed.hash) {
    return { ok: false, reason: 'query' };
  }
  return { ok: true, value: raw.replace(/\/+$/, '') };
}

/** The bare model id a catalog key addresses: `model:42` → `42`. */
export function modelIdFromKey(modelKey: string | null | undefined): string {
  const key = typeof modelKey === 'string' ? modelKey.trim() : '';
  if (!key) return '';
  const separator = key.indexOf(':');
  return separator === -1 ? key : key.slice(separator + 1);
}

/** Fill a validated template; a template without placeholders is used as-is. */
export function fillEndpointTemplate(
  template: string,
  variables: { tier?: string | null; modelId?: string | null },
): string {
  return template
    .replace(/\{tier\}/g, variables.tier ?? '')
    .replace(/\{modelId\}/g, variables.modelId ?? '');
}

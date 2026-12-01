import type { Edition } from '@open-design/contracts';

/**
 * App-config keys that carry host-level CLI authority.
 *
 * `agentCliEnv` decides which gateway every prompt is sent to and which
 * credential pays for it; `agentModels` is the daemon-side model default a run
 * falls back to. Neither is personal: on a shared Designer host one write
 * changes what every member's runs cost and where their data goes. Ordinary
 * preference keys stay member-writable; this list is the part that is not.
 */
export const NEXTORE_HOST_CONFIG_KEYS = [
  'agentCliEnv',
  'agentCliEnvIntent',
  'agentModels',
] as const;

export type NextoreHostConfigKey = (typeof NEXTORE_HOST_CONFIG_KEYS)[number];

/**
 * Whether the signed-in member administers Designer.
 *
 * The session carries rights in two places depending on how it was built:
 * directly on the session, and inside the member summary that
 * `/api/nextore/session` reads. Both are accepted here so an administrator is
 * never locked out of their own surface by which shape happened to be cached.
 * Anything else fails closed.
 */
export function nextoreSessionIsAdmin(session: unknown): boolean {
  const holder = session as {
    rights?: { admin?: unknown };
    member?: { rights?: { admin?: unknown } };
  } | undefined;
  return holder?.rights?.admin === true || holder?.member?.rights?.admin === true;
}

/** Which host-authority keys an incoming app-config payload tries to change. */
export function nextoreHostConfigKeysIn(payload: unknown): NextoreHostConfigKey[] {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return [];
  return NEXTORE_HOST_CONFIG_KEYS.filter(
    (key) => Object.prototype.hasOwnProperty.call(payload, key),
  );
}

/**
 * Drop the host-authority keys from a read for a non-admin caller.
 *
 * The values are credentials and a shared host setting, not something a member
 * can act on. Omitting them is deliberate: `PUT /api/app-config` merges per
 * key, so a client that never saw them cannot echo them back and clear a
 * configured provider.
 */
export function withoutNextoreHostConfig(config: unknown): unknown {
  if (!config || typeof config !== 'object' || Array.isArray(config)) return config;
  const next = { ...(config as Record<string, unknown>) };
  for (const key of NEXTORE_HOST_CONFIG_KEYS) delete next[key];
  return next;
}

/** Whether a run's project mutation must pass the project authorizer. */
export function requiresRunProjectAuthorization(input: {
  edition: Edition;
  hasBinding: boolean;
  visibility?: string | null;
  hasRequestContext: boolean;
}): boolean {
  if (input.edition === 'nextore') return true;
  if (!input.hasBinding) return false;
  return input.visibility === 'team' || input.hasRequestContext;
}

/**
 * Resolve a module permission URL against NexTore without allowing the module
 * response to redirect the browser to another origin.
 */
export function resolveNextorePermissionUrl(
  permissionUrl: string,
  nextoreBaseUrl: string,
): string | null {
  try {
    const expected = new URL(nextoreBaseUrl);
    const resolved = new URL(permissionUrl, nextoreBaseUrl);
    return resolved.origin === expected.origin ? resolved.toString() : null;
  } catch {
    return null;
  }
}

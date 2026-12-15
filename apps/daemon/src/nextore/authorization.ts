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
const SECRET_ENV_KEY = /(?:^|_)(?:API_KEY|AUTH_TOKEN|TOKEN|SECRET|PASSWORD|PASSWD)(?:_|$)/iu;

/**
 * Merge a browser-originated `agentCliEnv` write over what the host already has.
 *
 * Provider credentials are write-only and installation-level, so a browser may
 * never set one, and omitting a key must never delete it: the settings client
 * echoes whatever it received, and it no longer receives keys at all.
 */
export function mergeBrowserAgentCliEnv(
  current: unknown,
  incoming: unknown,
): Record<string, Record<string, string>> | undefined {
  const merged: Record<string, Record<string, string>> = {};
  const copyInto = (source: unknown) => {
    if (!source || typeof source !== 'object' || Array.isArray(source)) return;
    for (const [agentId, env] of Object.entries(source as Record<string, unknown>)) {
      if (!env || typeof env !== 'object' || Array.isArray(env)) continue;
      const target = merged[agentId] ?? {};
      for (const [key, value] of Object.entries(env as Record<string, unknown>)) {
        if (typeof value !== 'string') continue;
        target[key] = value;
      }
      merged[agentId] = target;
    }
  };
  copyInto(current);
  if (incoming && typeof incoming === 'object' && !Array.isArray(incoming)) {
    for (const [agentId, env] of Object.entries(incoming as Record<string, unknown>)) {
      if (!env || typeof env !== 'object' || Array.isArray(env)) continue;
      const target = merged[agentId] ?? {};
      for (const [key, value] of Object.entries(env as Record<string, unknown>)) {
        if (typeof value !== 'string') continue;
        if (SECRET_ENV_KEY.test(key)) continue;
        if (!value.trim()) continue;
        target[key] = value;
      }
      merged[agentId] = target;
    }
  }
  const kept = Object.fromEntries(Object.entries(merged).filter(([, env]) => Object.keys(env).length > 0));
  return Object.keys(kept).length > 0 ? kept : undefined;
}

export function nextoreHostConfigKeysIn(payload: unknown): NextoreHostConfigKey[] {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return [];
  return NEXTORE_HOST_CONFIG_KEYS.filter(
    (key) => Object.prototype.hasOwnProperty.call(payload, key),
  );
}

/**
 * Whether a browser write may keep the runtime it named.
 *
 * Members do not choose the runtime in this edition - the administrator's Agent
 * page does - but the web syncs its whole preference object on every unrelated
 * save. A tab that still remembered an older picker therefore used to rewrite
 * the stored `agentId` back to a retired runtime, which is how a platform that
 * had switched to Gemini kept reporting pi. Only the administrator's own
 * runtime is accepted; anything else is dropped and the stored value stays.
 */
export function acceptsNextoreMemberAgentId(
  requested: unknown,
  administratorRuntime: string,
): boolean {
  if (typeof requested !== 'string') return false;
  const trimmed = requested.trim();
  return trimmed.length > 0 && trimmed === administratorRuntime.trim();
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

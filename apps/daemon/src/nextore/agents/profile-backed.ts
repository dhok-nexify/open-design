/**
 * Runtimes whose provider configuration lives in a daemon-provisioned profile
 * rather than in a gateway the platform publishes.
 *
 * Shared between the capability table (which decides whether the external
 * source is usable) and the policy (which decides whether a runtime with no
 * platform bridge may still be exposed to members).
 */
export const PROFILE_BACKED_AGENT_IDS: ReadonlySet<string> = new Set([
  'deepseek-harness',
  'pi',
]);

export function nextoreRuntimeBringsOwnProvider(agentId: string): boolean {
  return PROFILE_BACKED_AGENT_IDS.has(agentId);
}

/**
 * Provider/model names a profile-backed runtime must use to reach the platform
 * gateway.
 *
 * The gateway resolves the tier from the URL, so the model id the CLI sends is
 * a label. It still has to be a token the CLI can parse: pi splits on the first
 * slash (`provider/model`), and DeepSeek Harness uses the same shape. Tier
 * keys become readable ids, and an explicit catalog model becomes
 * `model-<id>` so a colon never reaches argv.
 */
export interface NextoreProfilePlatformSelection {
  /** Provider id written into the runtime's own configuration. */
  providerId: string;
  /** Model id written into that provider. */
  modelId: string;
  /** Value passed as the runtime's model argument. */
  model: string;
}

export function nextoreProfilePlatformSelection(
  agentId: string,
  modelKey: string,
): NextoreProfilePlatformSelection | null {
  const key = typeof modelKey === 'string' ? modelKey.trim() : '';
  if (!key) return null;
  const modelId = /^model:(\d+)$/.exec(key)?.[1]
    ? `model-${/^model:(\d+)$/.exec(key)?.[1]}`
    : key;
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(modelId)) return null;

  if (agentId === 'pi') {
    return { providerId: 'nextore', modelId, model: `nextore/${modelId}` };
  }
  if (agentId === 'deepseek-harness') {
    // The Harness reads a static provider list, so each endpoint gets its own
    // provider; the gateway path is per tier or per catalog model.
    const providerId = key === 'fast' || key === 'expert'
      ? `nextore-${key}`
      : `nextore-${modelId}`;
    return { providerId, modelId, model: `${providerId}/${modelId}` };
  }
  return null;
}

/**
 * Provider id the external bridge writes into a profile-backed runtime.
 *
 * It shares the `nextore` prefix so every listing that reads the runtime's own
 * configuration keeps hiding it, and the suffix tells an administrator who
 * opens that file where the entry came from. The credential is supplied per
 * spawn, so the entry itself holds no secret.
 */
export const NEXTORE_EXTERNAL_PROFILE_PROVIDER_ID = 'nextore-ext';

/** Undo the prefix a stored selection may already carry. */
export function stripNextoreExternalProfilePrefix(modelKey: string): string {
  const prefix = NEXTORE_EXTERNAL_PROFILE_PROVIDER_ID + '/';
  return modelKey.startsWith(prefix) ? modelKey.slice(prefix.length) : modelKey;
}

/**
 * Whether a selection asks for the installation channel rather than one of the
 * providers the host profile already declares.
 *
 * The picker writes this prefix, so the run path never has to guess: an
 * unprefixed `provider/model` keeps running through the administrator's own
 * profile, which is what an installation without the channel gets too.
 */
export function isNextoreExternalProfileModel(modelKey: unknown): boolean {
  return typeof modelKey === 'string'
    && modelKey.startsWith(NEXTORE_EXTERNAL_PROFILE_PROVIDER_ID + '/');
}

/**
 * The provider/model argument a profile-backed runtime needs for the
 * installation-level external channel.
 *
 * Provider ids from a gateway are arbitrary strings that may themselves
 * contain a slash (OpenRouter ships `vendor/model`), so the runtime's
 * provider-qualified argument carries one more separator. Both pi and the
 * Harness split on the first slash, which keeps the upstream id intact.
 */
export function nextoreExternalProfileSelection(
  agentId: string,
  modelKey: string,
): NextoreProfilePlatformSelection | null {
  if (!PROFILE_BACKED_AGENT_IDS.has(agentId)) return null;
  const modelId = stripNextoreExternalProfilePrefix(
    typeof modelKey === 'string' ? modelKey.trim() : '',
  );
  if (!modelId) return null;
  if (!/^[A-Za-z0-9][A-Za-z0-9._/:@-]{0,199}$/.test(modelId)) return null;
  return {
    providerId: NEXTORE_EXTERNAL_PROFILE_PROVIDER_ID,
    modelId,
    model: NEXTORE_EXTERNAL_PROFILE_PROVIDER_ID + '/' + modelId,
  };
}

/** Split a model argument this module produced back into its two parts. */
export function parseNextoreProfilePlatformModel(
  model: string | null | undefined,
): { providerId: string; modelId: string } | null {
  const raw = typeof model === 'string' ? model.trim() : '';
  const slash = raw.indexOf('/');
  if (slash <= 0 || slash === raw.length - 1) return null;
  if (!raw.startsWith('nextore')) return null;
  return { providerId: raw.slice(0, slash), modelId: raw.slice(slash + 1) };
}

/**
 * Provider ids reserved for the run-scoped platform bridge.
 *
 * A platform run writes these into the runtime's own configuration. They are
 * not usable through the external source (their key comes from the member
 * session), so listings that read the runtime's config must hide them.
 */
export function isNextorePlatformProviderId(providerId: string): boolean {
  const id = typeof providerId === 'string' ? providerId.trim() : '';
  return id === 'nextore' || id.startsWith('nextore-');
}

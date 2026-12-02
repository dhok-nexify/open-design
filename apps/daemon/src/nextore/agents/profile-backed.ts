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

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

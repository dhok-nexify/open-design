/**
 * Plain-language reason for a model source that exists but cannot be run.
 *
 * The daemon returns stable snake-case codes; the member needs the sentence
 * next to the control, not a greyed-out option with no exit. Both the composer
 * chip and the Execution page read this so the two surfaces never drift.
 */
export function nextoreSourceReasonText(reason: string | undefined | null): string | null {
  switch (reason) {
    case 'endpoint_not_configured':
      return 'The Anthropic Messages gateway is not configured for this installation.';
    case 'external_provider_not_configured':
      return 'No external provider is configured for this agent.';
    case 'agent_unavailable':
      return 'This agent is not installed or not ready.';
    case 'bridge_unavailable':
      return 'This agent has no platform bridge yet.';
    case 'protocol_unsupported':
      return 'This agent speaks a protocol the platform cannot broker.';
    case 'agent_model_source_unsupported':
      return 'This agent has no external provider binding.';
    case 'catalog_unavailable':
      return 'The platform catalog is temporarily unavailable; tiers remain available.';
    case 'not_offered':
      return 'This source is not offered for the selected agent.';
    case 'source_not_enabled':
      return 'The administrator did not enable this source for the selected agent.';
    case 'vendor_login_required':
      return 'This CLI authenticates through its own vendor login, so no platform or external provider can drive it here.';
    case 'not_granted':
      return 'Not exposed to members yet. Enable it on the NexTore Designer settings Agent tab.';
    case 'no_usable_source':
      return 'Exposed, but no allowed source can serve it yet.';
    default:
      return reason ?? null;
  }
}

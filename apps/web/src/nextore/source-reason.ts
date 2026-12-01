import type { DictKey } from '../i18n';

/** Stable reason code -> dictionary key. One mapping, so a new code cannot
 *  reach the UI without copy. */
const REASON_KEYS: Record<string, DictKey> = {
  endpoint_not_configured: 'nextoreSourceReason.endpointNotConfigured',
  external_provider_not_configured: 'nextoreSourceReason.externalProviderNotConfigured',
  agent_unavailable: 'nextoreSourceReason.agentUnavailable',
  bridge_unavailable: 'nextoreSourceReason.bridgeUnavailable',
  protocol_unsupported: 'nextoreSourceReason.protocolUnsupported',
  agent_model_source_unsupported: 'nextoreSourceReason.agentModelSourceUnsupported',
  catalog_unavailable: 'nextoreSourceReason.catalogUnavailable',
  not_offered: 'nextoreSourceReason.notOffered',
  source_not_enabled: 'nextoreSourceReason.sourceNotEnabled',
  vendor_login_required: 'nextoreSourceReason.vendorLoginRequired',
  not_granted: 'nextoreSourceReason.notGranted',
  no_usable_source: 'nextoreSourceReason.noUsableSource',
};

type Translate = (key: DictKey, vars?: Record<string, string | number>) => string;

/**
 * Plain-language reason for a model source that exists but cannot be run.
 *
 * The daemon returns stable snake-case codes; the member needs the sentence
 * next to the control, not a greyed-out option with no exit. Both the composer
 * chip and the Execution page read this so the two surfaces never drift. The
 * optional translator keeps that single implementation localised: without one
 * the English sentence is still returned, so pure helpers and tests can call
 * it directly.
 */
export function nextoreSourceReasonText(
  reason: string | undefined | null,
  t?: Translate,
): string | null {
  if (!reason) return null;
  const key = REASON_KEYS[reason];
  if (key && t) return t(key);
  return ENGLISH_REASONS[reason] ?? reason;
}

const ENGLISH_REASONS: Record<string, string> = {
  endpoint_not_configured:
    'The Anthropic Messages gateway is not configured for this installation.',
  external_provider_not_configured: 'No external provider is configured for this agent.',
  agent_unavailable: 'This agent is not installed or not ready.',
  bridge_unavailable: 'This agent has no platform bridge yet.',
  protocol_unsupported: 'This agent speaks a protocol the platform cannot broker.',
  agent_model_source_unsupported: 'This agent has no external provider binding.',
  catalog_unavailable:
    'The platform catalog is temporarily unavailable; tiers remain available.',
  not_offered: 'This source is not offered for the selected agent.',
  source_not_enabled: 'The administrator did not enable this source for the selected agent.',
  vendor_login_required:
    'This CLI authenticates through its own vendor login, so no platform or external provider can drive it here.',
  not_granted:
    'Not exposed to members yet. Enable it on the NexTore Designer settings Agent tab.',
  no_usable_source: 'Exposed, but no allowed source can serve it yet.',
};

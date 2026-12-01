import type { Edition } from './edition.js';

export const NEXTORE_MODULE_COMPATIBILITY = '>=1.0 <2';

/**
 * The two model tiers a run may ask for. The module resolves the tier to the
 * model configured in its settings, so the daemon never names a model id.
 */
export type NextoreTier = 'fast' | 'expert';

export const NEXTORE_TIERS: readonly NextoreTier[] = ['fast', 'expert'];

export function isNextoreTier(value: unknown): value is NextoreTier {
  return value === 'fast' || value === 'expert';
}

/**
 * Where a run's credential comes from.
 *
 * The NexTore edition has exactly two credential sources. `platform` uses the
 * signed-in member's token through the module gateway; `external` uses a
 * provider configured by the administrator for that agent. A vendor login
 * (OAuth or an interactive CLI session) is deliberately not a source in this
 * edition, because it bypasses platform quota and audit.
 */
export type NextoreModelSource = 'platform' | 'external';

export const NEXTORE_MODEL_SOURCES: readonly NextoreModelSource[] = ['platform', 'external'];

export function isNextoreModelSource(value: unknown): value is NextoreModelSource {
  return value === 'platform' || value === 'external';
}

/** One model option returned by the Designer model catalog endpoint. */
export interface NextoreModelOption {
  modelKey: string;
  name: string;
  /**
   * Provenance of the entry inside its source. This is a label, not the
   * credential switch: platform presets and platform catalog entries both
   * authenticate through the platform.
   */
  source: 'preset' | 'standard' | 'custom' | 'external';
  /** Credential source this entry belongs to. Defaults to `platform` when omitted. */
  providerSource?: NextoreModelSource;
  capabilities: string[];
  /**
   * What this entry actually resolves to on the platform, when the platform can
   * say. A tier preset is the everyday choice, so "Fast" alone never tells a
   * member which model is about to run; the resolved id does.
   */
  detail?: string;
  /** False when the source is known but currently unusable (for example no gateway). */
  available?: boolean;
  /** Stable lower-snake reason when `available` is false. */
  unavailableReason?: string;
}

/** One credential source and the models it can offer for the selected agent. */
export interface NextoreModelSourceOption {
  source: NextoreModelSource;
  available: boolean;
  /** Stable lower-snake reason when `available` is false. */
  reason?: string;
  models: NextoreModelOption[];
}

/** Response from `GET /api/designer/models`. */
export interface NextoreModelsResponse {
  /** Agent the catalog was resolved for; omitted by older daemons. */
  agentId?: string;
  /** Source-aware catalog. Older daemons only return the flattened `models`. */
  sources?: NextoreModelSourceOption[];
  models: NextoreModelOption[];
}

const PLATFORM_MODEL_KEY_PATTERN = /^(?:fast|expert|model:\d+)$/;
const EXTERNAL_MODEL_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._/:@-]{0,199}$/;

/** Whether a model key is valid for a credential source. */
export function isValidNextoreModelKeyForSource(
  source: NextoreModelSource,
  modelKey: unknown,
): modelKey is string {
  if (typeof modelKey !== 'string') return false;
  return source === 'platform'
    ? PLATFORM_MODEL_KEY_PATTERN.test(modelKey)
    : EXTERNAL_MODEL_KEY_PATTERN.test(modelKey);
}

/** The stable value a picker stores for one `(source, modelKey)` pair. */
export function nextoreModelSelectionValue(
  source: NextoreModelSource,
  modelKey: string,
): string {
  return source + ':' + modelKey;
}

/**
 * Parse a stored picker value. Bare legacy values (`expert`, `model:42`) are
 * platform selections; a value with a source prefix keeps the rest intact so
 * `model:42` and provider-qualified ids survive the round trip.
 */
export function parseNextoreModelSelection(
  value: unknown,
): { source: NextoreModelSource; modelKey: string } | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;

  if (isNextoreTier(trimmed) || /^model:\d+$/.test(trimmed)) {
    return { source: 'platform', modelKey: trimmed };
  }

  const separator = trimmed.indexOf(':');
  if (separator <= 0 || separator === trimmed.length - 1) return null;
  const source = trimmed.slice(0, separator);
  const modelKey = trimmed.slice(separator + 1);
  if (!isNextoreModelSource(source) || !isValidNextoreModelKeyForSource(source, modelKey)) {
    return null;
  }
  return { source, modelKey };
}

export function isValidNextoreModelSelection(value: unknown): boolean {
  return parseNextoreModelSelection(value) !== null;
}

export interface DesignerHealthResponse {
  edition: Edition;
  version: unknown;
  compat: {
    module: string;
  };
}

export interface NextoreModuleHealthResponse {
  moduleVersion: string;
  compat?: {
    designer?: string;
  };
}

export interface NextoreBrandingResponse {
  siteTitle: string;
  brandName: string;
  logoLight?: string | null;
  logoDark?: string | null;
  favicon?: string | null;
  primaryColor: string;
  loadingText?: string | null;
  version: number;
}

/**
 * Outcome of one diagnostic probe.
 *
 * `pending_session` means the probe did not run because no NexTore session
 * reached the daemon. It is not a failure, so it never turns `ok` false; a
 * deployment smoke test that calls this anonymously keeps the previous answer.
 */
export type NextoreSelfTestStatus = 'ok' | 'unavailable' | 'pending_session';

export interface NextoreSelfTestCheck {
  status: NextoreSelfTestStatus;
  /**
   * Lower-snake reason, stable across releases. Passed through from
   * `NextoreClientError.code`, the module's own error code (for example
   * `designer_access_required`), or a diagnostic code defined by the daemon.
   */
  code?: string;
  /** Upstream HTTP status when the failure came from a module response. */
  statusCode?: number;
  message?: string;
}

/**
 * The OpenAI-shaped model list the module returns for one tier. An empty
 * `data` array means the administrator has not configured that tier yet, which
 * is the module's documented way of advertising nothing.
 */
export interface NextoreTierModelsResponse {
  object: 'list';
  data: Array<{ id: string; object?: string; created?: number; owned_by?: string }>;
}

export interface NextoreSelfTestResponse {
  ok: boolean;
  edition: 'nextore';
  checks: {
    module: NextoreSelfTestCheck;
    branding: NextoreSelfTestCheck;
    authentication: NextoreSelfTestCheck;
    /** `tiers` carries per-tier detail so a caller can tell which tier fails. */
    llm: NextoreSelfTestCheck & {
      tiers?: Partial<Record<NextoreTier, NextoreSelfTestCheck>>;
    };
  };
}

import { useEffect, useState } from 'react';
import {
  parseNextoreModelSelection,
  type NextoreModelOption,
  type NextoreModelSource,
  type NextoreModelSourceOption,
  type NextoreModelsResponse,
} from '@open-design/contracts';

/**
 * The tier presets always exist: the module resolves `fast` and `expert` to the
 * model the site configures, so they stay offered even when the catalog is
 * unreachable.
 */
export const NEXTORE_PRESET_MODELS: readonly NextoreModelOption[] = [
  {
    modelKey: 'fast',
    name: 'Fast',
    source: 'preset',
    providerSource: 'platform',
    capabilities: [],
    available: true,
  },
  {
    modelKey: 'expert',
    name: 'Expert',
    source: 'preset',
    providerSource: 'platform',
    capabilities: [],
    available: true,
  },
];

const MODEL_SOURCES = new Set<NextoreModelOption['source']>([
  'preset',
  'standard',
  'custom',
  'external',
]);

function normalizeCatalogModels(
  value: unknown,
  providerSource: NextoreModelSource,
): NextoreModelOption[] {
  const options: NextoreModelOption[] = [];
  const seen = new Set<string>();
  for (const entry of Array.isArray(value) ? value : []) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const candidate = entry as Partial<NextoreModelOption>;
    if (
      typeof candidate.modelKey !== 'string'
      || typeof candidate.name !== 'string'
      || candidate.name.trim().length === 0
      || typeof candidate.source !== 'string'
      || !MODEL_SOURCES.has(candidate.source as NextoreModelOption['source'])
      || seen.has(providerSource + ':' + candidate.modelKey)
    ) {
      continue;
    }
    seen.add(providerSource + ':' + candidate.modelKey);
    options.push({
      modelKey: candidate.modelKey,
      name: candidate.name.trim(),
      source: candidate.source as NextoreModelOption['source'],
      providerSource,
      capabilities: Array.isArray(candidate.capabilities)
        ? candidate.capabilities.filter((item): item is string => typeof item === 'string')
        : [],
      ...(typeof (candidate as { detail?: unknown }).detail === 'string'
        && (candidate as { detail: string }).detail.trim()
        ? { detail: (candidate as { detail: string }).detail.trim() }
        : {}),
      ...(candidate.available === false
        ? {
            available: false,
            ...(typeof candidate.unavailableReason === 'string'
              ? { unavailableReason: candidate.unavailableReason }
              : {}),
          }
        : { available: true }),
    });
  }
  return options;
}

function withPlatformPresets(options: NextoreModelOption[]): NextoreModelOption[] {
  // Presets are part of the product contract and stay available even when a
  // proxy or an older daemon returns only concrete catalog entries.
  for (const preset of [...NEXTORE_PRESET_MODELS].reverse()) {
    const existingIndex = options.findIndex((option) => option.modelKey === preset.modelKey);
    // The preset is the product contract, but the server is the only one that
    // knows which model it resolves to, so keep that part of its answer.
    const detail = existingIndex >= 0 ? options[existingIndex]?.detail : undefined;
    if (existingIndex >= 0) options.splice(existingIndex, 1);
    options.unshift(detail ? { ...preset, detail } : preset);
  }
  return options;
}

function normalizeCatalog(payload: Partial<NextoreModelsResponse>): {
  models: NextoreModelOption[];
  sources: NextoreModelSourceOption[];
} {
  if (!Array.isArray(payload.sources)) {
    // Older daemons only return a flat platform list. Keep them usable while
    // the source-aware response rolls out.
    const models = withPlatformPresets(normalizeCatalogModels(payload.models, 'platform'));
    return {
      models,
      sources: [{ source: 'platform', available: true, models }],
    };
  }

  const sources: NextoreModelSourceOption[] = [];
  for (const entry of payload.sources) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const candidate = entry as Partial<NextoreModelSourceOption>;
    if (candidate.source !== 'platform' && candidate.source !== 'external') continue;
    const models = normalizeCatalogModels(candidate.models, candidate.source);
    const available = candidate.available !== false;
    sources.push({
      source: candidate.source,
      available,
      ...(typeof candidate.reason === 'string' && candidate.reason.trim()
        ? { reason: candidate.reason.trim() }
        : {}),
      // A disabled source must not look selectable just because the tier
      // presets are known. Only an available platform surface gets them.
      models: available && candidate.source === 'platform' ? withPlatformPresets(models) : models,
    });
  }

  // Every agent has both credential sources in the NexTore edition, even when
  // one is not configured. Missing entries become explicitly unavailable.
  for (const source of ['platform', 'external'] as const) {
    if (sources.some((entry) => entry.source === source)) continue;
    sources.push({ source, available: false, reason: 'not_offered', models: [] });
  }

  return {
    models: sources.filter((entry) => entry.available).flatMap((entry) => entry.models),
    sources,
  };
}

export type NextoreModelCatalogStatus = 'loading' | 'ready' | 'error';

export interface NextoreModelCatalog {
  models: NextoreModelOption[];
  sources: NextoreModelSourceOption[];
  status: NextoreModelCatalogStatus;
}

/**
 * Load the platform model catalog for the current session.
 *
 * A catalog outage must never block a run, so failures keep the presets and are
 * reported through `status` for surfaces that want to explain the gap.
 */
function defaultCatalog(status: NextoreModelCatalogStatus): NextoreModelCatalog {
  const models = [...NEXTORE_PRESET_MODELS];
  return {
    models,
    sources: [{ source: 'platform', available: true, models }],
    status,
  };
}

export function useNextoreModelCatalog(agentId?: string | null): NextoreModelCatalog {
  const [catalog, setCatalog] = useState<NextoreModelCatalog>({
    ...defaultCatalog('loading'),
  });

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const query = agentId ? '?agentId=' + encodeURIComponent(agentId) : '';
        const response = await fetch('/api/designer/models' + query, {
          signal: controller.signal,
          headers: { accept: 'application/json' },
        });
        if (!response.ok) {
          setCatalog(defaultCatalog('error'));
          return;
        }
        const body = await response.json() as Partial<NextoreModelsResponse>;
        setCatalog({ ...normalizeCatalog(body), status: 'ready' });
      } catch {
        if (controller.signal.aborted) return;
        setCatalog(defaultCatalog('error'));
      }
    })();
    return () => controller.abort();
  }, [agentId]);

  return catalog;
}

/** Insert the current selection when the catalog does not list it any more. */
export function withSelectedModel(
  models: readonly NextoreModelOption[],
  value: string,
  unavailableLabel: string,
): NextoreModelOption[] {
  const selected = parseNextoreModelSelection(value);
  if (!selected) return [...models];
  if (models.some((model) => (model.providerSource ?? 'platform') === selected.source
    && model.modelKey === selected.modelKey)) {
    return [...models];
  }
  return [
    ...models,
    {
      modelKey: selected.modelKey,
      name: selected.modelKey + ' — ' + unavailableLabel,
      source: selected.source === 'external' ? 'external' : 'standard',
      providerSource: selected.source,
      capabilities: [],
      available: false,
    },
  ];
}

/**
 * Picker label for one entry: its name, plus the concrete model it resolves to
 * when the platform reported a different one. "Fast" alone cannot tell a member
 * what will run, but echoing the tier key back ("Fast · fast") adds nothing.
 */
export function nextoreModelLabel(model: { name: string; detail?: string }): string {
  const name = model.name.trim();
  const detail = model.detail?.trim() ?? '';
  // The server reports which concrete model a tier resolves to. When that is
  // the tier's own key ("Fast" -> "fast"), repeating it is noise, not detail.
  if (!detail || detail.toLowerCase() === name.toLowerCase()) return name;
  return name + ' · ' + detail;
}

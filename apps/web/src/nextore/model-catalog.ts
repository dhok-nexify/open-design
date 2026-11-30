import { useEffect, useState } from 'react';
import type {
  NextoreModelOption,
  NextoreModelsResponse,
} from '@open-design/contracts';

/**
 * The tier presets always exist: the module resolves `fast` and `expert` to the
 * model the site configures, so they stay offered even when the catalog is
 * unreachable.
 */
export const NEXTORE_PRESET_MODELS: readonly NextoreModelOption[] = [
  { modelKey: 'fast', name: 'Fast', source: 'preset', capabilities: [] },
  { modelKey: 'expert', name: 'Expert', source: 'preset', capabilities: [] },
];

const MODEL_KEY_PATTERN = /^(?:fast|expert|model:\d+)$/;
const MODEL_SOURCES = new Set<NextoreModelOption['source']>([
  'preset',
  'standard',
  'custom',
]);

function normalizeCatalogModels(value: unknown): NextoreModelOption[] {
  if (!Array.isArray(value)) return [...NEXTORE_PRESET_MODELS];

  const options: NextoreModelOption[] = [];
  const seen = new Set<string>();
  for (const entry of value) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const candidate = entry as Partial<NextoreModelOption>;
    if (
      typeof candidate.modelKey !== 'string'
      || !MODEL_KEY_PATTERN.test(candidate.modelKey)
      || typeof candidate.name !== 'string'
      || candidate.name.trim().length === 0
      || typeof candidate.source !== 'string'
      || !MODEL_SOURCES.has(candidate.source as NextoreModelOption['source'])
      || seen.has(candidate.modelKey)
    ) {
      continue;
    }
    seen.add(candidate.modelKey);
    options.push({
      modelKey: candidate.modelKey,
      name: candidate.name.trim(),
      source: candidate.source as NextoreModelOption['source'],
      capabilities: Array.isArray(candidate.capabilities)
        ? candidate.capabilities.filter((item): item is string => typeof item === 'string')
        : [],
    });
  }

  // Presets are part of the product contract and stay available even when a
  // proxy or an older daemon returns only concrete catalog entries.
  for (const preset of [...NEXTORE_PRESET_MODELS].reverse()) {
    const existingIndex = options.findIndex((option) => option.modelKey === preset.modelKey);
    if (existingIndex >= 0) options.splice(existingIndex, 1);
    options.unshift(preset);
  }
  return options;
}

export type NextoreModelCatalogStatus = 'loading' | 'ready' | 'error';

export interface NextoreModelCatalog {
  models: NextoreModelOption[];
  status: NextoreModelCatalogStatus;
}

/**
 * Load the platform model catalog for the current session.
 *
 * A catalog outage must never block a run, so failures keep the presets and are
 * reported through `status` for surfaces that want to explain the gap.
 */
export function useNextoreModelCatalog(): NextoreModelCatalog {
  const [catalog, setCatalog] = useState<NextoreModelCatalog>({
    models: [...NEXTORE_PRESET_MODELS],
    status: 'loading',
  });

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch('/api/designer/models', {
          signal: controller.signal,
          headers: { accept: 'application/json' },
        });
        if (!response.ok) {
          setCatalog({ models: [...NEXTORE_PRESET_MODELS], status: 'error' });
          return;
        }
        const body = await response.json() as Partial<NextoreModelsResponse>;
        const models = normalizeCatalogModels(body.models);
        if (models.length > NEXTORE_PRESET_MODELS.length) {
          setCatalog({ models, status: 'ready' });
          return;
        }
        setCatalog({ models: [...NEXTORE_PRESET_MODELS], status: 'ready' });
      } catch {
        if (controller.signal.aborted) return;
        setCatalog({ models: [...NEXTORE_PRESET_MODELS], status: 'error' });
      }
    })();
    return () => controller.abort();
  }, []);

  return catalog;
}

/** Insert the current selection when the catalog does not list it any more. */
export function withSelectedModel(
  models: readonly NextoreModelOption[],
  modelKey: string,
  unavailableLabel: string,
): NextoreModelOption[] {
  if (models.some((model) => model.modelKey === modelKey)) return [...models];
  return [
    ...models,
    {
      modelKey,
      name: modelKey + ' — ' + unavailableLabel,
      source: 'standard',
      capabilities: [],
    },
  ];
}

/** @module nextore/models/model-options */
import type { NextoreModelOption } from '@open-design/contracts';

/**
 * Mapping from the platform's OpenAI-shaped model list to the picker options the
 * NexTore edition renders.
 *
 * The platform advertises a TreeObject id, which is unusable as a label: without
 * this mapping the composer select listed "173279", "188307", and so on. The
 * catalog's own `name` is the administrator-visible label; the id stays the
 * opaque key so a rename never invalidates a stored preference.
 */
export interface NextoreReadableModelEntry {
  id?: string | number;
  name?: string;
  owned_by?: string;
}

export function readableModelOptions(
  data: readonly NextoreReadableModelEntry[] | undefined,
): NextoreModelOption[] {
  const options: NextoreModelOption[] = [];
  const seen = new Set<string>();

  for (const entry of data ?? []) {
    const id = entry.id === undefined || entry.id === null ? '' : String(entry.id).trim();
    // An id-less row cannot be requested, so offering it would be a dead entry.
    if (!id) continue;

    const modelKey = 'model:' + id;
    if (seen.has(modelKey)) continue;
    seen.add(modelKey);

    const declaredName = typeof entry.name === 'string' ? entry.name.trim() : '';
    options.push({
      modelKey,
      // Only fall back to the id when the platform genuinely has no name, so a
      // named model is never rendered as a number.
      name: declaredName || id,
      source: entry.owned_by === 'custom' ? 'custom' : 'standard',
      capabilities: [],
    });
  }

  return options;
}

/**
 * The name a tier resolves to, when the module reports one.
 *
 * The tier listing advertises the tier itself as the model id ("fast") because
 * that is the string a caller sends back, so the id must never be used as a
 * label — that is what rendered "Fast · fast". Only the module's own `nextore`
 * block names the model behind the tier.
 */
export function tierResolvedModelName(
  entry: { nextore?: { name?: string } } | null | undefined,
): string {
  const name = entry?.nextore?.name;
  return typeof name === 'string' ? name.trim() : '';
}

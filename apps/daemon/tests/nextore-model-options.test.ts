import { describe, expect, it } from 'vitest';

import {
  readableModelOptions,
  tierResolvedModelName,
} from '../src/nextore/models/model-options.js';

describe('readableModelOptions', () => {
  it('labels a model with the catalog name and keys it by the platform id', () => {
    expect(readableModelOptions([
      { id: 173279, name: 'qwen3:8b', owned_by: 'ollama' },
      { id: '188307', name: 'claude-sonnet', owned_by: 'custom' },
    ])).toEqual([
      { modelKey: 'model:173279', name: 'qwen3:8b', source: 'standard', capabilities: [] },
      { modelKey: 'model:188307', name: 'claude-sonnet', source: 'custom', capabilities: [] },
    ]);
  });

  it('falls back to the id only when the platform advertises no name', () => {
    const [option] = readableModelOptions([{ id: 42, owned_by: 'custom' }]);
    expect(option).toMatchObject({ modelKey: 'model:42', name: '42' });

    const [blank] = readableModelOptions([{ id: 43, name: '   ', owned_by: 'custom' }]);
    expect(blank).toMatchObject({ modelKey: 'model:43', name: '43' });
  });

  it('keeps non-numeric ids the platform may hand out', () => {
    expect(readableModelOptions([{ id: 'gpt-4o-mini', name: 'GPT-4o mini' }])).toEqual([
      { modelKey: 'model:gpt-4o-mini', name: 'GPT-4o mini', source: 'standard', capabilities: [] },
    ]);
  });

  it('drops rows without an id and duplicate keys', () => {
    expect(readableModelOptions([
      { name: 'orphan' },
      { id: 7, name: 'first' },
      { id: 7, name: 'second' },
    ])).toEqual([{ modelKey: 'model:7', name: 'first', source: 'standard', capabilities: [] }]);
  });

  it('treats a missing list as no models', () => {
    expect(readableModelOptions(undefined)).toEqual([]);
  });
});

describe('tierResolvedModelName', () => {
  it('names the model a tier resolves to', () => {
    expect(tierResolvedModelName({ nextore: { name: ' Qwen3 32B ' } })).toBe('Qwen3 32B');
  });

  it("never treats the tier listing as a model name", () => {
    const listing: { id?: string; nextore?: { name?: string } } = { id: 'fast' };
    expect(tierResolvedModelName(listing)).toBe('');
    expect(tierResolvedModelName(null)).toBe('');
    expect(tierResolvedModelName({ nextore: { name: '   ' } })).toBe('');
  });
});

import { describe, expect, it } from 'vitest';

import {
  DEFAULT_NEXTORE_TIER,
  NEXTORE_TIER_STORAGE_KEY,
  readStoredNextoreTier,
} from '../src/nextore/tier';

function memoryStorage(seed: Record<string, string> = {}) {
  const data = new Map(Object.entries(seed));
  return {
    getItem: (key: string) => data.get(key) ?? null,
  };
}

describe('NexTore tier preference', () => {
  it('defaults to expert when nothing is stored', () => {
    expect(DEFAULT_NEXTORE_TIER).toBe('expert');
    expect(readStoredNextoreTier(memoryStorage())).toBe('expert');
  });

  it('reads a stored tier', () => {
    expect(readStoredNextoreTier(memoryStorage({ [NEXTORE_TIER_STORAGE_KEY]: 'fast' }))).toBe('fast');
  });

  it('prefers the current model key when it names a tier', () => {
    expect(readStoredNextoreTier(memoryStorage({
      'open-design:nextore-model': 'fast',
      [NEXTORE_TIER_STORAGE_KEY]: 'expert',
    }))).toBe('fast');
  });

  it('ignores a value that is not a tier', () => {
    expect(readStoredNextoreTier(memoryStorage({ [NEXTORE_TIER_STORAGE_KEY]: 'turbo' }))).toBe('expert');
  });

  it('survives storage that throws', () => {
    const throwing = {
      getItem: () => {
        throw new Error('blocked');
      },
    };
    expect(readStoredNextoreTier(throwing)).toBe('expert');
  });
});

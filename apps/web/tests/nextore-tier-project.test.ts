import { describe, expect, it } from 'vitest';

import {
  nextoreTierStorageKeyForProject,
  readStoredNextoreTierForProject,
} from '../src/nextore/tier';

function memoryStorage(seed: Record<string, string> = {}) {
  const data = new Map(Object.entries(seed));
  return {
    getItem: (key: string) => data.get(key) ?? null,
  };
}

describe('per-project NexTore tier', () => {
  it('starts a new project on the Home-level preference', () => {
    const storage = memoryStorage({ 'open-design:nextore-model': 'fast' });
    expect(readStoredNextoreTierForProject('project-1', storage)).toBe('fast');
  });

  it('keeps each project choice separate', () => {
    const storage = memoryStorage({
      [nextoreTierStorageKeyForProject('project-1')]: 'fast',
      [nextoreTierStorageKeyForProject('project-2')]: 'expert',
    });
    expect(readStoredNextoreTierForProject('project-1', storage)).toBe('fast');
    expect(readStoredNextoreTierForProject('project-2', storage)).toBe('expert');
  });
});

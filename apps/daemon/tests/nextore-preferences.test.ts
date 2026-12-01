import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  readNextorePreferences,
  writeNextoreMemberPreference,
  writeNextoreWorkspacePreference,
} from '../src/nextore/preferences.js';

let dir = '';

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'od-nextore-prefs-'));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('nextore preferences', () => {
  it('keeps each member separate and mirrors nothing across them', async () => {
    await writeNextoreMemberPreference(dir, 7, { modelSource: 'platform', modelKey: 'expert' });
    await writeNextoreMemberPreference(dir, 8, { modelSource: 'external', modelKey: 'opus' });

    expect(await readNextorePreferences(dir, 7, null)).toEqual({
      personal: { modelSource: 'platform', modelKey: 'expert' },
      workspace: null,
    });
    expect((await readNextorePreferences(dir, 8, null)).personal?.modelKey).toBe('opus');
  });

  it('separates the team default from the personal one', async () => {
    await writeNextoreMemberPreference(dir, 7, { agentId: 'claude' });
    await writeNextoreWorkspacePreference(dir, 41, { agentId: 'byok-opencode', tier: 'fast' });

    expect(await readNextorePreferences(dir, 7, 41)).toEqual({
      personal: { agentId: 'claude' },
      workspace: { agentId: 'byok-opencode', tier: 'fast' },
    });
    // A member with no personal choice still sees the team default, which is
    // the whole point of the second scope.
    expect((await readNextorePreferences(dir, 999, 41)).personal).toBeNull();
    expect((await readNextorePreferences(dir, 999, 41)).workspace?.tier).toBe('fast');
  });

  it('drops unknown fields instead of storing an unusable preference', async () => {
    await writeNextoreMemberPreference(dir, 7, {
      modelSource: 'vendor-login' as never,
      tier: 'turbo' as never,
    });
    expect((await readNextorePreferences(dir, 7, null)).personal).toBeNull();
  });

  it('clears a scope when it is set back to nothing', async () => {
    await writeNextoreWorkspacePreference(dir, 41, { agentId: 'claude' });
    await writeNextoreWorkspacePreference(dir, 41, null);
    expect((await readNextorePreferences(dir, 7, 41)).workspace).toBeNull();
  });
});

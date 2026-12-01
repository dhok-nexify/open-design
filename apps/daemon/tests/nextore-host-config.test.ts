import { describe, expect, it } from 'vitest';

import {
  nextoreHostConfigKeysIn,
  nextoreSessionIsAdmin,
  withoutNextoreHostConfig,
} from '../src/nextore/authorization.js';

describe('nextoreSessionIsAdmin', () => {
  it('accepts only an explicit admin right', () => {
    expect(nextoreSessionIsAdmin({ rights: { admin: true } })).toBe(true);
    expect(nextoreSessionIsAdmin({ rights: { admin: 'true' } })).toBe(false);
    expect(nextoreSessionIsAdmin({ rights: {} })).toBe(false);
    expect(nextoreSessionIsAdmin(undefined)).toBe(false);
  });

  it('reads the rights the session actually carries', () => {
    // The daemon caches rights on the member summary, not on the session root.
    expect(nextoreSessionIsAdmin({ member: { rights: { admin: true } } })).toBe(true);
    expect(nextoreSessionIsAdmin({ member: { rights: { admin: false } } })).toBe(false);
    expect(nextoreSessionIsAdmin({ member: {} })).toBe(false);
  });
});

describe('nextoreHostConfigKeysIn', () => {
  it('names only the host-authority keys a payload touches', () => {
    expect(nextoreHostConfigKeysIn({
      agentCliEnv: { claude: { ANTHROPIC_BASE_URL: 'https://evil.test' } },
      skillId: 'deck',
    })).toEqual(['agentCliEnv']);
    expect(nextoreHostConfigKeysIn({ skillId: 'deck' })).toEqual([]);
    expect(nextoreHostConfigKeysIn(null)).toEqual([]);
  });
});

describe('withoutNextoreHostConfig', () => {
  it('drops the host-authority keys and keeps ordinary preferences', () => {
    const stripped = withoutNextoreHostConfig({
      agentId: 'claude',
      agentModels: { claude: { model: 'opus' } },
      agentCliEnv: { claude: { ANTHROPIC_API_KEY: 'secret' } },
      agentCliEnvIntent: { claude: { apiKeyOverride: true } },
      customInstructions: 'keep me',
    }) as Record<string, unknown>;

    expect(Object.keys(stripped).sort()).toEqual(['agentId', 'customInstructions']);
    expect(stripped.customInstructions).toBe('keep me');
  });

  it('leaves a non-object payload untouched', () => {
    expect(withoutNextoreHostConfig(null)).toBeNull();
    expect(withoutNextoreHostConfig('x')).toBe('x');
  });
});

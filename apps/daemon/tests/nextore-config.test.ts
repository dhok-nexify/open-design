import { describe, expect, it } from 'vitest';
import { readNextoreConfig } from '../src/nextore/config.js';

const baseEnv = {
  NEXTORE_BASE_URL: 'http://10.0.0.4:5065/',
  NEXTORE_OAUTH_CLIENT_ID: 'designer-client',
  DESIGNER_BASE_URL: 'https://designer.example.com/',
  DESIGNER_SECRET_FILE: '/run/secrets/designer',
} satisfies NodeJS.ProcessEnv;

describe('readNextoreConfig', () => {
  it('does not require NexTore settings in the upstream edition', () => {
    expect(readNextoreConfig({}, 'upstream')).toBeNull();
  });

  it('normalizes validated NexTore edition settings', () => {
    expect(readNextoreConfig(baseEnv, 'nextore')).toEqual({
      baseUrl: 'http://10.0.0.4:5065',
      oauthClientId: 'designer-client',
      designerBaseUrl: 'https://designer.example.com',
      secretFile: '/run/secrets/designer',
      trustProxy: null,
      anthropicBaseUrl: null,
    });
  });

  it('keeps the Messages endpoint template intact, placeholders included', () => {
    const config = readNextoreConfig({
      ...baseEnv,
      NEXTORE_ANTHROPIC_BASE_URL: 'https://site.example.com/api/designer/anthropic/{tier}/',
    }, 'nextore');

    expect(config?.anthropicBaseUrl).toBe('https://site.example.com/api/designer/anthropic/{tier}');
  });

  it('rejects a Messages endpoint that is not a plain http(s) address', () => {
    expect(() => readNextoreConfig({
      ...baseEnv,
      NEXTORE_ANTHROPIC_BASE_URL: 'file:///tmp/anthropic',
    }, 'nextore')).toThrow('NEXTORE_ANTHROPIC_BASE_URL must use http or https.');
    expect(() => readNextoreConfig({
      ...baseEnv,
      NEXTORE_ANTHROPIC_BASE_URL: 'https://user:pass@site/anthropic',
    }, 'nextore')).toThrow('NEXTORE_ANTHROPIC_BASE_URL must not contain embedded credentials.');
  });

  it('fails fast when a required setting is missing', () => {
    expect(() => readNextoreConfig({ ...baseEnv, NEXTORE_BASE_URL: ' ' }, 'nextore'))
      .toThrow('NEXTORE_BASE_URL is required when OD_EDITION=nextore.');
  });

  it('rejects unsafe or malformed base URLs', () => {
    expect(() => readNextoreConfig({ ...baseEnv, NEXTORE_BASE_URL: 'file:///tmp/nextore' }, 'nextore'))
      .toThrow('NEXTORE_BASE_URL must use http or https.');
    expect(() => readNextoreConfig({ ...baseEnv, NEXTORE_BASE_URL: 'http://user:pass@nextore' }, 'nextore'))
      .toThrow('NEXTORE_BASE_URL must not contain embedded credentials.');
    expect(() => readNextoreConfig({ ...baseEnv, NEXTORE_BASE_URL: 'http://nextore/subpath' }, 'nextore'))
      .toThrow('NEXTORE_BASE_URL must point to an origin without a path.');
    expect(() => readNextoreConfig({ ...baseEnv, DESIGNER_BASE_URL: 'https://example.com/path' }, 'nextore'))
      .toThrow('DESIGNER_BASE_URL must point to an origin without a path.');
  });
});

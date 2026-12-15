import { describe, expect, it } from 'vitest';

import {
  nextoreTierBaseUrl,
  resolveNextoreRunProvider,
} from '../src/nextore/models/resolve-run-provider.js';
import {
  nextoreRuntimeEndpoint,
  nextoreRuntimeEnv,
} from '../src/nextore/models/platform-runtime-env.js';
import { modelIdFromKey } from '../src/nextore/models/endpoint-template.js';

const config = {
  baseUrl: 'https://nextore.example.test',
  oauthClientId: 'client-1',
  designerBaseUrl: 'https://designer.example.test',
  secretFile: '/run/secrets/designer_secret',
  trustProxy: null,
  anthropicBaseUrl: null,
};

const session = { accessToken: 'nex-token' };

describe('nextoreTierBaseUrl', () => {
  it('appends the tier path without doubling the slash', () => {
    expect(nextoreTierBaseUrl('https://nextore.test', 'fast'))
      .toBe('https://nextore.test/api/designer/llm/fast/v1');
    expect(nextoreTierBaseUrl('https://nextore.test/', 'expert'))
      .toBe('https://nextore.test/api/designer/llm/expert/v1');
  });
});

describe('resolveNextoreRunProvider', () => {
  it('defaults to the expert tier', () => {
    const resolved = resolveNextoreRunProvider({ config, session, tier: undefined });
    expect(resolved).toMatchObject({ ok: true, tier: 'expert', model: 'expert' });
    expect(resolved.ok && resolved.byokProvider.baseUrl)
      .toBe('https://nextore.example.test/api/designer/llm/expert/v1');
  });

  it('routes the fast tier to its own endpoint', () => {
    const resolved = resolveNextoreRunProvider({ config, session, tier: 'fast' });
    expect(resolved).toMatchObject({ ok: true, tier: 'fast', model: 'fast' });
    expect(resolved.ok && resolved.byokProvider.baseUrl)
      .toBe('https://nextore.example.test/api/designer/llm/fast/v1');
  });

  it('uses the session token as the provider key and never a client value', () => {
    const resolved = resolveNextoreRunProvider({ config, session, tier: 'expert' });
    expect(resolved.ok && resolved.byokProvider).toEqual({
      protocol: 'openai',
      apiKey: 'nex-token',
      baseUrl: 'https://nextore.example.test/api/designer/llm/expert/v1',
    });
  });

  it('refuses a run without a session', () => {
    expect(resolveNextoreRunProvider({ config, session: null, tier: 'expert' }))
      .toMatchObject({ ok: false, status: 401, code: 'SESSION_REQUIRED' });
  });

  it('refuses a blank access token', () => {
    expect(resolveNextoreRunProvider({ config, session: { accessToken: '   ' }, tier: 'expert' }))
      .toMatchObject({ ok: false, status: 401, code: 'SESSION_REQUIRED' });
  });

  it('rejects an unknown tier instead of guessing', () => {
    expect(resolveNextoreRunProvider({ config, session, tier: 'turbo' }))
      .toMatchObject({ ok: false, status: 400, code: 'TIER_INVALID' });
  });

describe('P12 explicit modelKey', () => {
  it('routes a concrete platform model to its own module endpoint', () => {
    const resolved = resolveNextoreRunProvider({
      config,
      session,
      tier: 'expert',
      modelKey: 'model:42',
    });
    expect(resolved).toMatchObject({
      ok: true,
      model: 'model:42',
      modelKey: 'model:42',
    });
    expect(resolved.ok && resolved.byokProvider.baseUrl)
      .toBe('https://nextore.example.test/api/designer/llm/models/42/v1');
  });

  it('treats presets as aliases and rejects arbitrary keys', () => {
    expect(resolveNextoreRunProvider({ config, session, tier: 'expert', modelKey: 'fast' }))
      .toMatchObject({ ok: true, model: 'fast', tier: 'fast' });
    expect(resolveNextoreRunProvider({ config, session, tier: 'expert', modelKey: 'https://evil.test' }))
      .toMatchObject({ ok: false, status: 400, code: 'MODEL_KEY_INVALID' });
  });
});

describe('D40 small_model alias', () => {
  it('resolves small_model to the fast tier base URL', () => {
    const result = resolveNextoreRunProvider({
      config: { baseUrl: 'https://nextore.test/' },
      session: { accessToken: 'token' },
      tier: 'small_model',
    } as never);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.tier).toBe('fast');
    expect(result.byokProvider.baseUrl).toBe('https://nextore.test/api/designer/llm/fast/v1');
  });

  it('keeps a real tier unchanged and rejects an unknown alias', () => {
    const expert = resolveNextoreRunProvider({
      config: { baseUrl: 'https://nextore.test' },
      session: { accessToken: 'token' },
      tier: 'expert',
    } as never);
    expect(expert.ok && expert.tier).toBe('expert');

    const bogus = resolveNextoreRunProvider({
      config: { baseUrl: 'https://nextore.test' },
      session: { accessToken: 'token' },
      tier: 'turbo',
    } as never);
    expect(bogus.ok).toBe(false);
  });
});

describe('platform endpoint for administrator-added runtimes', () => {
  const provider = {
    protocol: 'openai' as const,
    apiKey: 'nex-token',
    baseUrl: 'https://nextore.example.test/api/designer/llm/models/42/v1',
  };
  const endpointTemplate = 'https://nextore.example.test/api/designer/anthropic/{tier}/{modelId}';

  it('points an OpenAI-compatible runtime at the platform endpoint', () => {
    // Without this the runtime would call its own vendor with the platform key
    // as a literal `--model` value, so the member's choice could never apply.
    const endpoint = nextoreRuntimeEndpoint({ protocol: 'openai-chat', provider });
    expect(endpoint).toEqual({
      protocol: 'openai-chat',
      baseUrl: 'https://nextore.example.test/api/designer/llm/models/42/v1',
      apiKey: 'nex-token',
    });
    expect(nextoreRuntimeEnv(endpoint)).toEqual({
      OPENAI_BASE_URL: 'https://nextore.example.test/api/designer/llm/models/42/v1',
      OPENAI_API_BASE: 'https://nextore.example.test/api/designer/llm/models/42/v1',
      OPENAI_API_KEY: 'nex-token',
    });
  });

  it('addresses the Messages surface through the published template', () => {
    const endpoint = nextoreRuntimeEndpoint({
      protocol: 'anthropic-messages',
      provider,
      endpointTemplate,
      modelKey: 'model:42',
      tier: 'expert',
    });

    expect(endpoint?.baseUrl).toBe('https://nextore.example.test/api/designer/anthropic/expert/42');
    expect(nextoreRuntimeEnv(endpoint)).toEqual({
      ANTHROPIC_BASE_URL: 'https://nextore.example.test/api/designer/anthropic/expert/42',
      ANTHROPIC_AUTH_TOKEN: 'nex-token',
      ANTHROPIC_API_KEY: 'nex-token',
    });
  });

  it('routes through the daemon proxy when sandboxed egress owns the call', () => {
    const seen: string[] = [];
    const proxyUrlFor = (baseUrl: string) => {
      seen.push(baseUrl);
      return 'http://127.0.0.1:7456/api/byok/proxy/cap-1';
    };

    const openai = nextoreRuntimeEnv(
      nextoreRuntimeEndpoint({ protocol: 'openai-chat', provider }),
      proxyUrlFor,
    );
    expect(openai.OPENAI_BASE_URL).toBe('http://127.0.0.1:7456/api/byok/proxy/cap-1');
    expect(openai.OPENAI_API_BASE).toBe('http://127.0.0.1:7456/api/byok/proxy/cap-1');

    const anthropic = nextoreRuntimeEnv(
      nextoreRuntimeEndpoint({ protocol: 'anthropic-messages', provider, endpointTemplate }),
      proxyUrlFor,
    );
    expect(anthropic.ANTHROPIC_BASE_URL).toBe('http://127.0.0.1:7456/api/byok/proxy/cap-1');

    const gemini = nextoreRuntimeEnv(
      nextoreRuntimeEndpoint({
        protocol: 'gemini-generate-content',
        provider,
        endpointTemplate: 'https://nextore.example.test/api/designer/gemini/{modelId}',
        modelKey: 'expert',
      }),
      proxyUrlFor,
    );
    expect(gemini.GOOGLE_GEMINI_BASE_URL).toBe('http://127.0.0.1:7456/api/byok/proxy/cap-1');
    expect(seen).toHaveLength(3);
  });

  it('points Gemini CLI at the generateContent surface through its gateway variables', () => {
    const endpoint = nextoreRuntimeEndpoint({
      protocol: 'gemini-generate-content',
      provider,
      endpointTemplate: 'https://nextore.example.test/api/designer/gemini/{modelId}',
      modelKey: 'fast',
      tier: 'fast',
    });

    expect(endpoint).toEqual({
      protocol: 'gemini-generate-content',
      baseUrl: 'https://nextore.example.test/api/designer/gemini/fast',
      apiKey: 'nex-token',
    });
    // Setting the base URL is what selects the CLI's gateway auth type; the key
    // is only a credential to the module, never a Google one.
    expect(nextoreRuntimeEnv(endpoint)).toEqual({
      GOOGLE_GEMINI_BASE_URL: 'https://nextore.example.test/api/designer/gemini/fast',
      GEMINI_API_KEY: 'nex-token',
    });
    expect(nextoreRuntimeEndpoint({
      protocol: 'gemini-generate-content',
      provider,
    })).toBeNull();

    // A run that names only a tier still addresses that tier: the path is the
    // model selector, so an empty segment must never reach the module.
    expect(nextoreRuntimeEndpoint({
      protocol: 'gemini-generate-content',
      provider,
      endpointTemplate: 'https://nextore.example.test/api/designer/gemini/{modelId}',
      tier: 'expert',
    })?.baseUrl).toBe('https://nextore.example.test/api/designer/gemini/expert');
  });

  it('resolves a Gemini platform run to a templated model and a Google provider label', () => {
    // The template addresses the platform model, so the CLI must not also send
    // its own model flag; `default` keeps that decision out of the child.
    const resolved = resolveNextoreRunProvider({
      config,
      session,
      agentId: 'gemini',
      protocol: 'gemini-generate-content',
      source: 'platform',
      tier: 'fast',
    });

    expect(resolved).toMatchObject({ ok: true, model: 'default', modelKey: 'fast' });
    expect(resolved.ok && resolved.byokProvider).toEqual({
      protocol: 'google',
      apiKey: 'nex-token',
    });
  });

  it('injects nothing without an endpoint it can trust', () => {
    expect(nextoreRuntimeEndpoint({ protocol: 'openai-chat', provider: null })).toBeNull();
    expect(nextoreRuntimeEndpoint({
      protocol: 'openai-chat',
      provider: { ...provider, apiKey: '  ' },
    })).toBeNull();
    expect(nextoreRuntimeEndpoint({
      protocol: 'openai-chat',
      provider: { ...provider, baseUrl: '' },
    })).toBeNull();
    // A Messages runtime without a published surface is never guessed from the
    // OpenAI path; the policy refuses it before a run starts.
    expect(nextoreRuntimeEndpoint({ protocol: 'anthropic-messages', provider })).toBeNull();
    expect(nextoreRuntimeEndpoint({ protocol: 'acp', provider })).toBeNull();
    expect(nextoreRuntimeEndpoint({ protocol: null, provider })).toBeNull();
    expect(nextoreRuntimeEnv(null)).toEqual({});
  });

  it('extracts the bare model id a template addresses', () => {
    expect(modelIdFromKey('model:42')).toBe('42');
    expect(modelIdFromKey('fast')).toBe('fast');
    expect(modelIdFromKey('')).toBe('');
  });
});
});

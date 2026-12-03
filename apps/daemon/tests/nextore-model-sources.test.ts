import { describe, expect, it } from 'vitest';

import { resolveNextoreAgentPolicy } from '../src/nextore/agents/policy.js';
import {
  nextoreExternalAgentEnv,
  resolveNextoreRunProvider,
} from '../src/nextore/models/resolve-run-provider.js';
import { nextoreRuntimeEndpoint } from '../src/nextore/models/platform-runtime-env.js';
import { nextoreExternalSupport } from '../src/nextore/agents/capabilities.js';

const config = {
  baseUrl: 'https://nextore.example.test',
  oauthClientId: 'client-1',
  designerBaseUrl: 'https://designer.example.test',
  secretFile: '/run/secrets/designer_secret',
  trustProxy: null,
  anthropicBaseUrl: null,
};

const session = { accessToken: 'nex-token' };

describe('resolveNextoreRunProvider model sources', () => {
  it('routes platform Anthropic runs through the gateway without a catalog model argument', () => {
    const resolved = resolveNextoreRunProvider({
      config,
      session,
      agentId: 'claude',
      protocol: 'anthropic-messages',
      source: 'platform',
      tier: 'expert',
      modelKey: 'model:42',
    });

    expect(resolved).toMatchObject({
      ok: true,
      source: 'platform',
      model: 'default',
      modelKey: 'model:42',
    });
    expect(resolved.ok && resolved.byokProvider).toEqual({
      protocol: 'anthropic',
      apiKey: 'nex-token',
    });
  });

  it('builds the external OpenCode provider from the agent environment only', () => {
    const resolved = resolveNextoreRunProvider({
      config,
      session: null,
      agentId: 'byok-opencode',
      protocol: 'openai-chat',
      source: 'external',
      tier: 'expert',
      modelKey: 'openai/gpt-5',
      agentEnv: {
        OPENAI_BASE_URL: 'https://external.example.test/v1',
        OPENAI_API_KEY: 'external-key',
      },
    });

    expect(resolved).toMatchObject({
      ok: true,
      source: 'external',
      model: 'openai/gpt-5',
    });
    expect(resolved.ok && resolved.byokProvider).toMatchObject({
      protocol: 'openai',
      apiKey: 'external-key',
      baseUrl: 'https://external.example.test/v1',
    });
  });

  it('refuses external OpenCode without an administrator provider', () => {
    expect(resolveNextoreRunProvider({
      config,
      session,
      agentId: 'byok-opencode',
      protocol: 'openai-chat',
      source: 'external',
      tier: 'expert',
      modelKey: 'openai/gpt-5',
      agentEnv: {},
    })).toMatchObject({
      ok: false,
      status: 400,
      code: 'EXTERNAL_PROVIDER_REQUIRED',
    });
  });

  it('refuses external Claude without an Anthropic gateway and credential', () => {
    expect(resolveNextoreRunProvider({
      config,
      session,
      agentId: 'claude',
      protocol: 'anthropic-messages',
      source: 'external',
      tier: 'expert',
      modelKey: 'opus',
      agentEnv: { ANTHROPIC_BASE_URL: 'https://gateway.example.test' },
    })).toMatchObject({
      ok: false,
      status: 400,
      code: 'EXTERNAL_PROVIDER_REQUIRED',
    });
  });

  it('refuses a runtime that authenticates through its own vendor login', () => {
    expect(resolveNextoreRunProvider({
      config,
      session,
      agentId: 'copilot',
      protocol: 'openai-chat',
      source: 'external',
      tier: 'expert',
      modelKey: 'gpt-5',
      agentEnv: { OPENAI_BASE_URL: 'https://external.example.test', OPENAI_API_KEY: 'k' },
    })).toMatchObject({
      ok: false,
      status: 400,
      code: 'AGENT_MODEL_SOURCE_UNSUPPORTED',
    });
  });

  it('admits a profile-backed runtime without an environment pair', () => {
    const resolved = resolveNextoreRunProvider({
      config,
      session,
      agentId: 'pi',
      protocol: 'acp',
      source: 'external',
      tier: 'expert',
      modelKey: 'qwen-token-plan/qwen3.8-flash',
      agentEnv: {},
    });
    expect(resolved).toMatchObject({ ok: true, source: 'external', model: 'qwen-token-plan/qwen3.8-flash' });
  });

  it('points a prefixed profile-backed selection at the installation channel', () => {
    // pi reads its provider from its own file, so the run names a provider the
    // daemon writes before spawn while the pair itself still comes from the
    // administrator's channel.
    const resolved = resolveNextoreRunProvider({
      config,
      session: null,
      agentId: 'pi',
      protocol: 'acp',
      source: 'external',
      tier: 'expert',
      modelKey: 'nextore-ext/qwen3.8-flash',
      agentEnv: {
        OPENAI_BASE_URL: 'https://external.example.test/v1',
        OPENAI_API_KEY: 'external-key',
      },
    });
    expect(resolved).toMatchObject({
      ok: true,
      source: 'external',
      model: 'nextore-ext/qwen3.8-flash',
      modelKey: 'nextore-ext/qwen3.8-flash',
    });
    expect(resolved.ok && resolved.byokProvider).toMatchObject({
      protocol: 'openai',
      apiKey: 'external-key',
      baseUrl: 'https://external.example.test/v1',
    });
  });

  it('keeps an upstream id that already contains a slash intact', () => {
    const resolved = resolveNextoreRunProvider({
      config,
      session: null,
      agentId: 'deepseek-harness',
      protocol: 'acp',
      source: 'external',
      tier: 'expert',
      modelKey: 'nextore-ext/anthropic/claude-sonnet-4-5',
      agentEnv: {
        OPENAI_BASE_URL: 'https://external.example.test/v1',
        OPENAI_API_KEY: 'external-key',
      },
    });
    expect(resolved).toMatchObject({
      ok: true,
      model: 'nextore-ext/anthropic/claude-sonnet-4-5',
    });
  });

  it('refuses a host-profile model once a channel is configured', () => {
    const resolved = resolveNextoreRunProvider({
      config,
      session: null,
      agentId: 'pi',
      protocol: 'acp',
      source: 'external',
      tier: 'expert',
      modelKey: 'deepseek/deepseek-chat',
      agentEnv: {
        OPENAI_BASE_URL: 'https://external.example.test/v1',
        OPENAI_API_KEY: 'external-key',
      },
    });
    // The channel is the runtime's external source; a profile model would start
    // the CLI without a credential the platform can vouch for.
    expect(resolved).toMatchObject({
      ok: false,
      status: 400,
      code: 'PROFILE_MODEL_NOT_IN_CHANNEL',
    });
  });
});

describe('resolveNextoreAgentPolicy sources', () => {
  it('defaults every admitted runtime to both sources', () => {
    const policy = resolveNextoreAgentPolicy([{ agentId: 'claude', protocol: 'openai-chat' }]);
    expect(policy.sources.get('claude')).toEqual(new Set(['platform', 'external']));
    expect(policy.sources.get('byok-opencode')).toEqual(new Set(['platform', 'external']));
  });

  it('honors the administrator declaration', () => {
    const policy = resolveNextoreAgentPolicy([
      { agentId: 'claude', protocol: 'openai-chat', sources: ['external'] },
    ]);
    expect(policy.sources.get('claude')).toEqual(new Set(['external']));
  });

  it('admits an external-only Anthropic runtime without a platform gateway', () => {
    const policy = resolveNextoreAgentPolicy([
      {
        agentId: 'claude',
        protocol: 'anthropic-messages',
        supported: true,
        sources: ['external'],
      },
    ]);
    expect(policy.enabled.has('claude')).toBe(true);
    expect(policy.refused.find((entry) => entry.agentId === 'claude')).toBeUndefined();
  });

  it('drops unknown source names instead of granting them', () => {
    const policy = resolveNextoreAgentPolicy([
      { agentId: 'claude', protocol: 'openai-chat', sources: ['external', 'vendor-login'] },
    ]);
    expect(policy.sources.get('claude')).toEqual(new Set(['external']));
  });
});

describe('nextoreExternalAgentEnv', () => {
  it('prefers per-agent app config and falls back to daemon environment', () => {
    expect(nextoreExternalAgentEnv(
      'byok-opencode',
      { OPENAI_API_KEY: 'config-key' },
      { OPENAI_BASE_URL: 'https://env.example.test/v1', OPENAI_API_KEY: 'env-key' },
    )).toEqual({
      OPENAI_BASE_URL: 'https://env.example.test/v1',
      OPENAI_API_KEY: 'config-key',
    });

    expect(nextoreExternalAgentEnv(
      'claude',
      {},
      { ANTHROPIC_BASE_URL: 'https://gateway.example.test', ANTHROPIC_AUTH_TOKEN: 'gateway-token' },
    )).toEqual({
      ANTHROPIC_BASE_URL: 'https://gateway.example.test',
      ANTHROPIC_API_KEY: '',
      ANTHROPIC_AUTH_TOKEN: 'gateway-token',
    });

    expect(nextoreExternalAgentEnv(
      'claude',
      {},
      { NEXTORE_CLAUDE_BASE_URL: 'https://install.example.test', NEXTORE_CLAUDE_API_KEY: 'install-key' },
    )).toMatchObject({
      ANTHROPIC_BASE_URL: 'https://install.example.test',
      ANTHROPIC_API_KEY: 'install-key',
    });

    expect(nextoreExternalAgentEnv(
      'deepseek-harness',
      { OPENAI_API_KEY: 'config-key' },
      { OPENAI_BASE_URL: 'https://env.example.test/v1' },
    )).toEqual({
      OPENAI_BASE_URL: 'https://env.example.test/v1',
      OPENAI_API_KEY: 'config-key',
    });
  });
});

describe('runtime capability and the Anthropic endpoint template', () => {
  it('derives external capability from the CLI gateway contract, not a hand list', () => {
    // Codex has a base URL + credential contract in the daemon allowlist, so
    // it is bindable the moment an administrator fills it in.
    expect(nextoreExternalSupport('codex', {
      OPENAI_BASE_URL: 'https://gateway.example.test/v1',
      CODEX_API_KEY: 'k',
    })).toEqual({ available: true });
    expect(nextoreExternalSupport('codex', {})).toEqual({
      available: false,
      reason: 'external_provider_not_configured',
    });
    // A CLI that only accepts its own login has no source here at all.
    expect(nextoreExternalSupport('copilot', { COPILOT_BIN: '/usr/bin/copilot' })).toEqual({
      available: false,
      reason: 'vendor_login_required',
    });
  });

  it('routes with the catalog key, not the CLI-safe default model', () => {
    const endpoint = nextoreRuntimeEndpoint({
      protocol: 'anthropic-messages',
      provider: { protocol: 'anthropic', apiKey: 'member-token' },
      endpointTemplate: 'https://nextore.example.test/api/designer/anthropic/{modelId}',
      modelKey: 'expert',
      tier: 'expert',
    });

    expect(endpoint).toEqual({
      protocol: 'anthropic-messages',
      baseUrl: 'https://nextore.example.test/api/designer/anthropic/expert',
      apiKey: 'member-token',
    });
  });
});

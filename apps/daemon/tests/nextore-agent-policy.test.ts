import { describe, expect, it, vi } from 'vitest';

import { editionAgentGate } from '../src/edition/agent-selection.js';
import { createNextoreAgentPolicyCache } from '../src/nextore/agents/policy-cache.js';
import {
  configureNextoreAgentPolicy,
  invalidateNextoreAgentPolicy,
  nextoreAgentPolicy,
  resetNextoreAgentPolicy,
} from '../src/nextore/agents/policy-runtime.js';
import {
  DEFAULT_NEXTORE_AGENT_ID,
  listRefusedAgentDeclarations,
  nextoreAgentPolicySourceFromResponse,
  resolveEnabledAgentIds,
  resolveNextoreAgentPolicy,
} from '../src/nextore/agents/policy.js';

const ANTHROPIC_SURFACE = { anthropicBaseUrl: 'https://site.example.com/anthropic/{tier}' };
const PUBLISHED_SURFACE = [{
  protocol: 'anthropic-messages',
  baseUrl: 'https://site.example.com/api/designer/anthropic/{tier}',
}];
const PUBLISHED_GEMINI_SURFACE = [{
  protocol: 'gemini-generate-content',
  baseUrl: 'https://site.example.com/api/designer/gemini/{modelId}',
}];

describe('resolveEnabledAgentIds', () => {
  it('keeps the built-in runtime even when nothing is declared', () => {
    expect([...resolveEnabledAgentIds(null)]).toEqual([DEFAULT_NEXTORE_AGENT_ID]);
    expect([...resolveEnabledAgentIds([])]).toEqual([DEFAULT_NEXTORE_AGENT_ID]);
  });

  it('enables a declared runtime only when its protocol can be brokered', () => {
    const enabled = resolveEnabledAgentIds([
      { agentId: 'opencode', protocol: 'openai-chat' },
      { agentId: 'claude', protocol: 'anthropic-messages' },
      { agentId: 'devin', protocol: 'acp' },
    ]);

    expect(enabled.has('opencode')).toBe(true);
    // No Messages surface is configured, but the default grant still allows an
    // external provider, and that path needs no platform endpoint. Keeping the
    // runtime admitted is what lets the catalog explain the platform obstacle
    // instead of hiding the runtime the administrator just declared.
    expect(enabled.has('claude')).toBe(true);
    expect(enabled.has('devin')).toBe(false);
    expect(enabled.has(DEFAULT_NEXTORE_AGENT_ID)).toBe(true);
  });

  it('refuses an Anthropic runtime whose only granted source needs a missing surface', () => {
    const enabled = resolveEnabledAgentIds([
      { agentId: 'claude', protocol: 'anthropic-messages', sources: ['platform'] },
    ]);
    expect(enabled.has('claude')).toBe(false);
  });

  it('enables an Anthropic runtime from the surface published on the page', () => {
    // No env fallback here: the module's published endpoint is what decides.
    const policy = resolveNextoreAgentPolicy({
      agents: [{ agentId: 'claude', protocol: 'anthropic-messages' }],
      protocolEndpoints: PUBLISHED_SURFACE,
    });

    expect(policy.enabled.has('claude')).toBe(true);
    expect(policy.protocols.get('claude')).toBe('anthropic-messages');
    expect(policy.endpoints.get('anthropic-messages'))
      .toBe('https://site.example.com/api/designer/anthropic/{tier}');
    expect(policy.refused).toEqual([]);
  });

  it('prefers the published surface over the deployment fallback', () => {
    const policy = resolveNextoreAgentPolicy(
      { agents: [], protocolEndpoints: PUBLISHED_SURFACE },
      ANTHROPIC_SURFACE,
    );

    expect(policy.endpoints.get('anthropic-messages'))
      .toBe('https://site.example.com/api/designer/anthropic/{tier}');
  });

  it('enables a Gemini runtime from the surface the module publishes', () => {
    const policy = resolveNextoreAgentPolicy({
      agents: [{ agentId: 'gemini', protocol: 'gemini-generate-content', sources: ['platform'] }],
      protocolEndpoints: PUBLISHED_GEMINI_SURFACE,
    });

    expect(policy.enabled.has('gemini')).toBe(true);
    expect(policy.protocols.get('gemini')).toBe('gemini-generate-content');
    expect(policy.endpoints.get('gemini-generate-content'))
      .toBe('https://site.example.com/api/designer/gemini/{modelId}');
    expect(policy.refused).toEqual([]);
  });

  it('refuses a platform-only Gemini runtime with no generateContent surface', () => {
    const policy = resolveNextoreAgentPolicy({
      agents: [{ agentId: 'gemini', protocol: 'gemini-generate-content', sources: ['platform'] }],
    });

    expect(policy.enabled.has('gemini')).toBe(false);
    expect(policy.refused).toEqual([
      { agentId: 'gemini', protocol: 'gemini-generate-content', reason: 'endpoint_not_configured' },
    ]);
  });

  it('uses the deployment fallback only when the module publishes nothing', () => {
    const policy = resolveNextoreAgentPolicy(
      { agents: [{ agentId: 'claude', protocol: 'anthropic-messages' }] },
      ANTHROPIC_SURFACE,
    );

    expect(policy.enabled.has('claude')).toBe(true);
    expect(policy.endpoints.get('anthropic-messages')).toBe('https://site.example.com/anthropic/{tier}');
  });

  it('drops a malformed published surface instead of failing the read', () => {
    const policy = resolveNextoreAgentPolicy({
      agents: [{ agentId: 'claude', protocol: 'anthropic-messages' }],
      protocolEndpoints: [
        { protocol: 'anthropic-messages', baseUrl: 'not a url' },
        { protocol: 'openai-chat', baseUrl: 'https://ignored.example.com' },
        { protocol: 'acp', baseUrl: 'https://ignored.example.com' },
      ],
    });

    expect(policy.endpoints.size).toBe(0);
    // The surface is unusable, so the platform source is refused *inside* the
    // catalog; the runtime itself stays admitted because its external grant
    // still works. A malformed entry must never poison the whole read.
    expect(policy.enabled.has('claude')).toBe(true);
    expect(policy.refused).toEqual([]);

    const platformOnly = resolveNextoreAgentPolicy({
      agents: [
        { agentId: 'claude', protocol: 'anthropic-messages', sources: ['platform'] },
      ],
      protocolEndpoints: [{ protocol: 'anthropic-messages', baseUrl: 'not a url' }],
    });
    expect(platformOnly.refused).toEqual([
      { agentId: 'claude', protocol: 'anthropic-messages', reason: 'endpoint_not_configured' },
    ]);
  });

  it('honours the module verdict even when the protocol looks brokerable', () => {
    const enabled = resolveEnabledAgentIds([
      { agentId: 'opencode', protocol: 'openai-chat', supported: false },
    ]);

    expect(enabled.has('opencode')).toBe(false);
  });

  it('reports what it refused, with the reason', () => {
    const refused = listRefusedAgentDeclarations([
      { agentId: 'opencode', protocol: 'openai-chat' },
      { agentId: 'claude', protocol: 'anthropic-messages', sources: ['platform'] },
      { agentId: 'devin', protocol: 'acp' },
      { agentId: 'odd', protocol: 'carrier-pigeon' },
      { agentId: 'blocked', protocol: 'openai-chat', supported: false },
    ]);

    expect(refused).toEqual([
      { agentId: 'claude', protocol: 'anthropic-messages', reason: 'endpoint_not_configured' },
      { agentId: 'devin', protocol: 'acp', reason: 'bridge_unavailable' },
      { agentId: 'odd', protocol: 'carrier-pigeon', reason: 'protocol_unsupported' },
      { agentId: 'blocked', protocol: 'openai-chat', reason: 'module_verdict' },
    ]);
  });

  it('admits a runtime that brings its own provider even without a platform bridge', () => {
    // pi and deepseek-harness speak ACP: the platform cannot broker them, but
    // they reach models through their own configuration. Refusing them would
    // hide a runtime the administrator explicitly exposed.
    const enabled = resolveEnabledAgentIds([
      { agentId: 'pi', protocol: 'acp', sources: ['external'] },
      { agentId: 'deepseek-harness', protocol: 'acp' },
      { agentId: 'devin', protocol: 'acp' },
    ]);

    expect(enabled.has('pi')).toBe(true);
    expect(enabled.has('deepseek-harness')).toBe(true);
    // A vendor-login runtime still has no external path, so it stays refused.
    expect(enabled.has('devin')).toBe(false);
  });

  it('records the built-in runtime protocol so callers never special-case it', () => {
    const policy = resolveNextoreAgentPolicy([]);
    expect(policy.protocols.get(DEFAULT_NEXTORE_AGENT_ID)).toBe('openai-chat');
  });
});

describe('createNextoreAgentPolicyCache', () => {
  it('caches one read and reuses it inside the TTL', async () => {
    const load = vi.fn(async () => ({ agents: [{ agentId: 'opencode', protocol: 'openai-chat' }] }));
    const cache = createNextoreAgentPolicyCache({ load, ttlMs: 1_000, now: () => 100 });

    await cache.enabled('token');
    await cache.enabled('token');

    expect(load).toHaveBeenCalledTimes(1);
  });

  it('carries the protocol and its surface in the same snapshot as the allowlist', async () => {
    const load = vi.fn(async () => ({
      agents: [{ agentId: 'claude', protocol: 'anthropic-messages' }],
      protocolEndpoints: PUBLISHED_SURFACE,
    }));
    const cache = createNextoreAgentPolicyCache({ load });

    const policy = await cache.snapshot('token');

    expect(policy.enabled.has('claude')).toBe(true);
    expect(policy.protocols.get('claude')).toBe('anthropic-messages');
    // The run path reads the surface from this snapshot, so a page edit lands
    // on the next refresh without restarting the daemon.
    expect(policy.endpoints.get('anthropic-messages'))
      .toBe('https://site.example.com/api/designer/anthropic/{tier}');
  });

  it('fails closed to the built-in runtime when the module cannot answer', async () => {
    const cache = createNextoreAgentPolicyCache({
      load: async () => { throw new Error('unreachable'); },
    });

    expect([...(await cache.enabled('token'))]).toEqual([DEFAULT_NEXTORE_AGENT_ID]);
  });

  it('does not read the module without a session token', async () => {
    const load = vi.fn(async () => ({ agents: [{ agentId: 'opencode', protocol: 'openai-chat' }] }));
    const cache = createNextoreAgentPolicyCache({ load });

    const policy = await cache.snapshot(null);
    expect([...policy.enabled]).toEqual([DEFAULT_NEXTORE_AGENT_ID]);
    expect(policy.protocols.get(DEFAULT_NEXTORE_AGENT_ID)).toBe('openai-chat');
    expect(load).not.toHaveBeenCalled();
  });

  it('re-reads the module as soon as the module says its declaration changed', async () => {
    let active = 'pi';
    const load = vi.fn(async () => ({
      agents: [
        { agentId: 'pi', protocol: 'openai-chat' },
        { agentId: 'gemini', protocol: 'gemini-generate-content' },
      ],
      protocolEndpoints: PUBLISHED_GEMINI_SURFACE,
      defaultAgentId: active,
    }));
    const cache = createNextoreAgentPolicyCache({ load, ttlMs: 60_000, now: () => 100 });

    // Inside one TTL the snapshot is reused: this is the window in which a
    // saved administrator change used to be invisible to the run path.
    expect((await cache.snapshot('token')).defaultAgentId).toBe('pi');
    active = 'gemini';
    expect((await cache.snapshot('token')).defaultAgentId).toBe('pi');

    cache.reset();

    expect((await cache.snapshot('token')).defaultAgentId).toBe('gemini');
    expect(load).toHaveBeenCalledTimes(2);
  });
});

describe('invalidateNextoreAgentPolicy', () => {
  it('drops the snapshot but keeps the loader configured', async () => {
    let active = 'pi';
    const load = vi.fn(async () => ({
      agents: [
        { agentId: 'pi', protocol: 'openai-chat' },
        { agentId: 'gemini', protocol: 'gemini-generate-content' },
      ],
      protocolEndpoints: PUBLISHED_GEMINI_SURFACE,
      defaultAgentId: active,
    }));
    configureNextoreAgentPolicy({ load });
    try {
      expect((await nextoreAgentPolicy('token')).defaultAgentId).toBe('pi');
      active = 'gemini';
      expect(invalidateNextoreAgentPolicy()).toBe(true);
      expect((await nextoreAgentPolicy('token')).defaultAgentId).toBe('gemini');
      expect(load).toHaveBeenCalledTimes(2);
    } finally {
      resetNextoreAgentPolicy();
    }
  });

  it('reports that there was nothing to invalidate on a plain daemon', () => {
    resetNextoreAgentPolicy();
    expect(invalidateNextoreAgentPolicy()).toBe(false);
  });
});

describe('editionAgentGate with an allowlist', () => {
  it('keeps upstream unconstrained', () => {
    expect(editionAgentGate('upstream', 'claude', new Set(['byok-opencode']))).toBeNull();
  });

  it('runs the administrator default and ignores a member-named runtime', () => {
    const enabled = new Set(['byok-opencode', 'opencode']);

    expect(editionAgentGate('nextore', 'opencode', enabled, 'opencode')).toEqual({
      agentId: 'opencode',
    });
    // A stale member choice from the removed picker must not strand the member.
    expect(editionAgentGate('nextore', 'claude', enabled, 'opencode')).toEqual({
      agentId: 'opencode',
    });
  });

  it('defaults to the built-in runtime when no usable default is published', () => {
    expect(editionAgentGate('nextore', null, new Set(['opencode']), null)).toEqual({
      agentId: DEFAULT_NEXTORE_AGENT_ID,
    });
    expect(editionAgentGate('nextore', 'byok-opencode', new Set(['opencode']), 'not-enabled')).toEqual({
      agentId: DEFAULT_NEXTORE_AGENT_ID,
    });
  });

  it('falls back to the single-runtime behavior without a policy', () => {
    expect(editionAgentGate('nextore', 'claude')).toEqual({ agentId: DEFAULT_NEXTORE_AGENT_ID });
    expect(editionAgentGate('nextore', null)).toEqual({ agentId: DEFAULT_NEXTORE_AGENT_ID });
  });
});

describe('nextoreAgentPolicySourceFromResponse', () => {
  it('carries the published default runtime into the run gate', () => {
    const source = nextoreAgentPolicySourceFromResponse({
      agents: [{ agentId: 'gemini', protocol: 'gemini-generate-content' }],
      defaultAgentId: 'gemini',
      protocolEndpoints: PUBLISHED_GEMINI_SURFACE,
    });
    const policy = resolveNextoreAgentPolicy(source);

    expect(policy.defaultAgentId).toBe('gemini');
    expect(editionAgentGate('nextore', null, policy.enabled, policy.defaultAgentId)).toEqual({
      agentId: 'gemini',
    });
  });

  it('treats a missing answer as no declaration instead of widening', () => {
    for (const answer of [null, undefined, {}]) {
      const policy = resolveNextoreAgentPolicy(nextoreAgentPolicySourceFromResponse(answer));

      expect(policy.defaultAgentId).toBe(DEFAULT_NEXTORE_AGENT_ID);
      expect([...policy.enabled]).toEqual([DEFAULT_NEXTORE_AGENT_ID]);
    }
  });

  it('does not trust a published default the policy would refuse', () => {
    const source = nextoreAgentPolicySourceFromResponse({
      agents: [{ agentId: 'gemini', protocol: 'gemini-generate-content' }],
      defaultAgentId: 'claude',
      protocolEndpoints: PUBLISHED_GEMINI_SURFACE,
    });

    expect(resolveNextoreAgentPolicy(source).defaultAgentId).toBe(DEFAULT_NEXTORE_AGENT_ID);
  });
});

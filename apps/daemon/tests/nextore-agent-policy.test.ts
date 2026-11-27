import { describe, expect, it, vi } from 'vitest';

import { editionAgentGate } from '../src/edition/agent-selection.js';
import { createNextoreAgentPolicyCache } from '../src/nextore/agents/policy-cache.js';
import {
  DEFAULT_NEXTORE_AGENT_ID,
  listRefusedAgentDeclarations,
  resolveEnabledAgentIds,
} from '../src/nextore/agents/policy.js';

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
    expect(enabled.has('claude')).toBe(false);
    expect(enabled.has('devin')).toBe(false);
    expect(enabled.has(DEFAULT_NEXTORE_AGENT_ID)).toBe(true);
  });

  it('honours the module verdict even when the protocol looks brokerable', () => {
    const enabled = resolveEnabledAgentIds([
      { agentId: 'opencode', protocol: 'openai-chat', supported: false },
    ]);

    expect(enabled.has('opencode')).toBe(false);
  });

  it('reports what it refused, so the reason is answerable', () => {
    const refused = listRefusedAgentDeclarations([
      { agentId: 'opencode', protocol: 'openai-chat' },
      { agentId: 'claude', protocol: 'anthropic-messages' },
    ]);

    expect(refused.map((entry) => entry.agentId)).toEqual(['claude']);
  });
});

describe('createNextoreAgentPolicyCache', () => {
  it('caches one read and reuses it inside the TTL', async () => {
    const load = vi.fn(async () => [{ agentId: 'opencode', protocol: 'openai-chat' }]);
    const cache = createNextoreAgentPolicyCache({ load, ttlMs: 1_000, now: () => 100 });

    await cache.enabled('token');
    await cache.enabled('token');

    expect(load).toHaveBeenCalledTimes(1);
  });

  it('fails closed to the built-in runtime when the module cannot answer', async () => {
    const cache = createNextoreAgentPolicyCache({
      load: async () => { throw new Error('unreachable'); },
    });

    expect([...(await cache.enabled('token'))]).toEqual([DEFAULT_NEXTORE_AGENT_ID]);
  });

  it('does not read the module without a session token', async () => {
    const load = vi.fn(async () => [{ agentId: 'opencode', protocol: 'openai-chat' }]);
    const cache = createNextoreAgentPolicyCache({ load });

    expect([...(await cache.enabled(null))]).toEqual([DEFAULT_NEXTORE_AGENT_ID]);
    expect(load).not.toHaveBeenCalled();
  });
});

describe('editionAgentGate with an allowlist', () => {
  it('keeps upstream unconstrained', () => {
    expect(editionAgentGate('upstream', 'claude', new Set(['byok-opencode']))).toBeNull();
  });

  it('accepts an allowlisted runtime and refuses the rest', () => {
    const enabled = new Set(['byok-opencode', 'opencode']);

    expect(editionAgentGate('nextore', 'opencode', enabled)).toEqual({ agentId: 'opencode' });
    expect(editionAgentGate('nextore', 'claude', enabled)).toEqual({ reject: 'claude' });
  });

  it('defaults to the built-in runtime and never rejects it', () => {
    expect(editionAgentGate('nextore', null, new Set(['opencode']))).toEqual({
      agentId: DEFAULT_NEXTORE_AGENT_ID,
    });
    expect(editionAgentGate('nextore', 'byok-opencode', new Set(['opencode']))).toEqual({
      agentId: DEFAULT_NEXTORE_AGENT_ID,
    });
  });

  it('falls back to the single-runtime behavior without a policy', () => {
    expect(editionAgentGate('nextore', 'claude')).toEqual({ reject: 'claude' });
    expect(editionAgentGate('nextore', null)).toEqual({ agentId: DEFAULT_NEXTORE_AGENT_ID });
  });
});

import { describe, expect, it } from 'vitest';

import { nextoreRuntimeRows } from '../src/nextore/agents/catalogue.js';
import { resolveNextoreAgentPolicy } from '../src/nextore/agents/policy.js';
import type { RuntimeAgentDef } from '../src/runtimes/types.js';

const defs = [
  { id: 'byok-opencode', name: 'BYOK OpenCode', bin: 'opencode-cli' },
  { id: 'claude', name: 'Claude Code', bin: 'claude', docsUrl: 'https://docs/claude' },
  { id: 'codex', name: 'Codex CLI', bin: 'codex' },
  { id: 'copilot', name: 'GitHub Copilot', bin: 'copilot' },
] as unknown as RuntimeAgentDef[];

const policy = resolveNextoreAgentPolicy({
  agents: [
    { agentId: 'claude', protocol: 'anthropic-messages', supported: true },
    { agentId: 'codex', protocol: 'openai-chat', supported: true, sources: ['external'] },
  ],
  protocolEndpoints: [
    { protocol: 'anthropic-messages', baseUrl: 'https://gw.example.test/anthropic/{modelId}' },
  ],
});

function rows(env: Record<string, Record<string, string>> = {}) {
  return nextoreRuntimeRows(defs, policy, (agentId) => env[agentId] ?? {});
}

describe('nextoreRuntimeRows', () => {
  it('keeps every upstream runtime visible and says why it is unusable', () => {
    const all = rows();
    expect(all.map((row) => row.agentId)).toEqual(['byok-opencode', 'claude', 'codex', 'copilot']);

    const copilot = all.find((row) => row.agentId === 'copilot');
    expect(copilot).toMatchObject({ exposed: false, blockers: ['not_granted'] });
    expect(copilot?.capability.external.reason).toBe('vendor_login_required');
  });

  it('reports a granted runtime whose sources are all unusable', () => {
    const codex = rows().find((row) => row.agentId === 'codex');
    expect(codex).toMatchObject({
      exposed: true,
      protocol: 'openai-chat',
      grantedSources: ['external'],
      blockers: ['no_usable_source'],
    });
    // The protocol is brokerable, but the administrator granted external only.
    expect(codex?.capability.platform).toEqual({
      available: false,
      reason: 'source_not_enabled',
    });
  });

  it('clears the blocker once the administrator configures the gateway', () => {
    const codex = rows({
      codex: { OPENAI_BASE_URL: 'https://gw.example.test/v1', OPENAI_API_KEY: 'k' },
    }).find((row) => row.agentId === 'codex');
    expect(codex).toMatchObject({ blockers: [] });
    expect(codex?.capability.external.available).toBe(true);
  });

  it('exposes the built-in runtime with both sources', () => {
    const builtIn = rows().find((row) => row.agentId === 'byok-opencode');
    expect(builtIn).toMatchObject({
      exposed: true,
      protocol: 'openai-chat',
      grantedSources: ['platform', 'external'],
      blockers: [],
    });
  });

  it('separates an unprobed binary from a confirmed missing one', () => {
    const unprobed = rows().find((row) => row.agentId === 'claude');
    expect(unprobed?.installed).toBeNull();
    expect(unprobed?.version).toBeNull();

    const probed = nextoreRuntimeRows(
      defs,
      resolveNextoreAgentPolicy({
        agents: [{ agentId: 'claude', protocol: 'anthropic-messages', supported: true }],
        installables: [{ agentId: 'claude', packageSpec: '@anthropic-ai/claude-code@2.1.332' }],
      }),
      () => ({}),
      new Map([['claude', { installed: false, version: null }]]),
    ).find((row) => row.agentId === 'claude');
    expect(probed).toMatchObject({
      installed: false,
      installable: { packageSpec: '@anthropic-ai/claude-code@2.1.332' },
    });
  });
});

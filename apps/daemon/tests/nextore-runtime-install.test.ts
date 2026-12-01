import { describe, expect, it } from 'vitest';

import { isPinnedPackageSpec, parseNextoreInstallables } from '../src/nextore/agents/install.js';
import { resolveNextoreAgentPolicy } from '../src/nextore/agents/policy.js';

describe('install allowlist', () => {
  it('accepts only exact pinned versions', () => {
    expect(isPinnedPackageSpec('@anthropic-ai/claude-code@2.1.332')).toBe(true);
    expect(isPinnedPackageSpec('opencode-ai@1.18.18-1')).toBe(true);
    expect(isPinnedPackageSpec('opencode-ai@latest')).toBe(false);
    expect(isPinnedPackageSpec('opencode-ai@^1.2.0')).toBe(false);
    expect(isPinnedPackageSpec('opencode-ai@1.2')).toBe(false);
  });

  it('drops unpinned and malformed entries instead of failing the policy', () => {
    const installables = parseNextoreInstallables([
      { agentId: 'claude', packageSpec: '@anthropic-ai/claude-code@2.1.332' },
      { agentId: 'codex', package: 'latest' },
      { agentId: '', packageSpec: 'x@1.0.0' },
      { agentId: 'claude', packageSpec: 'other@9.9.9' },
    ]);
    expect(installables).toEqual([
      { agentId: 'claude', packageSpec: '@anthropic-ai/claude-code@2.1.332' },
    ]);
  });

  it('reaches the policy as a lookup the route can trust', () => {
    const policy = resolveNextoreAgentPolicy({
      agents: [{ agentId: 'claude', protocol: 'anthropic-messages', supported: true }],
      installables: [{ agentId: 'claude', packageSpec: '@anthropic-ai/claude-code@2.1.332' }],
    });
    expect(policy.installables.get('claude')).toBe('@anthropic-ai/claude-code@2.1.332');
    expect(policy.installables.has('codex')).toBe(false);
  });
});

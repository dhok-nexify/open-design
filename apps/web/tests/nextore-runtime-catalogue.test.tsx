// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import { RuntimeCatalogue } from '../src/nextore/RuntimeCatalogue';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const ROWS = [
  {
    agentId: 'byok-opencode',
    name: 'BYOK OpenCode',
    bin: 'opencode-cli',
    exposed: true,
    protocol: 'openai-chat',
    grantedSources: ['platform', 'external'],
    capability: {
      platform: { available: true },
      external: { available: false, reason: 'external_provider_not_configured' },
    },
    blockers: [],
    installed: null,
    version: null,
    installable: null,
  },
  {
    agentId: 'copilot',
    name: 'GitHub Copilot',
    bin: 'copilot',
    exposed: false,
    protocol: null,
    grantedSources: [],
    capability: {
      platform: { available: false, reason: 'protocol_unsupported' },
      external: { available: false, reason: 'vendor_login_required' },
    },
    blockers: ['not_granted'],
    installed: null,
    version: null,
    installable: null,
  },
];

const NOT_INSTALLED = {
  agentId: 'claude',
  name: 'Claude Code',
  bin: 'claude',
  exposed: true,
  protocol: 'anthropic-messages',
  grantedSources: ['external'],
  capability: {
    platform: { available: false, reason: 'endpoint_not_configured' },
    external: { available: false, reason: 'external_provider_not_configured' },
  },
  blockers: [],
  installed: false,
  version: null,
  installable: { packageSpec: '@anthropic-ai/claude-code@2.1.332' },
};

describe('RuntimeCatalogue', () => {
  it('lists every runtime with the obstacle each source would hit', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(
      JSON.stringify({ rows: ROWS }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    )));

    render(<RuntimeCatalogue />);

    await waitFor(() => expect(
      screen.getByTestId('nextore-runtime-row-copilot'),
    ).toBeTruthy());
    expect(screen.getByTestId('nextore-runtime-row-byok-opencode').textContent)
      .toContain('opencode-cli');
    // Blockers are long sentences, so the row keeps them as the badge's
    // description instead of stretching every row with an explanation.
    expect(
      screen.getByTestId('nextore-runtime-row-copilot')
        .querySelector('[title*="vendor login"]'),
    ).toBeTruthy();
  });

  it('offers an install only for the pinned package policy allowed', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      calls.push(String(url));
      if (String(init?.method ?? 'GET') === 'POST') {
        return new Response(JSON.stringify({
          job: {
            id: 'job-1',
            agentId: 'claude',
            packageSpec: '@anthropic-ai/claude-code@2.1.332',
            status: 'running',
            message: 'Installing…',
            binaryPath: null,
          },
        }), { status: 202, headers: { 'content-type': 'application/json' } });
      }
      return new Response(JSON.stringify({ rows: [NOT_INSTALLED], probed: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }));

    render(<RuntimeCatalogue />);

    const button = await screen.findByRole('button', { name: 'Install' });
    expect(screen.getByTestId('nextore-runtime-row-claude').textContent)
      .toContain('@anthropic-ai/claude-code@2.1.332');

    fireEvent.click(button);

    await waitFor(() => expect(calls).toContain(
      '/api/designer/runtimes/claude/install',
    ));
  });

  it('says unknown rather than guessing an installed state it never probed', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(
      JSON.stringify({ rows: ROWS, probed: false }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    )));

    render(<RuntimeCatalogue />);

    await waitFor(() => expect(screen.getByTestId('nextore-runtime-row-copilot')).toBeTruthy());
    expect(screen.getByTestId('nextore-runtime-row-copilot').textContent)
      .toContain('Not checked');
  });

  it('is absent for a viewer the daemon refuses', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(
      JSON.stringify({ error: 'ADMIN_REQUIRED' }),
      { status: 403, headers: { 'content-type': 'application/json' } },
    )));

    render(<RuntimeCatalogue />);

    await waitFor(() => expect(
      screen.queryByTestId('nextore-runtime-catalogue'),
    ).toBeNull());
  });
});

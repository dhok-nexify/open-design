// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';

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
  },
];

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
    expect(screen.getByTestId('nextore-runtime-row-copilot').textContent)
      .toContain('vendor login');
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

// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import { NextoreExecutionSettings } from '../src/nextore/ExecutionSettings';
import {
  NEXTORE_MODEL_STORAGE_KEY,
  nextoreModelStorageKeyForProject,
  subscribeNextoreModelKey,
} from '../src/nextore/model';

const AGENTS = [
  {
    id: 'byok-opencode',
    name: 'opencode',
    bin: 'opencode',
    available: true,
    version: '1.2.3',
  },
  {
    id: 'claude-code',
    name: 'Claude Code',
    bin: 'claude',
    available: false,
  },
];

function stubCatalog(): void {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
    ok: true,
    json: async () => ({
      models: [
        { modelKey: 'fast', name: 'Fast', source: 'preset', capabilities: [] },
        { modelKey: 'expert', name: 'Expert', source: 'preset', capabilities: [] },
        { modelKey: 'model:42', name: 'qwen3:8b', source: 'custom', capabilities: [] },
      ],
    }),
  }));
}

// Same catalog, but as a real Response so a test can route several endpoints
// through one stub without losing the shape the page expects.
function stubCatalogResponse(): Response {
  return new Response(JSON.stringify({
    models: [
      { modelKey: 'fast', name: 'Fast', source: 'preset', capabilities: [] },
      { modelKey: 'expert', name: 'Expert', source: 'preset', capabilities: [] },
      { modelKey: 'model:42', name: 'qwen3:8b', source: 'custom', capabilities: [] },
    ],
  }), { status: 200, headers: { 'content-type': 'application/json' } });
}

beforeEach(() => {
  window.localStorage.clear();
  stubCatalog();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

describe('NextoreExecutionSettings', () => {
  it('does not present a fake platform/local-CLI mode switch', () => {
    render(<NextoreExecutionSettings agents={AGENTS} daemonLive />);

    expect(screen.queryByTestId('nextore-execution-mode-platform')).toBeNull();
    expect(screen.queryByTestId('nextore-execution-mode-local')).toBeNull();
    // Runtimes are cards, the same grammar the upstream page uses, so there is
    // no parallel "mode" switch and no bare dropdown standing in for one.
    expect(screen.getByTestId('nextore-execution-runtime-byok-opencode').className)
      .toContain('agent-card');
  });

  it('names the preference scope so Home and project defaults cannot be confused', () => {
    const { rerender } = render(<NextoreExecutionSettings agents={AGENTS} daemonLive />);
    expect(screen.getByTestId('nextore-execution-scope').textContent).toBe('Default for new projects');

    rerender(<NextoreExecutionSettings agents={AGENTS} daemonLive projectId="project-1" />);
    expect(screen.getByTestId('nextore-execution-scope').textContent).toBe('This project');
  });

  it('selects the administrator-approved runtime that is active', () => {
    render(
      <NextoreExecutionSettings
        agents={[
          ...AGENTS,
          { id: 'codex', name: 'Codex', bin: 'codex', available: true, authStatus: 'ok' },
        ]}
        daemonLive
        activeAgentId="codex"
        onAgentChange={() => undefined}
      />,
    );

    const activeCard = screen.getByTestId('nextore-execution-runtime-codex');
    expect(activeCard.className).toContain('active');
    expect((
      screen.getByTestId('nextore-execution-runtime-select-codex') as HTMLButtonElement
    ).getAttribute('aria-pressed')).toBe('true');
  });

  it('keeps the platform model available while an approved runtime is active', async () => {
    render(
      <NextoreExecutionSettings
        agents={[
          ...AGENTS,
          { id: 'codex', name: 'Codex', bin: 'codex', available: true, authStatus: 'ok' },
        ]}
        daemonLive
        activeAgentId="codex"
      />,
    );

    // The daemon points every admitted runtime at the platform endpoint, so the
    // model picker stays the single source of truth regardless of runtime.
    await waitFor(() => expect(screen.getByRole('option', { name: 'qwen3:8b' })).toBeTruthy());
    expect((screen.getByTestId('nextore-execution-model') as HTMLSelectElement).disabled).toBe(false);
  });

  it('leaves the tier as the only model control when there is nothing to override', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        models: [
          { modelKey: 'fast', name: 'Fast', source: 'preset', capabilities: [] },
          { modelKey: 'expert', name: 'Expert', source: 'preset', capabilities: [] },
        ],
      }),
    }));

    render(
      <NextoreExecutionSettings
        agents={AGENTS}
        daemonLive
        activeAgentId="byok-opencode"
      />,
    );

    await waitFor(() => expect(screen.getByTestId('nextore-tier-fast')).toBeTruthy());
    expect(screen.queryByTestId('nextore-execution-model')).toBeNull();
  });

  it('keeps the tier and hides the dropdown when the platform offers no concrete model', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        agentId: 'claude',
        sources: [{ source: 'platform', available: true, models: [] }],
        models: [],
      }),
    }));
    window.localStorage.setItem(NEXTORE_MODEL_STORAGE_KEY, 'platform:fast');

    render(
      <NextoreExecutionSettings
        agents={[{ id: 'claude', name: 'Claude Code', bin: 'claude', available: true }]}
        daemonLive
        activeAgentId="claude"
        onAgentChange={() => undefined}
      />,
    );

    await waitFor(() => expect(screen.getByTestId('nextore-tier-fast')).toBeTruthy());
    // Nothing to override with, so a model dropdown would be a dead control.
    expect(screen.queryByTestId('nextore-execution-model')).toBeNull();
    expect(window.localStorage.getItem(NEXTORE_MODEL_STORAGE_KEY)).toBe('platform:fast');
  });

  it('moves a preference saved against an external provider back to the tier', async () => {
    window.localStorage.setItem(NEXTORE_MODEL_STORAGE_KEY, 'external:opus');

    render(<NextoreExecutionSettings agents={AGENTS} daemonLive activeAgentId="byok-opencode" />);

    // The stored key stops naming a provider that no longer exists; which tier
    // it lands on comes from the member's own tier preference.
    await waitFor(() => expect(window.localStorage.getItem(NEXTORE_MODEL_STORAGE_KEY))
      .toMatch(/^platform:(fast|expert)$/u));
    // The page has no source picker to strand a member on anymore.
    expect(screen.queryByTestId('nextore-execution-source')).toBeNull();
  });

  it('writes the picked model to the Home-level preference', async () => {
    const seen = vi.fn();
    const unsubscribe = subscribeNextoreModelKey(seen);
    // The model picker lives on the selected runtime's card, so the test names
    // the runtime whose config it is exercising.
    render(<NextoreExecutionSettings agents={AGENTS} daemonLive activeAgentId="byok-opencode" />);

    await waitFor(() => expect(screen.getByRole('option', { name: 'qwen3:8b' })).toBeTruthy());
    fireEvent.change(screen.getByTestId('nextore-execution-model'), {
      target: { value: 'platform:model:42' },
    });

    expect(window.localStorage.getItem(NEXTORE_MODEL_STORAGE_KEY)).toBe('platform:model:42');
    expect(seen).toHaveBeenCalled();
    unsubscribe();
  });

  it('scopes the preference to the project when one is open', () => {
    render(
      <NextoreExecutionSettings
        agents={AGENTS}
        daemonLive
        projectId="project-1"
        activeAgentId="byok-opencode"
      />,
    );

    fireEvent.click(screen.getByTestId('nextore-tier-fast'));

    expect(window.localStorage.getItem(nextoreModelStorageKeyForProject('project-1'))).toBe('platform:fast');
    expect(window.localStorage.getItem(NEXTORE_MODEL_STORAGE_KEY)).toBeNull();
  });

  it('shows only runnable runtimes', () => {
    render(<NextoreExecutionSettings agents={AGENTS} daemonLive activeAgentId="byok-opencode" />);

    expect(screen.getByTestId('nextore-execution-runtime-byok-opencode')).toBeTruthy();
    expect(screen.queryByTestId('nextore-execution-runtime-claude-code')).toBeNull();
  });

  it('lets a member choose among multiple approved runtimes', () => {
    const onAgentChange = vi.fn();
    render(
      <NextoreExecutionSettings
        agents={[
          ...AGENTS,
          { id: 'codex', name: 'Codex', bin: 'codex', available: true, authStatus: 'ok' },
        ]}
        daemonLive
        activeAgentId="byok-opencode"
        onAgentChange={onAgentChange}
      />,
    );

    fireEvent.click(screen.getByTestId('nextore-execution-runtime-select-codex'));
    expect(onAgentChange).toHaveBeenCalledWith('codex');
  });

  it('offers an approved runtime even when its vendor login is absent', () => {
    const onAgentChange = vi.fn();
    render(
      <NextoreExecutionSettings
        agents={[
          {
            id: 'byok-opencode',
            name: 'opencode',
            bin: 'opencode-cli',
            available: true,
            authStatus: 'ok',
          },
          {
            id: 'codex',
            name: 'Codex',
            bin: 'codex',
            available: true,
            authStatus: 'missing',
          },
        ]}
        daemonLive
        activeAgentId="byok-opencode"
        onAgentChange={onAgentChange}
      />,
    );

    // The daemon brokers the platform credential for approved runtimes, so a
    // CLI's own login status is not a selection blocker in this edition.
    fireEvent.click(screen.getByTestId('nextore-execution-runtime-select-codex'));
    expect(onAgentChange).toHaveBeenCalledWith('codex');
  });

  it('keeps the runtime list in a loading state during the initial probe', () => {
    render(<NextoreExecutionSettings agents={[]} agentsLoading daemonLive />);
    // The page carries independent async regions (the runtime probe and the
    // administrator inventory), so the assertion names the one it is about
    // instead of assuming it is the only live region on screen.
    expect(screen.getAllByRole('status').some(
      (region) => (region.textContent ?? '').includes('Scanning'),
    )).toBe(true);
  });

  it('adopts the member default from the daemon and mirrors later changes back', async () => {
    const puts: Array<Record<string, unknown>> = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      const method = String(init?.method ?? 'GET').toUpperCase();
      const target = String(url);
      if (method === 'PUT' && target.includes('/api/nextore/preferences')) {
        puts.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (target.includes('/api/nextore/preferences')) {
        return new Response(JSON.stringify({
          personal: { modelSource: 'platform', modelKey: 'model:42' },
          workspace: null,
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response(JSON.stringify({
        models: [
          { modelKey: 'fast', name: 'Fast', source: 'preset', capabilities: [] },
          { modelKey: 'expert', name: 'Expert', source: 'preset', capabilities: [] },
          { modelKey: 'model:42', name: 'qwen3:8b', source: 'custom', capabilities: [] },
        ],
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }));

    render(<NextoreExecutionSettings agents={AGENTS} daemonLive activeAgentId="byok-opencode" />);

    await waitFor(() => expect(
      (screen.getByTestId('nextore-execution-model') as HTMLSelectElement).value,
    ).toBe('platform:model:42'));

    // Fast and Expert are the tier control; the dropdown only carries the
    // concrete catalog models.
    fireEvent.click(screen.getByTestId('nextore-tier-fast'));

    // Ordering between the adoption write and this one is not the contract;
    // that the member's own change reaches the daemon is.
    await waitFor(() => expect(puts.some((body) => (
      body.scope === 'personal'
      && (body.preference as Record<string, unknown>).modelSource === 'platform'
      && (body.preference as Record<string, unknown>).modelKey === 'fast'
      && (body.preference as Record<string, unknown>).tier === 'fast'
    ))).toBe(true));
  });

  function stubPreferences(bundle: Record<string, unknown>) {
    const puts: Array<Record<string, unknown>> = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      const method = String(init?.method ?? 'GET').toUpperCase();
      const target = String(url);
      if (method === 'PUT' && target.includes('/api/nextore/preferences')) {
        puts.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (target.includes('/api/nextore/preferences')) {
        return new Response(JSON.stringify(bundle), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return stubCatalogResponse();
    }));
    return puts;
  }

  it('lets a workspace manager publish the team default', async () => {
    const puts = stubPreferences({
      personal: null,
      workspace: { modelSource: 'platform', modelKey: 'expert' },
      workspaceId: 41,
      canManageWorkspace: true,
      workspaceIsTeam: true,
    });

    render(
      <NextoreExecutionSettings
        agents={AGENTS}
        daemonLive
        activeAgentId="byok-opencode"
        workspaceId={41}
        workspaceName="Design team"
      />,
    );

    const button = await screen.findByTestId('nextore-team-default-save');
    expect(screen.getByText(/Design team starts new members/)).toBeTruthy();

    fireEvent.click(button);

    await waitFor(() => expect(puts.some((body) => (
      body.scope === 'workspace' && body.workspaceId === 41
    ))).toBe(true));
  });

  it('tells a non-manager the team default is read-only', async () => {
    stubPreferences({
      personal: null,
      workspace: { modelSource: 'platform', modelKey: 'expert' },
      workspaceId: 41,
      canManageWorkspace: false,
      workspaceIsTeam: true,
    });

    render(
      <NextoreExecutionSettings
        agents={AGENTS}
        daemonLive
        activeAgentId="byok-opencode"
        workspaceId={41}
        workspaceName="Design team"
      />,
    );

    await waitFor(() => expect(screen.getByText('Workspace default')).toBeTruthy());
    expect(screen.queryByTestId('nextore-team-default-save')).toBeNull();
    expect(screen.getByText(/Only a manager/)).toBeTruthy();
  });
});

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
  it('states the execution mode instead of offering a choice that does not exist', () => {
    render(<NextoreExecutionSettings agents={AGENTS} daemonLive />);

    const platform = screen.getByTestId('nextore-execution-mode-platform');
    const local = screen.getByTestId('nextore-execution-mode-local');
    expect(platform.textContent).toContain('NexTore platform');
    // Local CLI cannot run in this edition: the row explains why, and the mode
    // block holds no control to tab into or to announce as an option.
    expect(local.textContent).toContain('Configured by an administrator; not edited here');
    const modeGroup = screen.getByTestId('nextore-execution').querySelector('dl');
    expect(modeGroup?.querySelectorAll('button, input')).toHaveLength(0);
  });

  it('names the preference scope so Home and project defaults cannot be confused', () => {
    const { rerender } = render(<NextoreExecutionSettings agents={AGENTS} daemonLive />);
    expect(screen.getByTestId('nextore-execution-scope').textContent).toBe('Default for new projects');

    rerender(<NextoreExecutionSettings agents={AGENTS} daemonLive projectId="project-1" />);
    expect(screen.getByTestId('nextore-execution-scope').textContent).toBe('This project');
  });

  it('marks the administrator-approved local runtime as active when it is selected', () => {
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

    expect(screen.getByTestId('nextore-execution-mode-platform').textContent).not.toContain('In use');
    expect(screen.getByTestId('nextore-execution-mode-local').textContent).toContain('In use');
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
    expect((screen.getByTestId('nextore-execution-model') as HTMLSelectElement).disabled).toBe(false);
    await waitFor(() => expect(screen.getByRole('option', { name: 'qwen3:8b' })).toBeTruthy());
  });

  it('writes the picked model to the Home-level preference', async () => {
    const seen = vi.fn();
    const unsubscribe = subscribeNextoreModelKey(seen);
    render(<NextoreExecutionSettings agents={AGENTS} daemonLive />);

    await waitFor(() => expect(screen.getByRole('option', { name: 'qwen3:8b' })).toBeTruthy());
    fireEvent.change(screen.getByTestId('nextore-execution-model'), {
      target: { value: 'model:42' },
    });

    expect(window.localStorage.getItem(NEXTORE_MODEL_STORAGE_KEY)).toBe('model:42');
    expect(seen).toHaveBeenCalled();
    unsubscribe();
  });

  it('scopes the preference to the project when one is open', () => {
    render(<NextoreExecutionSettings agents={AGENTS} daemonLive projectId="project-1" />);

    fireEvent.click(screen.getByTestId('nextore-tier-fast'));

    expect(window.localStorage.getItem(nextoreModelStorageKeyForProject('project-1'))).toBe('fast');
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

    const select = screen.getByTestId('nextore-execution-runtime');
    fireEvent.change(select, { target: { value: 'codex' } });
    expect(onAgentChange).toHaveBeenCalledWith('codex');
  });

  it('does not offer installed runtimes that are not authenticated', () => {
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
      />,
    );

    expect(screen.queryByTestId('nextore-execution-runtime-codex')).toBeNull();
    expect(screen.queryByTestId('nextore-execution-runtime')).toBeNull();
  });

  it('keeps the runtime list in a loading state during the initial probe', () => {
    render(<NextoreExecutionSettings agents={[]} agentsLoading daemonLive />);
    expect(screen.getByRole('status').textContent).toContain('Scanning...');
  });
});

// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import { ModelSelect } from '../src/nextore/ModelSelect';
import { nextoreModelLabel } from '../src/nextore/model-catalog';
import {
  readStoredNextoreModelKey,
  readStoredNextoreModelKeyForProject,
  subscribeNextoreModelKey,
  writeStoredNextoreModelKey,
  writeStoredNextoreModelKeyForProject,
} from '../src/nextore/model';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('ModelSelect', () => {
  it('uses a labeled native select and offers platform models', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        models: [
          { modelKey: 'fast', name: 'Fast', source: 'preset', capabilities: [] },
          { modelKey: 'expert', name: 'Expert', source: 'preset', capabilities: [] },
          { modelKey: 'model:42', name: 'qwen3:8b', source: 'custom', capabilities: ['tools'] },
        ],
      }),
    });
    vi.stubGlobal('fetch', fetchMock);
    const onChange = vi.fn();

    render(<ModelSelect value="platform:expert" onChange={onChange} />);
    const select = screen.getByLabelText('Model');
    expect(select.tagName).toBe('SELECT');

    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      '/api/designer/models',
      expect.objectContaining({ headers: { accept: 'application/json' } }),
    ));
    // The platform id stays the value; the label is the model's own name, never the id.
    expect(screen.getByRole('option', { name: 'qwen3:8b' })).toBeTruthy();
    expect(screen.queryByRole('option', { name: '42' })).toBeNull();

    fireEvent.change(select, { target: { value: 'platform:model:42' } });
    expect(onChange).toHaveBeenCalledWith('platform:model:42');
  });

  it('opens execution settings from the adjacent labelled button', () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ models: [] }),
    }));
    const onOpenSettings = vi.fn();

    render(
      <ModelSelect
        value="expert"
        onChange={() => undefined}
        onOpenSettings={onOpenSettings}
      />,
    );

    fireEvent.click(screen.getByTestId('nextore-model-select-settings'));
    expect(onOpenSettings).toHaveBeenCalledOnce();
  });

  it('describes the picker with the runtime it will run on', () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ models: [] }),
    }));

    render(
      <ModelSelect
        value="platform:expert"
        onChange={() => undefined}
        agentId="claude"
        agentName="Claude Code"
      />,
    );

    const select = screen.getByLabelText('Model');
    const describedBy = select.getAttribute('aria-describedby');
    expect(describedBy).toBeTruthy();
    expect(document.getElementById(describedBy as string)?.textContent).toBe('Claude Code');
  });

  it('keeps tier presets when the catalog is partial or malformed', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        models: [
          { modelKey: 'model:42', name: 'qwen3:8b', source: 'custom', capabilities: [] },
          { modelKey: 42, name: 'invalid key', source: 'custom', capabilities: [] },
          { modelKey: 'model:43', name: '', source: 'custom', capabilities: [] },
        ],
      }),
    }));

    render(<ModelSelect value="platform:model:999" onChange={() => undefined} />);

    expect(screen.getByRole('option', { name: 'Fast' })).toBeTruthy();
    expect(screen.getByRole('option', { name: 'Expert' })).toBeTruthy();
    await waitFor(() => expect(screen.getByRole('option', { name: 'qwen3:8b' })).toBeTruthy());
    expect(screen.getByRole('option', { name: 'model:999 — Unavailable' })).toBeTruthy();
  });

  it('separates the tiers from the allowlisted platform catalog', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        agentId: 'claude',
        sources: [
          {
            source: 'platform',
            available: true,
            models: [
              { modelKey: 'fast', name: 'Fast', source: 'preset', providerSource: 'platform', capabilities: [], available: true },
              { modelKey: 'expert', name: 'Expert', source: 'preset', providerSource: 'platform', capabilities: [], available: true },
              { modelKey: 'model:42', name: 'qwen3:8b', source: 'standard', providerSource: 'platform', capabilities: [], available: true },
            ],
          },
        ],
        models: [],
      }),
    }));

    render(<ModelSelect value="platform:fast" agentId="claude" onChange={() => undefined} />);

    // A tier is a product promise; an allowlisted model is an escape hatch.
    // Mixing them in one group made the catalog model read as a third tier.
    const tiers = await screen.findByRole('group', { name: 'Tier' });
    expect(within(tiers).getByRole('option', { name: 'Fast' })).toBeTruthy();
    expect(within(tiers).queryByRole('option', { name: 'qwen3:8b' })).toBeNull();

    const advanced = screen.getByRole('group', { name: /More models/ });
    expect(within(advanced).getByRole('option', { name: 'qwen3:8b' })).toBeTruthy();
    expect(within(advanced).queryByRole('option', { name: 'Fast' })).toBeNull();
  });

  it('groups sources and offers the agent own models when the platform is unavailable', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        agentId: 'claude',
        sources: [
          {
            source: 'platform',
            available: false,
            reason: 'endpoint_not_configured',
            models: [],
          },
          {
            source: 'external',
            available: true,
            models: [
              {
                modelKey: 'opus',
                name: 'Opus (alias)',
                source: 'external',
                providerSource: 'external',
                capabilities: [],
                available: true,
              },
            ],
          },
        ],
        models: [],
      }),
    });
    vi.stubGlobal('fetch', fetchMock);
    const onChange = vi.fn();

    render(<ModelSelect value="" agentId="claude" onChange={onChange} />);

    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      '/api/designer/models?agentId=claude',
      expect.objectContaining({ headers: { accept: 'application/json' } }),
    ));
    expect(screen.getByRole('option', { name: 'Opus (alias)' })).toBeTruthy();
    expect(screen.queryByRole('option', { name: 'Fast' })).toBeNull();

    fireEvent.change(screen.getByLabelText('Model'), { target: { value: 'external:opus' } });
    expect(onChange).toHaveBeenCalledWith('external:opus');
  });

  it('names the runtime next to the model', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        agentId: 'claude',
        sources: [
          {
            source: 'platform',
            available: true,
            models: [{
              modelKey: 'expert',
              name: 'Expert',
              source: 'preset',
              providerSource: 'platform',
              capabilities: [],
              available: true,
            }],
          },
        ],
        models: [],
      }),
    }));

    render(
      <ModelSelect
        value="platform:expert"
        agentId="claude"
        agentName="Claude Code"
        onChange={() => undefined}
      />,
    );

    await waitFor(() => expect(screen.getByText('Claude Code')).toBeTruthy());
    expect(screen.queryByTestId('nextore-model-select-status')).toBeNull();
  });

  it('flags a selection that cannot run instead of looking selectable', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        agentId: 'claude',
        sources: [
          { source: 'platform', available: false, reason: 'endpoint_not_configured', models: [] },
        ],
        models: [],
      }),
    }));

    render(
      <ModelSelect
        value="platform:expert"
        agentId="claude"
        agentName="Claude Code"
        onChange={() => undefined}
      />,
    );

    const status = await waitFor(() => screen.getByTestId('nextore-model-select-status'));
    expect(status.textContent).toContain('Anthropic Messages gateway');
  });
});

describe('nextore model preference', () => {
  it('migrates the legacy tier key once and treats the model key as authoritative', () => {
    const values = new Map<string, string>([
      ['open-design:nextore-tier:project-1', 'fast'],
    ]);
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => { values.set(key, value); },
    };

    expect(readStoredNextoreModelKeyForProject('project-1', storage)).toBe('platform:fast');
    expect(values.get('open-design:nextore-model:project-1')).toBe('platform:fast');

    writeStoredNextoreModelKeyForProject('project-1', 'platform:model:42', storage);
    expect(readStoredNextoreModelKeyForProject('project-1', storage)).toBe('platform:model:42');
  });

  it('migrates the global legacy tier without overriding a saved model', () => {
    const values = new Map<string, string>([
      ['open-design:nextore-tier', 'fast'],
    ]);
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: () => undefined,
    };
    expect(readStoredNextoreModelKey(storage)).toBe('platform:fast');

    values.set('open-design:nextore-model', 'model:7');
    expect(readStoredNextoreModelKey(storage)).toBe('platform:model:7');
  });

  it('lets a new project inherit the current Home-level model', () => {
    const values = new Map<string, string>([
      ['open-design:nextore-model', 'model:9'],
    ]);
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => { values.set(key, value); },
    };
    expect(readStoredNextoreModelKeyForProject('project-new', storage)).toBe('platform:model:9');
  });

  it('does not notify subscribers after a failed storage write', () => {
    const listener = vi.fn();
    const unsubscribe = subscribeNextoreModelKey(listener);
    const throwing = {
      getItem: () => null,
      setItem: () => { throw new Error('blocked'); },
    };

    writeStoredNextoreModelKey('model:42', throwing);
    writeStoredNextoreModelKeyForProject('project-1', 'model:42', throwing);

    expect(listener).not.toHaveBeenCalled();
    unsubscribe();
  });
});

describe('nextoreModelLabel', () => {
  it('drops a detail that only repeats the model name', () => {
    expect(nextoreModelLabel({ name: 'Fast', detail: 'fast' })).toBe('Fast');
    expect(nextoreModelLabel({ name: 'Fast', detail: ' Fast ' })).toBe('Fast');
  });

  it('keeps the concrete model a tier resolves to', () => {
    expect(nextoreModelLabel({ name: 'Fast', detail: 'claude-haiku-4-5' }))
      .toBe('Fast · claude-haiku-4-5');
    expect(nextoreModelLabel({ name: 'qwen3:8b' })).toBe('qwen3:8b');
  });
});

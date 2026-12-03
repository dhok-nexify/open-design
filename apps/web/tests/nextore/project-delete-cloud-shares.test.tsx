// @vitest-environment jsdom

import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Project } from '../../src/types';

// features.ts resolves the edition once at import time, so each case re-imports
// the module graph after setting the public env var.
async function loadHooks(edition: 'nextore' | 'upstream') {
  vi.stubEnv('NEXT_PUBLIC_OD_EDITION', edition);
  vi.resetModules();
  const deleteFlow = await import('../../src/components/project-actions/useProjectDeleteFlow');
  const batch = await import('../../src/components/project-actions/useBatchProjectShareCount');
  return {
    useProjectDeleteFlow: deleteFlow.useProjectDeleteFlow,
    useBatchProjectShareCount: batch.useBatchProjectShareCount,
  };
}

const project = (id: string, name: string): Project => ({
  id, name, skillId: null, designSystemId: null, createdAt: 1, updatedAt: 2,
  status: { value: 'not_started' },
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe('project delete Share-state gate', () => {
  it('NexTore lets a contextless project confirm without a Cloud share read', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const { useProjectDeleteFlow } = await loadHooks('nextore');
    const onDelete = vi.fn(async () => true);
    const { result } = renderHook(() => useProjectDeleteFlow({
      onDelete, analyticsPage: 'home', workspaceContext: null,
    }));

    act(() => { result.current.request(project('p1', 'P1')); });
    expect(result.current.shareReadStatus).toBe('ready');
    expect(result.current.activeShareCount).toBe(0);

    await act(async () => { await result.current.commit(); });
    expect(onDelete).toHaveBeenCalledWith('p1');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('upstream still refuses a contextless confirmation', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const { useProjectDeleteFlow } = await loadHooks('upstream');
    const onDelete = vi.fn(async () => true);
    const { result } = renderHook(() => useProjectDeleteFlow({
      onDelete, analyticsPage: 'home', workspaceContext: null,
    }));

    act(() => { result.current.request(project('p1', 'P1')); });
    expect(result.current.shareReadStatus).toBe('error');

    await act(async () => { await result.current.commit(); });
    expect(onDelete).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('NexTore batch delete knows the count is zero without a workspace context', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const { useBatchProjectShareCount } = await loadHooks('nextore');
    const { result } = renderHook(() => useBatchProjectShareCount(['p1', 'p2'], null));

    await waitFor(() => expect(result.current.count).toBe(0));
    expect(result.current.pending).toBe(false);
    expect(result.current.failed).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

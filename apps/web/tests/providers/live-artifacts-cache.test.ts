import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchLiveArtifacts, invalidateLiveArtifacts } from '../../src/providers/registry';

function okJson(body: unknown) {
  return { ok: true, status: 200, json: async () => body } as unknown as Response;
}

describe('live artifact snapshot cache', () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
    invalidateLiveArtifacts();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    invalidateLiveArtifacts();
  });

  it('serves a fresh snapshot without asking again', async () => {
    fetchMock.mockResolvedValue(okJson({ liveArtifacts: [{ id: 'a' }] }));

    const first = await fetchLiveArtifacts('p1');
    const second = await fetchLiveArtifacts('p1');

    expect(first).toEqual([{ id: 'a' }]);
    expect(second).toEqual([{ id: 'a' }]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('returns the stale snapshot immediately and revalidates once in the background', async () => {
    fetchMock.mockResolvedValueOnce(okJson({ liveArtifacts: [{ id: 'old' }] }));
    await fetchLiveArtifacts('p1');

    vi.setSystemTime(31_000);
    fetchMock.mockResolvedValueOnce(okJson({ liveArtifacts: [{ id: 'new' }] }));

    const stale = await fetchLiveArtifacts('p1');
    expect(stale).toEqual([{ id: 'old' }]);
    await vi.runAllTicks();
    expect(fetchMock).toHaveBeenCalledTimes(2);

    const refreshed = await fetchLiveArtifacts('p1');
    expect(refreshed).toEqual([{ id: 'new' }]);
  });

  it('caches a 404 as "no artifacts on this device"', async () => {
    fetchMock.mockResolvedValueOnce({ ok: false, status: 404 } as unknown as Response);

    expect(await fetchLiveArtifacts('p-missing')).toEqual([]);
    expect(await fetchLiveArtifacts('p-missing')).toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('does not cache a failed read', async () => {
    fetchMock.mockResolvedValueOnce({ ok: false, status: 500 } as unknown as Response);
    fetchMock.mockResolvedValueOnce(okJson({ liveArtifacts: [{ id: 'a' }] }));

    expect(await fetchLiveArtifacts('p1')).toEqual([]);
    expect(await fetchLiveArtifacts('p1')).toEqual([{ id: 'a' }]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

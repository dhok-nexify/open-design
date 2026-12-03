// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/nextore/features', () => ({
  NEXTORE_WEB_EDITION: 'nextore',
  isFeatureEnabled: () => true,
}));

import {
  NEXTORE_ACTIVITY_INTERVAL_MS,
  installNextoreActivityBeacon,
  resetNextoreActivityBeaconForTests,
} from '../src/nextore/activity-beacon';
import {
  clearSignedOut,
  markSignedOut,
  resetAuthSyncForTests,
} from '../src/nextore/sign-out';

function pointer(): void {
  window.dispatchEvent(new Event('pointerdown'));
}

beforeEach(() => {
  window.sessionStorage.clear();
  clearSignedOut();
  resetNextoreActivityBeaconForTests();
});

afterEach(() => {
  resetNextoreActivityBeaconForTests();
  resetAuthSyncForTests();
  clearSignedOut();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  delete (document as unknown as Record<string, unknown>).visibilityState;
});

describe('NexTore activity beacon', () => {
  it('posts on install and throttles real input to once a minute', () => {
    let clock = 1_000;
    const fetchImpl = vi.fn(async () => new Response(null, { status: 204 }));
    installNextoreActivityBeacon({
      fetchImpl: fetchImpl as unknown as typeof fetch,
      now: () => clock,
    });

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl).toHaveBeenCalledWith('/auth/activity', expect.objectContaining({
      method: 'POST',
      credentials: 'same-origin',
      keepalive: true,
    }));

    pointer();
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    clock += NEXTORE_ACTIVITY_INTERVAL_MS;
    pointer();
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('does not refresh a signed-out tab', () => {
    let clock = 1_000;
    const fetchImpl = vi.fn(async () => new Response(null, { status: 204 }));
    markSignedOut();
    installNextoreActivityBeacon({
      fetchImpl: fetchImpl as unknown as typeof fetch,
      now: () => clock,
    });

    expect(fetchImpl).not.toHaveBeenCalled();
    pointer();
    clock += NEXTORE_ACTIVITY_INTERVAL_MS;
    pointer();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('treats returning to a visible tab as activity after the interval', () => {
    let clock = 1_000;
    const fetchImpl = vi.fn(async () => new Response(null, { status: 204 }));
    installNextoreActivityBeacon({
      fetchImpl: fetchImpl as unknown as typeof fetch,
      now: () => clock,
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    clock += NEXTORE_ACTIVITY_INTERVAL_MS;
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
    document.dispatchEvent(new Event('visibilitychange'));

    expect(fetchImpl).toHaveBeenCalledTimes(2);

    clock += NEXTORE_ACTIVITY_INTERVAL_MS;
    window.dispatchEvent(new Event('focus'));
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });
});

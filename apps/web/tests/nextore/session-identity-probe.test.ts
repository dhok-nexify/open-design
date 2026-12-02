// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/nextore/features', () => ({
  NEXTORE_WEB_EDITION: 'nextore',
  isFeatureEnabled: () => true,
}));

import { installNextoreSessionRedirect } from '../../src/nextore/session-guard';

type GuardWindow = Window & {
  __nxdSessionRedirect?: boolean;
  __nxdSessionGuardCleanup?: () => void;
};

function resetGuard(): void {
  const guardWindow = window as GuardWindow;
  guardWindow.__nxdSessionGuardCleanup?.();
  delete guardWindow.__nxdSessionGuardCleanup;
  delete guardWindow.__nxdSessionRedirect;
  window.sessionStorage.clear();
}

function signedInResponse(): Response {
  return new Response(JSON.stringify({ signedIn: true }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

afterEach(() => {
  resetGuard();
  vi.restoreAllMocks();
});

describe('session guard identity probe', () => {
  it('re-runs the handshake once when a tab first loads', async () => {
    resetGuard();
    const navigate = vi.fn();
    const fetchImpl = vi.fn(async () => signedInResponse());

    installNextoreSessionRedirect({ fetchImpl, navigate, now: () => 1_000 });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(fetchImpl).toHaveBeenCalledWith('/auth/me', expect.objectContaining({ cache: 'no-store' }));
    expect(navigate).toHaveBeenCalledWith('/auth/start?return=%2F');
  });

  it('does not bounce when entering from the site just created the session', async () => {
    resetGuard();
    const navigate = vi.fn();
    installNextoreSessionRedirect({
      fetchImpl: vi.fn(async () => new Response(
        JSON.stringify({ signedIn: true, freshSession: true }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )),
      navigate,
      now: () => 1_000,
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(navigate).not.toHaveBeenCalled();
  });

  it('does not probe again once the tab has verified its identity', async () => {
    resetGuard();
    const firstNavigate = vi.fn();
    installNextoreSessionRedirect({
      fetchImpl: vi.fn(async () => signedInResponse()),
      navigate: firstNavigate,
      now: () => 1_000,
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(firstNavigate).toHaveBeenCalledTimes(1);

    resetGuard();
    // Same tab: the marker survives a reload, the install flag does not.
    window.sessionStorage.setItem('nxd:identity-probe', '1');
    const secondNavigate = vi.fn();
    installNextoreSessionRedirect({
      fetchImpl: vi.fn(async () => signedInResponse()),
      navigate: secondNavigate,
      now: () => 2_000,
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(secondNavigate).not.toHaveBeenCalled();
  });
});

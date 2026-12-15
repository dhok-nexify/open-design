// @vitest-environment jsdom
//
// NexTore edition: the rail's configuration destinations follow the active
// workspace's role. These cases pin the four-tier rule at the surface the
// member actually sees, not only inside the resolver.

import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const PERSONAL_WORKSPACE_ID = 1;
const TEAM_WORKSPACE_ID = 2;
const MEMBER_ID = 7;

function listingFor(role: 'manager' | 'editor' | 'reader') {
  return {
    workspaces: [
      { id: PERSONAL_WORKSPACE_ID, name: 'Mine', type: 'personal', role: 'manager' },
      { id: TEAM_WORKSPACE_ID, name: 'Content Team', type: 'team', role },
    ],
    projects: [],
    remoteWithoutLocal: [],
    localWithoutRemote: [],
  };
}

function stubFetch(role: 'manager' | 'editor' | 'reader') {
  vi.stubGlobal('fetch', vi.fn(async (input: string) => {
    if (String(input).includes('/api/nextore/session')) {
      return {
        ok: true,
        json: async () => ({
          memberId: MEMBER_ID,
          rights: { access: true, createProject: true, admin: false, manageMcp: false },
          groups: [],
        }),
      } as unknown as Response;
    }
    return { ok: true, json: async () => listingFor(role) } as unknown as Response;
  }));
}

/**
 * Session answers, listing never settles. Models both a slow listing and a
 * failed one from the rail's point of view: the role stays unknown.
 */
function stubPendingListing() {
  vi.stubGlobal('fetch', vi.fn((input: string) => {
    if (String(input).includes('/api/nextore/session')) {
      return Promise.resolve({
        ok: true,
        json: async () => ({
          memberId: MEMBER_ID,
          rights: { access: true, createProject: true, admin: false, manageMcp: false },
          groups: [],
        }),
      } as unknown as Response);
    }
    return new Promise<Response>(() => {});
  }));
}

/**
 * Renders the rail inside the NexTore edition with the team workspace active.
 *
 * Both the store snapshot and the edition constant are read at module load, so
 * the storage entry is written and the modules are re-imported per case.
 */
async function renderRail(stub: () => void) {
  vi.stubEnv('NEXT_PUBLIC_OD_EDITION', 'nextore');
  window.localStorage.setItem(
    'nxd:workspace-context',
    JSON.stringify({ memberId: MEMBER_ID, workspaceId: TEAM_WORKSPACE_ID, name: 'Content Team' }),
  );
  stub();
  vi.resetModules();

  const { EntryNavRail } = await import('../src/components/EntryNavRail');
  const { I18nProvider } = await import('../src/i18n');
  render(
    <I18nProvider initial="en">
      <EntryNavRail
        view="home"
        onViewChange={() => {}}
        onNewProject={() => {}}
        open
        context={null}
        onOpenSettings={() => {}}
      />
    </I18nProvider>,
  );
}

async function renderRailForTeamRole(role: 'manager' | 'editor' | 'reader') {
  await renderRail(() => stubFetch(role));
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.resetModules();
  window.localStorage.clear();
});

describe('EntryNavRail in the NexTore edition', () => {
  it('keeps plugins for a workspace manager', async () => {
    await renderRailForTeamRole('manager');

    await waitFor(() => {
      expect(screen.getByTestId('entry-nav-plugins')).toBeTruthy();
    });
    expect(screen.getByTestId('entry-nav-design-systems')).toBeTruthy();
  });

  it('drops plugins for an editor but keeps design systems', async () => {
    await renderRailForTeamRole('editor');

    await waitFor(() => {
      expect(screen.queryByTestId('entry-nav-plugins')).toBeNull();
    });
    expect(screen.getByTestId('entry-nav-design-systems')).toBeTruthy();
  });

  it('drops plugins for a reader but keeps design systems', async () => {
    await renderRailForTeamRole('reader');

    await waitFor(() => {
      expect(screen.queryByTestId('entry-nav-plugins')).toBeNull();
    });
    expect(screen.getByTestId('entry-nav-design-systems')).toBeTruthy();
  });

  it('keeps configuration destinations while the role is still unknown', async () => {
    await renderRail(stubPendingListing);

    // A pending (or failed) listing must not cost a manager the destination.
    expect(screen.getByTestId('entry-nav-plugins')).toBeTruthy();
    await Promise.resolve();
    expect(screen.getByTestId('entry-nav-plugins')).toBeTruthy();
  });

  it('moves personal settings out of the rail', async () => {
    await renderRailForTeamRole('manager');

    await waitFor(() => {
      expect(screen.getByTestId('entry-nav-plugins')).toBeTruthy();
    });
    expect(screen.queryByTestId('entry-settings-button')).toBeNull();
  });
});

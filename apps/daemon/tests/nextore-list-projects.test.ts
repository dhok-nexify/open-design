import { describe, expect, it, vi } from 'vitest';

import type { NextoreClient } from '../src/nextore/client.js';
import { listNextoreProjects } from '../src/nextore/projects/list-projects.js';

function client(overrides: Partial<NextoreClient> = {}): NextoreClient {
  return {
    health: vi.fn(),
    branding: vi.fn(),
    bootstrap: vi.fn(),
    projectAccess: vi.fn(),
    projectPermissionUrl: vi.fn(),
    workspaces: vi.fn().mockResolvedValue({ workspaces: [] }),
    workspaceProjects: vi.fn().mockResolvedValue({ projects: [] }),
    createProject: vi.fn(),
    deleteProject: vi.fn(),
    ...overrides,
  } as unknown as NextoreClient;
}

const summary = (
  id: number,
  designerProjectId: string,
  name = 'P' + id,
  ownerMemberId = 7,
) => ({
  id,
  name,
  designerProjectId,
  designSystemId: 'nextore',
  skillId: '',
  status: 'active',
  // The module reports C# property names on the wire.
  OwnerMemberId: ownerMemberId,
});

describe('listNextoreProjects', () => {
  it('lists projects across workspaces and marks local content', async () => {
    const workspaces = vi.fn().mockResolvedValue({
      workspaces: [
        { id: 1, name: 'Me', type: 'personal', access: { canCreateProject: true, role: 'manager' } },
        { id: 2, name: 'Team', type: 'team', access: { role: 'editor' } },
      ],
    });
    const workspaceProjects = vi.fn()
      .mockResolvedValueOnce({ projects: [summary(10, 'local-a')] })
      .mockResolvedValueOnce({ projects: [summary(11, 'remote-b')] });

    const listing = await listNextoreProjects({
      client: client({ workspaces, workspaceProjects }),
      accessToken: 'token',
      localProjectIds: ['local-a', 'local-c'],
    });

    expect(listing.projects.map((p) => p.designerProjectId)).toEqual(['local-a', 'remote-b']);
    expect(listing.projects[0]).toMatchObject({
      hasLocalContent: true,
      nextoreProjectId: '10',
      workspaceId: 1,
      workspaceName: 'Me',
      workspaceType: 'personal',
    });
    expect(listing.projects[1]).toMatchObject({
      hasLocalContent: false,
      skillId: null,
      workspaceId: 2,
      workspaceName: 'Team',
      ownerMemberId: 7,
    });
    expect(listing.workspaces).toEqual([
      {
        id: 1,
        name: 'Me',
        type: 'personal',
        role: 'manager',
        readable: true,
        canCreateProject: true,
        projectIds: ['local-a'],
        sharedOnly: false,
      },
      {
        id: 2,
        name: 'Team',
        type: 'team',
        role: 'editor',
        readable: true,
        canCreateProject: false,
        projectIds: ['remote-b'],
        sharedOnly: false,
      },
    ]);
    expect(listing.workspaces.map((workspace) => workspace.role)).toEqual(['manager', 'editor']);
    // A workspace the module did not mark writable must not offer create.
    expect(listing.workspaces.map((workspace) => workspace.canCreateProject)).toEqual([true, false]);
    expect(listing.workspaces.map((workspace) => workspace.sharedOnly)).toEqual([false, false]);
    expect(listing.remoteWithoutLocal).toEqual(['remote-b']);
    expect(listing.localWithoutRemote).toEqual(['local-c']);
    expect(workspaceProjects).toHaveBeenCalledWith('token', 1);
    expect(workspaceProjects).toHaveBeenCalledWith('token', 2);
  });

  it('reads an older module that reports no owner as null, not as zero', async () => {
    const listing = await listNextoreProjects({
      client: client({
        workspaces: vi.fn().mockResolvedValue({
          workspaces: [{ id: 1, name: 'Me', type: 'personal' }],
        }),
        workspaceProjects: vi.fn().mockResolvedValue({
          projects: [{
            id: 10,
            name: 'Legacy',
            designerProjectId: 'legacy-a',
            designSystemId: '',
            skillId: '',
            status: 'active',
          }],
        }),
      }),
      accessToken: 'token',
      localProjectIds: [],
    });

    expect(listing.projects[0]?.ownerMemberId).toBeNull();
  });

  it('carries the sharedOnly flag from the module', async () => {
    const listing = await listNextoreProjects({
      client: client({
        workspaces: vi.fn().mockResolvedValue({
          workspaces: [{ id: 9, name: 'admin Workspace', type: 'personal', sharedOnly: true }],
        }),
        workspaceProjects: vi.fn().mockResolvedValue({ projects: [] }),
      }),
      accessToken: 'token',
      localProjectIds: [],
    });

    expect(listing.workspaces).toEqual([
      { id: 9, name: 'admin Workspace', type: 'personal', role: null, readable: true, canCreateProject: false, projectIds: [], sharedOnly: true },
    ]);
  });

  it('dedupes a project that appears in more than one workspace', async () => {
    const workspaceProjects = vi.fn()
      .mockResolvedValue({ projects: [summary(10, 'local-a')] });
    const listing = await listNextoreProjects({
      client: client({
        workspaces: vi.fn().mockResolvedValue({
          workspaces: [{ id: 1, name: 'Me', type: 'personal' }, { id: 2, name: 'Team', type: 'team' }],
        }),
        workspaceProjects,
      }),
      accessToken: 'token',
      localProjectIds: ['local-a'],
    });
    expect(listing.projects).toHaveLength(1);
    expect(listing.localWithoutRemote).toEqual([]);
  });

  it('keeps listing the workspaces it can read when one fails', async () => {
    const workspaceProjects = vi.fn()
      .mockRejectedValueOnce(new Error('forbidden'))
      .mockResolvedValueOnce({ projects: [summary(11, 'remote-b')] });
    const listing = await listNextoreProjects({
      client: client({
        workspaces: vi.fn().mockResolvedValue({
          workspaces: [{ id: 1, name: 'A', type: 'personal' }, { id: 2, name: 'B', type: 'team' }],
        }),
        workspaceProjects,
      }),
      accessToken: 'token',
      localProjectIds: [],
    });
    expect(listing.projects.map((p) => p.designerProjectId)).toEqual(['remote-b']);
    expect(listing.workspaces).toEqual([
      { id: 1, name: 'A', type: 'personal', role: null, readable: false, canCreateProject: false, projectIds: [], sharedOnly: false },
      { id: 2, name: 'B', type: 'team', role: null, readable: true, canCreateProject: false, projectIds: ['remote-b'], sharedOnly: false },
    ]);
  });

  it('keeps a readable workspace that has no projects yet', async () => {
    const listing = await listNextoreProjects({
      client: client({
        workspaces: vi.fn().mockResolvedValue({
          workspaces: [{ id: 3, name: 'Empty team', type: 'team' }],
        }),
      }),
      accessToken: 'token',
      localProjectIds: [],
    });
    expect(listing.projects).toEqual([]);
    expect(listing.workspaces).toEqual([
      { id: 3, name: 'Empty team', type: 'team', role: null, readable: true, canCreateProject: false, projectIds: [], sharedOnly: false },
    ]);
  });

  it('handles a member with no workspaces', async () => {
    const listing = await listNextoreProjects({
      client: client(),
      accessToken: 'token',
      localProjectIds: ['local-a'],
    });
    expect(listing.projects).toEqual([]);
    expect(listing.workspaces).toEqual([]);
    expect(listing.localWithoutRemote).toEqual(['local-a']);
  });
});

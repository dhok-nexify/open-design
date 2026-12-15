import { describe, expect, it, vi } from 'vitest';

import {
  fetchNextoreProjectListing,
  groupProjectsByWorkspace,
  remoteOnlyProjects,
} from '../src/nextore-projects';

const listing = {
  projects: [
    { nextoreProjectId: '1', designerProjectId: 'local-a', name: 'Landing page', hasLocalContent: true },
    { nextoreProjectId: '2', designerProjectId: 'local-b', name: 'Deck draft', hasLocalContent: false },
    { nextoreProjectId: '3', designerProjectId: 'local-c', name: '', hasLocalContent: false },
  ],
  remoteWithoutLocal: ['local-b'],
  localWithoutRemote: [],
};

describe('fetchNextoreProjectListing', () => {
  it('keeps the workspace create right through the response parse', async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({
      projects: [],
      workspaces: [
        { id: 288082, name: 'test', type: 'team', readable: true, canCreateProject: false },
        { id: 331062, name: 'Mine', type: 'personal', readable: true, canCreateProject: true },
        { id: 7, name: 'Old daemon', type: 'team' },
      ],
      remoteWithoutLocal: [],
      localWithoutRemote: [],
    }), { status: 200, headers: { 'content-type': 'application/json' } }));

    const parsed = await fetchNextoreProjectListing(fetchImpl as unknown as typeof fetch);

    expect(parsed?.workspaces?.map((workspace) => workspace.canCreateProject))
      .toEqual([false, true, true]);
  });
});

describe('remoteOnlyProjects', () => {
  it('keeps only projects without local content and with a name', () => {
    expect(remoteOnlyProjects(listing).map((p) => p.designerProjectId)).toEqual(['local-b']);
  });

  it('tolerates a missing listing', () => {
    expect(remoteOnlyProjects(null)).toEqual([]);
  });
});

describe('groupProjectsByWorkspace', () => {
  it('groups projects under the workspaces the server returned, in order', () => {
    const groups = groupProjectsByWorkspace({
      workspaces: [
        { id: 1, name: 'Me', type: 'personal' },
        { id: 2, name: 'admin Workspace', type: 'personal', sharedOnly: true },
      ],
      projects: [
        {
          nextoreProjectId: '10',
          designerProjectId: 'local-a',
          name: 'Landing page',
          workspaceId: 1,
          workspaceName: 'Me',
          workspaceType: 'personal',
        },
        {
          nextoreProjectId: '11',
          designerProjectId: 'remote-b',
          name: 'Deck draft',
          workspaceId: 2,
          workspaceName: 'Team',
          workspaceType: 'team',
        },
      ],
      remoteWithoutLocal: ['remote-b'],
      localWithoutRemote: [],
    });
    expect(groups.map((group) => group.workspaceId)).toEqual([1, 2]);
    expect(groups.map((group) => group.sharedOnly)).toEqual([false, true]);
    expect(groups.map((group) => group.projects.map((p) => p.designerProjectId)))
      .toEqual([['local-a'], ['remote-b']]);
  });

  it('carries the workspace create right and defaults it to allowed', () => {
    const groups = groupProjectsByWorkspace({
      workspaces: [
        { id: 1, name: 'Read only team', type: 'team', canCreateProject: false },
        { id: 2, name: 'Old daemon team', type: 'team' },
      ],
      projects: [],
      remoteWithoutLocal: [],
      localWithoutRemote: [],
    });

    expect(groups.map((group) => group.canCreateProject)).toEqual([false, true]);
  });

  it('keeps empty workspaces and adds unassigned projects once', () => {
    const groups = groupProjectsByWorkspace({
      workspaces: [{ id: 1, name: 'Me', type: 'personal' }],
      projects: [
        { nextoreProjectId: '10', designerProjectId: 'local-a', name: 'Legacy' },
        { nextoreProjectId: '10', designerProjectId: 'local-a', name: 'Legacy' },
      ],
      remoteWithoutLocal: [],
      localWithoutRemote: [],
    });
    expect(groups.map((group) => group.workspaceId)).toEqual([1, null]);
    expect(groups).toHaveLength(2);
    expect(groups[0]?.projects).toEqual([]);
    expect(groups[1]?.workspaceName).toBe('');
    expect(groups[1]?.projects).toHaveLength(1);
  });

  it('tolerates a missing listing', () => {
    expect(groupProjectsByWorkspace(null)).toEqual([]);
  });
});

describe('fetchNextoreProjectListing', () => {
  it('normalises the payload', async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        // The module DTO carries the numeric NexTore id and a name; a fixture
        // with only nextoreProjectId is not a valid listing row.
        projects: [{ id: 1, name: 'Legacy', nextoreProjectId: '1', designerProjectId: 'local-a' }],
        workspaces: [{ id: 9, name: 'admin Workspace', type: 'personal', sharedOnly: true }],
      }),
    } as unknown as Response);
    const result = await fetchNextoreProjectListing(fetchImpl as never);
    expect(result?.projects).toHaveLength(1);
    expect(result?.workspaces).toEqual([
      {
        id: 9,
        name: 'admin Workspace',
        type: 'personal',
        role: null,
        sharedOnly: true,
        canCreateProject: true,
      },
    ]);
    expect(result?.remoteWithoutLocal).toEqual([]);
    expect(fetchImpl).toHaveBeenCalledWith('/api/nextore/projects', expect.anything());
  });

  it('keeps a reported role and drops one it does not recognise', async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        projects: [],
        workspaces: [
          { id: 2, name: 'Content Team', type: 'team', role: 'editor' },
          { id: 3, name: 'Legacy Team', type: 'team', role: 'viewer' },
        ],
      }),
    } as unknown as Response);

    const result = await fetchNextoreProjectListing(fetchImpl as never);

    expect(result?.workspaces?.map((workspace) => workspace.role)).toEqual(['editor', null]);
    // An unknown role must not turn into a member role downstream.
    expect(groupProjectsByWorkspace(result).map((group) => group.workspaceRole)).toEqual([
      'editor',
      null,
    ]);
  });

  it('returns null on failure', async () => {
    const fetchImpl = vi.fn().mockResolvedValue({ ok: false, json: async () => ({}) } as unknown as Response);
    await expect(fetchNextoreProjectListing(fetchImpl as never)).resolves.toBeNull();
  });
});

import { describe, expect, it } from 'vitest';

import { createProjectPreviewScopeRegistry } from '../src/server.js';

describe('preview scope entry resolution', () => {
  it('returns the bound member and workspace so an opaque preview asset can be authorized', () => {
    const registry = createProjectPreviewScopeRegistry();
    const scope = registry.mint('project-1', { workspaceId: 'w1', workspaceMemberId: 'm1' } as never, { memberId: 7 });

    expect(registry.resolveEntry('project-1', scope)).toEqual({
      workspace: { workspaceId: 'w1', workspaceMemberId: 'm1' },
      memberId: 7,
    });
    expect(registry.resolveEntry('other-project', scope)).toBeNull();
    expect(registry.resolve('project-1', scope, null)).toBeUndefined();
    expect(registry.resolve('project-1', scope, 7)).toEqual({ workspaceId: 'w1', workspaceMemberId: 'm1' });
  });

  it('never adopts a one-shot minted scope for a live preview', () => {
    const registry = createProjectPreviewScopeRegistry();
    const oneShot = registry.mint('project-1', null, { memberId: 7 });
    const live = registry.acquire('project-1', null, { memberId: 7 });
    expect(live).not.toBe(oneShot);
    // The live scope itself is reusable.
    expect(registry.acquire('project-1', null, { memberId: 7 })).toBe(live);
  });

  it("never reuses one member's reusable scope for another member", () => {
    const registry = createProjectPreviewScopeRegistry();
    const admin = registry.acquire('project-1', null, { memberId: 7 });
    const reader = registry.acquire('project-1', null, { memberId: 8 });
    expect(reader).not.toBe(admin);
    expect(registry.acquire('project-1', null, { memberId: 7 })).toBe(admin);
  });

  it('keys reusable scopes by project, workspace and member', () => {
    const registry = createProjectPreviewScopeRegistry();
    const base = { workspaceId: 'w1', workspaceMemberId: 'm1' } as never;
    const a = registry.acquire('project-1', base, { memberId: 7 });
    const b = registry.acquire('project-2', base, { memberId: 7 });
    const c = registry.acquire('project-1', { workspaceId: 'w2', workspaceMemberId: 'm1' } as never, { memberId: 7 });
    const d = registry.acquire('project-1', { workspaceId: 'w1', workspaceMemberId: 'm2' } as never, { memberId: 7 });
    expect(new Set([a, b, c, d]).size).toBe(4);
  });

  it('treats an expired scope as absent', () => {
    const registry = createProjectPreviewScopeRegistry();
    const scope = registry.mint('project-1', null, { memberId: 7, ttlMs: -1 });
    expect(registry.resolveEntry('project-1', scope)).toBeNull();
  });
});

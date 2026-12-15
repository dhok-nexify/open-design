'use client';

import { useMemo } from 'react';
import {
  isNextoreTeamWorkspaceRole,
  type NextoreTeamWorkspaceRole,
} from '@open-design/contracts';

import { useNextoreProjectListing } from './listing-store';
import { useNextoreWorkspaceContext } from './workspace-context';

/**
 * The active workspace's role for the callers that gate rail destinations.
 *
 * Returns null whenever any input is missing: no listing yet, no active
 * workspace, or a module that does not report a role. Callers must treat null
 * as "unknown" and keep the destination visible.
 */
export function useNextoreActiveWorkspaceRole(enabled = true): NextoreTeamWorkspaceRole | null {
  const listing = useNextoreProjectListing(enabled);
  const active = useNextoreWorkspaceContext();

  return useMemo(() => {
    if (!listing || !active) return null;
    const workspace = listing.workspaces
      ?.find((entry) => entry.id === active.workspaceId);
    return workspace && isNextoreTeamWorkspaceRole(workspace.role)
      ? workspace.role
      : null;
  }, [listing, active]);
}

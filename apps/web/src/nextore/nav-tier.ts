import {
  isNextoreTeamWorkspaceRole,
  type NextoreTeamWorkspaceRole,
} from '@open-design/contracts';

/**
 * The rail tier a workspace role belongs to in the NexTore edition.
 *
 * The product rule this encodes:
 * - content destinations (home / projects / recent) are built outside this
 *   module and never gate on a role;
 * - design systems stay reachable for every role — a reader still has to know
 *   what the brand looks like to review a design — with the manage actions
 *   gated inside the surface;
 * - configuration destinations (plugins today; workspace settings once that
 *   surface exists) belong to the manager tier only;
 * - personal settings live in the account menu for everyone.
 */
export type NextoreNavTier = 'manager' | 'member' | 'unknown';

/**
 * Maps the active workspace's role onto a rail tier.
 *
 * `unknown` covers an older module, a listing still in flight, and a failed
 * fetch. Callers must treat it as "hide nothing": taking a manager's entry away
 * during a transient failure is worse than briefly offering a destination the
 * server will refuse.
 */
export function nextoreNavTier(
  workspaceRole?: NextoreTeamWorkspaceRole | null,
): NextoreNavTier {
  const role = isNextoreTeamWorkspaceRole(workspaceRole) ? workspaceRole : null;
  if (role === 'manager') return 'manager';
  if (role === 'editor' || role === 'reader') return 'member';
  return 'unknown';
}

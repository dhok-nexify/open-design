import { describe, expect, it } from 'vitest';

import { nextoreNavTier } from '../src/nextore/nav-tier';

/**
 * The rail's three tiers.
 *
 * Content destinations and design systems are role-independent and live
 * outside this module; the tier only answers for the configuration
 * destinations that follow a role.
 */
describe('nextoreNavTier', () => {
  it('maps a manager to the manager tier', () => {
    expect(nextoreNavTier('manager')).toBe('manager');
  });

  it('maps both member roles to the member tier', () => {
    expect(nextoreNavTier('editor')).toBe('member');
    expect(nextoreNavTier('reader')).toBe('member');
  });

  it('reports an unknown tier while the role is unavailable', () => {
    expect(nextoreNavTier(null)).toBe('unknown');
    expect(nextoreNavTier(undefined)).toBe('unknown');
    expect(nextoreNavTier()).toBe('unknown');
  });

  it('treats an unrecognised role string as unknown, never as a member', () => {
    // An upstream or newer module may gain roles this build does not know.
    // Reading one as "member" would hide a destination from someone who may
    // legitimately manage the workspace.
    expect(nextoreNavTier('owner' as unknown as 'manager')).toBe('unknown');
    expect(nextoreNavTier('' as unknown as 'reader')).toBe('unknown');
  });
});

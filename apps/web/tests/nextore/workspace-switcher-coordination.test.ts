import { describe, expect, it } from 'vitest';

import {
  workspaceSwitcherRequestTargets,
  workspaceSwitcherStateClosesThis,
} from '../../src/nextore/workspace-switcher-events';

describe('workspace switcher coordination', () => {
  it('opens only the variant a request names', () => {
    // The home empty state names the chip; the sidebar row must stay closed or
    // the page shows two dropdowns at once.
    expect(workspaceSwitcherRequestTargets({ variant: 'chip' }, 'chip')).toBe(true);
    expect(workspaceSwitcherRequestTargets({ variant: 'chip' }, 'rail')).toBe(false);
  });

  it('keeps the historical behaviour for a request that names nothing', () => {
    expect(workspaceSwitcherRequestTargets(undefined, 'rail')).toBe(true);
    expect(workspaceSwitcherRequestTargets({}, 'chip')).toBe(true);
  });

  it('closes the other instance when one opens, never itself', () => {
    expect(workspaceSwitcherStateClosesThis({ open: true, owner: 'a' }, 'b')).toBe(true);
    expect(workspaceSwitcherStateClosesThis({ open: true, owner: 'a' }, 'a')).toBe(false);
    expect(workspaceSwitcherStateClosesThis({ open: false, owner: 'a' }, 'b')).toBe(false);
    expect(workspaceSwitcherStateClosesThis(undefined, 'b')).toBe(false);
  });
});

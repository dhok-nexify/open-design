/**
 * Cross-component signalling for the workspace switcher.
 *
 * The shell renders two switchers (the sidebar row and the home chip). A global
 * "open" request would pop both menus at once, so the request names the variant
 * it wants and an "opened" broadcast closes the other instance.
 */

export type WorkspaceSwitcherVariant = 'rail' | 'chip';

/** Fired by surfaces that want the switcher open, e.g. the home empty state. */
export const OPEN_WORKSPACE_SWITCHER_EVENT = 'od:open-workspace-switcher';

/** Fired when one instance opens, so the other closes itself. */
export const WORKSPACE_SWITCHER_STATE_EVENT = 'od:workspace-switcher-state';

export function requestOpenWorkspaceSwitcher(variant?: WorkspaceSwitcherVariant): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent(OPEN_WORKSPACE_SWITCHER_EVENT, { detail: { variant } }),
  );
}

export function announceWorkspaceSwitcherOpen(owner: string): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent(WORKSPACE_SWITCHER_STATE_EVENT, { detail: { open: true, owner } }),
  );
}

/** True when an open request is meant for this instance. */
export function workspaceSwitcherRequestTargets(
  detail: { variant?: WorkspaceSwitcherVariant } | null | undefined,
  variant: WorkspaceSwitcherVariant,
): boolean {
  return !detail?.variant || detail.variant === variant;
}

/** True when another instance just opened, so this one must close. */
export function workspaceSwitcherStateClosesThis(
  detail: { open?: boolean; owner?: string } | null | undefined,
  owner: string,
): boolean {
  return detail?.open === true && detail.owner !== owner;
}

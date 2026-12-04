/**
 * Fired by surfaces that want the workspace switcher open (the home empty state
 * is one). A window event keeps the switcher's open state private: the caller
 * asks, it does not reach into the component.
 */
export const OPEN_WORKSPACE_SWITCHER_EVENT = 'od:open-workspace-switcher';

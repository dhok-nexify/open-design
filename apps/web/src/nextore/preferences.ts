import type { NextoreModelSource } from '@open-design/contracts';

/**
 * Client for the member execution default.
 *
 * The daemon stores it per member, so the choice follows the person instead of
 * the browser. localStorage stays the working cache: the composer reads it
 * synchronously, and a cold start before the first fetch resolves must still
 * show a coherent selection.
 */
export interface NextoreRunPreference {
  agentId?: string;
  modelSource?: NextoreModelSource;
  modelKey?: string;
  tier?: 'fast' | 'expert';
}

export interface NextorePreferenceBundle {
  personal: NextoreRunPreference | null;
  workspace: NextoreRunPreference | null;
  /** Workspace the read was about, when one was asked for. */
  workspaceId?: number | null;
  /** The caller manages that workspace, so the team default is theirs to set. */
  canManageWorkspace?: boolean;
  /** A personal workspace has no team default; the page must not offer one. */
  workspaceIsTeam?: boolean;
}

export async function loadNextorePreferences(
  workspaceId: number | null = null,
): Promise<NextorePreferenceBundle | null> {
  try {
    const response = await fetch(
      '/api/nextore/preferences'
      + (workspaceId ? '?workspaceId=' + encodeURIComponent(String(workspaceId)) : ''),
      { headers: { accept: 'application/json' } },
    );
    if (!response.ok) return null;
    return await response.json() as NextorePreferenceBundle;
  } catch {
    return null;
  }
}

/**
 * Save the member default.
 *
 * Failures are swallowed on purpose: this is a convenience, and a settings save
 * that the browser already applied must not turn into an error toast because
 * the copy to the server did not land. The next successful write catches up.
 */
export async function saveNextoreMemberPreference(
  preference: NextoreRunPreference,
): Promise<void> {
  try {
    await fetch('/api/nextore/preferences', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ scope: 'personal', preference }),
    });
  } catch {
    // Best effort.
  }
}

export async function saveNextoreWorkspacePreference(
  workspaceId: number,
  preference: NextoreRunPreference,
): Promise<{ ok: boolean; message?: string }> {
  try {
    const response = await fetch('/api/nextore/preferences', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ scope: 'workspace', workspaceId, preference }),
    });
    if (response.ok) return { ok: true };
    const body = await response.json().catch(() => null) as { message?: string } | null;
    return { ok: false, message: body?.message ?? 'The workspace default could not be saved.' };
  } catch {
    return { ok: false, message: 'The workspace default could not be saved.' };
  }
}

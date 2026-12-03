import { useEffect, useState } from 'react';
import type { WorkspaceCollabContext } from '@open-design/contracts';
import {
  currentWorkspaceAccountGeneration,
  workspaceAccountScopedCacheKey,
  workspaceProjectHeaders,
} from '../../collab/workspace-identity';
import { isFeatureEnabled } from '../../nextore/features';
import { AMR_LOGIN_STATUS_EVENT } from '../amrLoginPolling';
import { isProjectShareHistory } from '../share/useProjectShareHistory';

type BatchRead = { scope: string; count: number | null; failed: boolean };

/**
 * A batch confirmation cannot claim zero shared links until every selected
 * project's authoritative history has been read for the same account. A failed
 * read keeps the destructive confirmation locked; closing/reopening retries.
 * Without a workspace identity no count is known (as for single-card delete);
 * the daemon still owns the final stop-before-delete authorization.
 */
export function useBatchProjectShareCount(
  ids: readonly string[],
  context: WorkspaceCollabContext | null | undefined,
) {
  const generation = currentWorkspaceAccountGeneration();
  const scope = JSON.stringify([ids, workspaceAccountScopedCacheKey(context)]);
  const [result, setResult] = useState<BatchRead | null>(null);
  useEffect(() => {
    let disposed = false;
    let attempt = 0;
    let controller: AbortController | undefined;
    const refresh = () => {
      const request = ++attempt;
      controller?.abort();
      setResult(null);
      if (ids.length === 0) return;
      if (!isFeatureEnabled('collab-cloud')) {
        // NexTore shares through its own module. The Cloud share-state route
        // cannot answer in this edition (409 WORKSPACE_IDENTITY_REQUIRED), and
        // that refusal must not read as "couldn't check, keep delete locked":
        // there are simply no Cloud shares to count. Checked before the
        // context early-return so a contextless personal workspace lands here
        // too instead of staying "unknown".
        setResult({ scope, count: 0, failed: false });
        return;
      }
      if (!context) return;
      const account = currentWorkspaceAccountGeneration();
      controller = new AbortController();
      void (async () => {
        try {
          const counts = await Promise.all(ids.map(async (projectId) => {
            const response = await fetch(`/api/projects/${encodeURIComponent(projectId)}/share-state`, {
              cache: 'no-store', signal: controller?.signal, headers: workspaceProjectHeaders(context),
            });
            const value: unknown = response.ok ? await response.json() : null;
            if (!isProjectShareHistory(value, projectId)) throw new Error('share-state unavailable');
            return value.publications.filter(row => row.status === 'active').length;
          }));
          if (!disposed && request === attempt && account === currentWorkspaceAccountGeneration()) {
            setResult({ scope, count: counts.reduce((sum, count) => sum + count, 0), failed: false });
          }
        } catch {
          if (!disposed && request === attempt && account === currentWorkspaceAccountGeneration()) {
            setResult({ scope, count: null, failed: true });
          }
        }
      })();
    };
    refresh();
    window.addEventListener(AMR_LOGIN_STATUS_EVENT, refresh);
    return () => {
      disposed = true;
      controller?.abort();
      window.removeEventListener(AMR_LOGIN_STATUS_EVENT, refresh);
    };
  }, [scope, context, generation]);
  const needsRead = ids.length > 0;
  // No Cloud shares exist in this edition, so the count is known (0) and the
  // confirmation is not waiting on anything — the effect above agrees.
  const shareStateApplicable = isFeatureEnabled('collab-cloud');
  const current = result?.scope === scope ? result : null;
  return {
    count: shareStateApplicable ? current?.count ?? null : needsRead ? 0 : null,
    pending: shareStateApplicable && needsRead && !!context && !current,
    failed: shareStateApplicable && needsRead && (!context || current?.failed === true),
    generation: current?.count !== null && current?.count !== undefined ? generation : null,
  };
}

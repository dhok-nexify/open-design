import { useEffect, useState } from 'react';

import { useT } from '../../i18n';
import {
  ensureProjectRelease,
  fetchProjectReleases,
  prepareReleaseShare,
  type ProjectRelease,
} from '../../nextore/artifact-client';
import { ShareDialogShell } from './ArtifactShareDialog';
import { ArtifactShareForm } from './ArtifactShareForm';
import styles from './ArtifactShareForm.module.css';

type ShareState =
  | { phase: 'loading' }
  | { phase: 'ready'; artifactId: string; release: ProjectRelease }
  | { phase: 'failed'; code: string };

/**
 * The highest-numbered release that finished packing.
 *
 * A newer release that is still `partial` must not hide an older `ready` one:
 * the user asked to share "the project", and the newest frozen ZIP that exists
 * is exactly that.
 */
function latestReadyRelease(releases: readonly ProjectRelease[]): ProjectRelease | null {
  let latest: ProjectRelease | null = null;
  for (const release of releases) {
    if (release.status !== 'ready') continue;
    if (!latest || release.version > latest.version) latest = release;
  }
  return latest;
}

/**
 * "Share whole project" for the NexTore edition.
 *
 * The project is shared as its stable Release ZIP — a single immutable file —
 * so the dialog is the single-file share dialog: same settings, same
 * representation (`source`), same link creation. The folder link this button
 * used to open followed the live folder, so a link changed under its recipients
 * on every generation; that surface is hidden.
 */
export function ProjectReleaseShareDialog({
  projectId,
  onClose,
}: {
  projectId: string;
  onClose: () => void;
}) {
  const t = useT();
  const [state, setState] = useState<ShareState>({ phase: 'loading' });

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const releases = await fetchProjectReleases(projectId);
        // Projects created before Releases shipped have published files but no
        // frozen manifest. Build that manifest on demand; the Share entry only
        // opens after the caller has seen publishable content.
        const release = latestReadyRelease(releases) ?? await ensureProjectRelease(projectId);
        if (!release) {
          if (!cancelled) onClose();
          return;
        }
        const prepared = await prepareReleaseShare(projectId, release.releaseId);
        if (!cancelled) setState({ phase: 'ready', artifactId: prepared.artifactId, release });
      } catch (cause) {
        if (cancelled) return;
        setState({
          phase: 'failed',
          code: cause instanceof Error ? cause.message : 'release_share_failed',
        });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [onClose, projectId]);

  return (
    <ShareDialogShell
      titleId="nextore-project-share-title"
      title={t('nextore.artifact.share.title')}
      onClose={onClose}
    >
      {state.phase === 'loading' ? (
        <p role="status" aria-live="polite">{t('nextore.project.share.preparing')}</p>
      ) : null}

      {state.phase === 'failed' ? (
        <p role="alert">
          {t('nextore.project.share.failed')}
          <span className={styles.note}> ({state.code})</span>
        </p>
      ) : null}

      {state.phase === 'ready' ? (
        <>
          {/* Say which frozen ZIP the link resolves to; a share dialog that does
              not name its target is how the folder-link confusion started. */}
          <p className={styles.note}>
            {t('nextore.project.share.releaseSummary', {
              version: 'v' + String(state.release.version),
              count: String(state.release.files.length),
            })}
          </p>
          <ArtifactShareForm
            projectId={projectId}
            artifactId={state.artifactId}
            initialRepresentation="source"
            representationLocked
            autoFocus
          />
        </>
      ) : null}
    </ShareDialogShell>
  );
}

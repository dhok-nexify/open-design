import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import type {
  NextoreArtifactRecord,
  NextoreArtifactRepresentation,
} from '@open-design/contracts';

import { useT } from '../../i18n';
import {
  artifactDownloadUrl,
  fetchProjectArtifacts,
  fetchProjectReleases,
  prepareReleaseShare,
  primaryArtifact,
  releaseDownloadUrl,
  type ProjectRelease,
} from '../../nextore/artifact-client';
import { Icon } from '../Icon';
import { ArtifactShareDialog } from './ArtifactShareDialog';
import { ArtifactShareForm } from './ArtifactShareForm';
import { ArtifactStatusChip } from './ArtifactStatusChip';
import { LegacyShareBanner } from './LegacyShareBanner';
import styles from './NextoreArtifactDialog.module.css';

/**
 * Project-level artifact dialog (P04f).
 *
 * Shows the publish state, offers the NexTore download for the published
 * representations, and hosts the ShareObject form. Downloads go through the
 * daemon proxy, never the local archive route.
 */
export function NextoreArtifactDialog({
  projectId,
  artifactId,
  onClose,
}: {
  projectId: string;
  /** Omitted only by the project-level legacy entry; a file row always names its file. */
  artifactId?: string;
  onClose: () => void;
}) {
  const t = useT();
  const [records, setRecords] = useState<NextoreArtifactRecord[]>([]);
  const [releases, setReleases] = useState<ProjectRelease[]>([]);
  const [releaseShareArtifactId, setReleaseShareArtifactId] = useState<string | null>(null);
  const [preparingReleaseId, setPreparingReleaseId] = useState<string | null>(null);
  const [releaseError, setReleaseError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [retryNonce, setRetryNonce] = useState(0);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const returnFocusRef = useRef<Element | null>(null);

  // One dialog, one file: a project with several pages must never make the
  // caller guess which artifact a link belongs to.
  const primary = useMemo(() => {
    if (!artifactId) return primaryArtifact(records);
    // The row that opens this dialog names a file, while a record is keyed by
    // its artifact id. For an entry page the two are the same string, but an
    // exported file is `<entry>::export::<path>` and an adopted file can be a
    // run id, so matching the id alone leaves the dialog with no file and it
    // closed itself on the next tick — a share click that looked like nothing
    // happened. Fall back to the path the picker actually used.
    const exact = records.find((row) => row.artifactId === artifactId);
    if (exact) return exact;
    const byPath = records.filter((row) => row.relativePath === artifactId);
    if (byPath[0]) return byPath[0];
    if (!artifactId.includes('/')) {
      const byName = records.filter((row) => row.relativePath.split('/').pop() === artifactId);
      if (byName.length === 1) return byName[0]!;
    }
    return null;
  }, [artifactId, records]);
  const published = useMemo(
    () => records.filter((row) => row.status === 'published'
      && row.artifactId === (primary?.artifactId ?? '')
      && (row.representation === 'source' || row.representation === 'snapshot')),
    [primary?.artifactId, records],
  );

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const [list, history] = await Promise.all([
          fetchProjectArtifacts(projectId),
          fetchProjectReleases(projectId),
        ]);
        if (cancelled) return;
        setRecords(list);
        setReleases(history);
        setFailed(false);
      } catch {
        if (!cancelled) setFailed(true);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [projectId, retryNonce]);

  useEffect(() => {
    if (loading || failed || primary) return;
    // The row/header only opens this dialog for a published file. If a stale
    // click raced a delete or a failed inventory read, close instead of
    // presenting an error-only dialog with no usable action.
    onClose();
  }, [failed, loading, onClose, primary]);

  useEffect(() => {
    returnFocusRef.current = document.activeElement;
    const dialog = dialogRef.current;
    // Land focus inside the modal immediately; the close button is present
    // before the async list lands, so the first interaction is never outside
    // the dialog.
    dialog
      ?.querySelector<HTMLElement>('button, select, input, textarea, [href], [tabindex]:not([tabindex="-1"])')
      ?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key !== 'Tab') return;
      const focusable = dialog?.querySelectorAll<HTMLElement>(
        'button, select, input, textarea, [href], [tabindex]:not([tabindex="-1"])',
      );
      if (!focusable || focusable.length === 0) return;
      const first = focusable[0]!;
      const last = focusable[focusable.length - 1]!;
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      const previous = returnFocusRef.current;
      // Restore after the portal is gone: focusing a node that is about to be
      // removed drops focus to <body> instead of the opener.
      if (previous instanceof HTMLElement) {
        queueMicrotask(() => {
          if (previous.isConnected) previous.focus();
        });
      }
    };
  }, [onClose]);

  const download = (representation: NextoreArtifactRepresentation, version?: number) => {
    if (!primary) return;
    window.location.assign(artifactDownloadUrl(projectId, primary.artifactId, {
      representation,
      ...(typeof version === 'number' ? { version } : {}),
    }));
  };

  const shareRelease = async (release: ProjectRelease) => {
    setPreparingReleaseId(release.releaseId);
    setReleaseError(null);
    try {
      const prepared = await prepareReleaseShare(projectId, release.releaseId);
      setReleaseShareArtifactId(prepared.artifactId);
    } catch (cause) {
      setReleaseError(cause instanceof Error ? cause.message : 'release_share_failed');
    } finally {
      setPreparingReleaseId(null);
    }
  };

  return createPortal(
    <div
      className={styles.backdrop}
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        className={styles.dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby={artifactId
          ? 'nextore-project-artifact-title nextore-project-artifact-file'
          : 'nextore-project-artifact-title'}
      >
        <header className={styles.header}>
          <div className={styles.heading}>
            <h2 id="nextore-project-artifact-title">{t('nextore.artifact.dialog.title')}</h2>
            {/* The dialog is bound to one file, so it must say which one: a
                project with several pages otherwise shows identical dialogs. */}
            {artifactId ? (
              <p id="nextore-project-artifact-file" className={styles.fileName} title={artifactId}>
                {artifactId}
              </p>
            ) : null}
          </div>
          <button type="button" className={styles.close} onClick={onClose} aria-label={t('common.close')}>
            <Icon name="close" size={16} aria-hidden="true" />
          </button>
        </header>

        <div className={styles.body} aria-busy={loading}>
          {loading ? (
            <p role="status" aria-live="polite">{t('nextore.artifact.status.loading')}</p>
          ) : failed ? (
            <div role="alert">
              <p>{t('nextore.artifact.status.unavailable')}</p>
              <button
                type="button"
                className={styles.download}
                onClick={() => {
                  setLoading(true);
                  setFailed(false);
                  setRetryNonce((value) => value + 1);
                }}
              >
                {t('nextore.artifact.retry')}
              </button>
            </div>
          ) : !primary ? (
            <p role="status" aria-live="polite">{t('nextore.artifact.downloadUnavailable')}</p>
          ) : (
            <>
              <LegacyShareBanner projectId={projectId} />
              <div className={styles.row}>
                <ArtifactStatusChip projectId={projectId} artifactId={primary.artifactId} />
              </div>

              {/* With nothing published there is no download to offer, and a
                  "nothing is published" sentence is a dead end. The status chip
                  above already names the state and offers retry when it can. */}
              {published.length > 0 ? (
                <div className={styles.downloads}>
                  <span className={styles.downloadLabel}>{t('nextore.artifact.download')}</span>
                  <div className={styles.downloadRow}>
                  {published.map((row) => (
                    <button
                      key={row.representation}
                      type="button"
                      className={styles.download}
                      onClick={() => download(row.representation, row.currentVersion)}
                    >
                      <Icon name="download" size={14} aria-hidden="true" />
                      <span>
                        {row.representation === 'snapshot'
                          ? t('nextore.artifact.share.snapshot')
                          : t('nextore.artifact.share.source')}
                      </span>
                    </button>
                  ))}
                  </div>
                </div>
              ) : null}

              {/* A one-file release is the file already offered above: a ZIP of it
                  and its own Share… would repeat the two actions this dialog
                  already has. Only a release with more than one file adds
                  something here. */}
              {releases.some((release) => release.files.length > 1) ? (
                <div className={styles.downloads}>
                  <span className={styles.downloadLabel}>{t('nextore.artifact.releases.title')}</span>
                  {releaseError ? <p role="alert">{releaseError}</p> : null}
                  <ul className={styles.releaseList}>
                    {releases
                      .filter((release) => release.files.length > 1)
                      .map((release) => (
                      <li key={release.releaseId} className={styles.releaseItem}>
                        <span className={styles.releaseMeta}>
                          <span className={styles.releaseVersion}>
                            {t('nextore.artifact.releases.summary', {
                              version: String(release.version),
                              count: String(release.files.length),
                            })}
                          </span>
                          {release.status !== 'ready' ? (
                            <span className={styles.releaseState}>{release.status}</span>
                          ) : null}
                        </span>
                        <span className={styles.releaseActions}>
                          <button
                            type="button"
                            className={styles.download}
                            disabled={release.status !== 'ready'}
                            onClick={() => window.location.assign(
                              releaseDownloadUrl(projectId, release.releaseId),
                            )}
                          >
                            <Icon name="download" size={14} aria-hidden="true" />
                            <span>{t('nextore.artifact.releases.download')}</span>
                          </button>
                          <button
                            type="button"
                            className={styles.download}
                            disabled={release.status !== 'ready' || preparingReleaseId !== null}
                            onClick={() => void shareRelease(release)}
                          >
                            <span>
                              {preparingReleaseId === release.releaseId
                                ? t('nextore.artifact.releases.preparing')
                                : t('nextore.artifact.releases.share')}
                            </span>
                          </button>
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}

              <hr className={styles.separator} />
              <h3 className={styles.shareTitle}>{t('nextore.artifact.share.title')}</h3>
              <ArtifactShareForm
                projectId={projectId}
                artifactId={primary.artifactId}
                initialRepresentation={published.some((row) => row.representation === 'snapshot')
                  ? 'snapshot'
                  : 'source'}
              />

            </>
          )}
        </div>
      </div>
      {releaseShareArtifactId ? (
        <ArtifactShareDialog
          projectId={projectId}
          artifactId={releaseShareArtifactId}
          initialRepresentation="source"
          onClose={() => setReleaseShareArtifactId(null)}
        />
      ) : null}
    </div>,
    document.body,
  );
}

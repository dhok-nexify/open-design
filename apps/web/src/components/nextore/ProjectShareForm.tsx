import { useCallback, useEffect, useRef, useState } from 'react';

import { useT } from '../../i18n';
import { copyText } from '../../nextore/clipboard';
import {
  ensureProjectRelease,
  fetchProjectReleases,
  prepareReleaseShare,
  type ProjectRelease,
} from '../../nextore/artifact-client';
import { Icon } from '../Icon';
import { ArtifactShareDialog } from './ArtifactShareDialog';
import styles from './ProjectShareForm.module.css';
import { designerShareUrl } from '../../nextore/share-url';

interface FolderShareState {
  shared: boolean;
  url: string | null;
}

/**
 * Folder-level share control for the NexTore edition.
 *
 * Lives in its own dialog: a project link and a file link are different scopes,
 * so this form never competes with the artifact share form for attention.
 * Reading the link never creates one, creating is upsert, and revoking is
 * idempotent. The control hides itself when the daemon exposes no folder route,
 * so an older daemon simply shows nothing.
 */
export function ProjectShareForm({ projectId }: { projectId: string }) {
  const t = useT();
  const [state, setState] = useState<FolderShareState | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  // Stable version state: a project link points at a folder whose contents move
  // as the project is republished. A release is the frozen ZIP the share copy
  // promises, so it is offered first and the folder link stays beside it.
  const [releases, setReleases] = useState<ProjectRelease[]>([]);
  const [versionBusy, setVersionBusy] = useState(false);
  const [versionError, setVersionError] = useState<string | null>(null);
  const [versionArtifactId, setVersionArtifactId] = useState<string | null>(null);

  const endpoint = '/api/nextore/projects/' + encodeURIComponent(projectId) + '/share';

  const load = useCallback(async () => {
    try {
      const response = await fetch(endpoint, { headers: { accept: 'application/json' } });
      if (!response.ok) {
        setState(null);
        return;
      }
      const payload = (await response.json()) as { shared?: unknown; url?: unknown };
      setState({
        shared: payload.shared === true,
        url: designerShareUrl(typeof payload.url === 'string' ? payload.url : null),
      });
    } catch {
      setState(null);
    }
  }, [endpoint]);

  const loadReleases = useCallback(async () => {
    try {
      setReleases(await fetchProjectReleases(projectId));
    } catch {
      setReleases([]);
    }
  }, [projectId]);

  useEffect(() => {
    void load();
    void loadReleases();
  }, [load, loadReleases]);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1600);
    return () => clearTimeout(timer);
  }, [copied]);

  // Hooks must stay above the state guard: the first render returns early, so
  // a hook declared below it changes the hook order once data arrives and
  // React aborts the whole project page (error #310).
  const urlInputRef = useRef<HTMLInputElement | null>(null);

  if (!state) return null;

  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({}),
      });
      if (!response.ok) {
        setError(t('fileViewer.publishFileFailed'));
        return;
      }
      const payload = (await response.json()) as { url?: unknown };
      const url = designerShareUrl(typeof payload.url === 'string' ? payload.url : null);
      setState({ shared: url !== null, url });
    } catch {
      setError(t('fileViewer.publishFileFailed'));
    } finally {
      setBusy(false);
    }
  };

  const revoke = async () => {
    if (!window.confirm(t('nextore.share.confirmRevoke'))) return;
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(endpoint, { method: 'DELETE' });
      if (!response.ok) {
        setError(t('nextore.share.loadFailed'));
        return;
      }
      setState({ shared: false, url: null });
    } catch {
      setError(t('nextore.share.loadFailed'));
    } finally {
      setBusy(false);
    }
  };

  const copy = async () => {
    if (!state.url) return;
    setCopied(await copyText(state.url, urlInputRef.current));
  };

  // Freeze the current published files (only when the project predates
  // releases), publish the ZIP artifact, then let the ordinary share form own
  // expiry, password and the final link. One share contract for zip and file.
  const readyRelease = releases.find((release) => release.status === 'ready') ?? null;
  const shareStableVersion = async () => {
    setVersionBusy(true);
    setVersionError(null);
    try {
      const release = readyRelease ?? await ensureProjectRelease(projectId);
      if (!release) {
        setVersionError(t('nextore.project.share.noRelease'));
        return;
      }
      if (!readyRelease) setReleases((previous) => [release, ...previous]);
      const prepared = await prepareReleaseShare(projectId, release.releaseId);
      setVersionArtifactId(prepared.artifactId);
    } catch {
      setVersionError(t('nextore.project.share.failed'));
    } finally {
      setVersionBusy(false);
    }
  };

  return (
    <section
      className={styles.form}
      aria-label={t('nextore.project.share.action')}
      data-testid="nextore-project-share"
    >
      <div className={styles.version} data-testid="nextore-project-version">
        <p className={styles.hint}>{t('nextore.artifact.releases.title')}</p>
        <p className={styles.hint}>
          {readyRelease
            ? t('nextore.project.share.releaseSummary', {
              version: 'v' + String(readyRelease.version),
              count: String(readyRelease.files.length),
            })
            : t('nextore.project.share.noRelease')}
        </p>
        <div className={styles.actions}>
          <button
            type="button"
            className={styles.primary}
            onClick={() => { void shareStableVersion(); }}
            disabled={versionBusy}
          >
            <Icon name="download" size={14} aria-hidden="true" />
            <span>
              {versionBusy ? t('nextore.project.share.preparing') : t('nextore.project.share.action')}
            </span>
          </button>
        </div>
        {versionError ? <p role="alert" className={styles.error}>{versionError}</p> : null}
      </div>

      <p className={styles.hint}>{t('nextore.share.subtitle')}</p>

      {state.shared && state.url ? (
        <div className={styles.body}>
          <input
            ref={urlInputRef}
            className={styles.url}
            value={state.url}
            readOnly
            onFocus={(event) => event.currentTarget.select()}
            aria-label={t('fileViewer.copyShareLink')}
          />
          <div className={styles.actions}>
            <button type="button" className={styles.secondary} onClick={() => { void copy(); }} disabled={busy}>
              {copied ? t('promptTemplates.copyDone') : t('fileViewer.copyShareLink')}
            </button>
            <button type="button" className={styles.danger} onClick={() => { void revoke(); }} disabled={busy}>
              {t('common.delete')}
            </button>
          </div>
        </div>
      ) : (
        <div className={styles.body}>
          <div className={styles.actions}>
            <button type="button" className={styles.primary} onClick={() => { void create(); }} disabled={busy}>
              <Icon name="link" size={14} aria-hidden="true" />
              <span>{busy ? t('nextore.artifact.share.creating') : t('nextore.project.share.create')}</span>
            </button>
          </div>
        </div>
      )}

      {error ? <p role="alert" className={styles.error}>{error}</p> : null}

      {versionArtifactId ? (
        <ArtifactShareDialog
          projectId={projectId}
          artifactId={versionArtifactId}
          onClose={() => {
            setVersionArtifactId(null);
            void load();
            void loadReleases();
          }}
        />
      ) : null}
    </section>
  );
}

import { useCallback, useEffect, useRef, useState } from 'react';

import type {
  NextoreArtifactRepresentation,
  NextoreArtifactShareResult,
} from '@open-design/contracts';

import { useT } from '../../i18n';
import {
  describeArtifactShare,
  renderSnapshot,
  revokeArtifactShare,
  shareArtifact,
  waitForSnapshot,
} from '../../nextore/artifact-client';
import { copyText } from '../../nextore/clipboard';
import { Icon } from '../Icon';
import { designerShareUrl } from '../../nextore/share-url';
import styles from './ArtifactShareForm.module.css';

const EXPIRY_DAYS = [1, 7, 30, 0] as const;

function isoAfterDays(days: number): string | null {
  if (days <= 0) return null;
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
}

/**
 * The NexTore share form, shared by the artifact dialog and the project panel.
 * It only collects options and renders the URL the module returned; it never
 * mints a Designer token.
 */
export function ArtifactShareForm({
  projectId,
  artifactId,
  initialRepresentation = 'snapshot',
  autoFocus = false,
  representationLocked = false,
}: {
  projectId: string;
  artifactId: string;
  initialRepresentation?: NextoreArtifactRepresentation;
  autoFocus?: boolean;
  /**
   * A Release ZIP is a single file, so its only shareable representation is the
   * file itself. Locking the control keeps the dialog identical to a single-file
   * share without offering a snapshot the ZIP cannot have.
   */
  representationLocked?: boolean;
}) {
  const t = useT();
  const [representation, setRepresentation] = useState<NextoreArtifactRepresentation>(
    initialRepresentation === 'cover' ? 'snapshot' : initialRepresentation,
  );
  // Product call: a share link is preview *and* download by default — the
  // recipient of a design wants to look at it and keep it. Preview-only is now
  // the opt-out, expressed as an affirmative "allow download" toggle.
  const [allowDownload, setAllowDownload] = useState(true);
  const [expiryDays, setExpiryDays] = useState<number>(7);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [share, setShare] = useState<NextoreArtifactShareResult | null>(null);
  // A link outlives the dialog that minted it. Without reading it back on open,
  // the only reachable action is "create another link" and the old one can
  // never be copied or revoked from Designer.
  const [existingUrl, setExistingUrl] = useState<string | null>(null);
  const [loadingExisting, setLoadingExisting] = useState(true);
  const [copied, setCopied] = useState<'idle' | 'ok' | 'failed'>('idle');
  const [rerendered, setRerendered] = useState(false);
  const firstFieldRef = useRef<HTMLSelectElement | null>(null);
  const expiryRef = useRef<HTMLSelectElement | null>(null);
  const linkInputRef = useRef<HTMLInputElement | null>(null);

  // Focus the first control once, on open. A callback ref runs again on every
  // render, so focusing from one yanked the caret out of the password field on
  // every keystroke and threw it into the expiry select.
  useEffect(() => {
    if (!autoFocus) return;
    (representationLocked ? expiryRef : firstFieldRef).current?.focus();
  }, [autoFocus, representationLocked]);

  const normalized = representation === 'cover' ? 'snapshot' : representation;
  // NexTore's share page can only preview PDF-like documents. A source HTML
  // link with preview-only on renders an empty page, so source links are
  // always download links.
  // NexTore's viewer only previews PDF-like documents. A source HTML/ZIP link
  // has no preview to protect, so download is the only mode and the toggle is
  // hidden rather than shown disabled.
  const previewable = normalized !== 'source';
  const previewOnly = previewable && !allowDownload;

  useEffect(() => {
    let cancelled = false;
    setLoadingExisting(true);
    void (async () => {
      try {
        const current = await describeArtifactShare(projectId, artifactId, normalized);
        if (cancelled) return;
        setExistingUrl(current && current.shared && current.url ? current.url : null);
      } catch {
        // A read failure must not block sharing; the create call reports it.
        if (!cancelled) setExistingUrl(null);
      } finally {
        if (!cancelled) setLoadingExisting(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [artifactId, normalized, projectId]);

  // The module answers with NexTore's own share domain; the same key is served
  // by this app, so the recipient stays here and meets our password gate.
  const linkUrl = designerShareUrl(share?.url ?? existingUrl);

  const create = useCallback(async () => {
    setBusy(true);
    setError(null);
    setCopied('idle');
    const expiry = isoAfterDays(expiryDays);
    const request = {
      representation: normalized,
      previewOnly,
      ...(expiry ? { expiresAt: expiry } : {}),
      ...(password.trim() ? { password: password.trim() } : {}),
    };
    try {
      try {
        setShare(await shareArtifact(projectId, artifactId, request));
        return;
      } catch (cause) {
        // A snapshot is rendered on demand: the first share attempt reports
        // share_not_ready, we render, wait for the publish, then retry once.
        const code = cause instanceof Error ? cause.message : '';
        if (code !== 'share_not_ready' || normalized !== 'snapshot') throw cause;
      }
      await renderSnapshot(projectId, artifactId);
      if (!await waitForSnapshot(projectId, artifactId)) {
        throw new Error('snapshot_render_timeout');
      }
      setShare(await shareArtifact(projectId, artifactId, request));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'share_failed');
    } finally {
      setBusy(false);
    }
  }, [artifactId, expiryDays, normalized, password, previewOnly, projectId]);

  const revoke = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      await revokeArtifactShare(projectId, artifactId, normalized);
      setShare(null);
      setExistingUrl(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'share_failed');
    } finally {
      setBusy(false);
    }
  }, [artifactId, normalized, projectId]);

  const copy = useCallback(async () => {
    if (!linkUrl) return;
    setCopied(await copyText(linkUrl, linkInputRef.current) ? 'ok' : 'failed');
  }, [linkUrl]);

  /**
   * Re-render the snapshot behind an existing link.
   *
   * A snapshot is rendered once, at first share. If the page was still being
   * written, or it printed while its text was still hidden, the link keeps
   * serving that early render forever. Publishing a fresh snapshot updates the
   * same NexTore object, so the recipient's link starts showing the new bytes
   * without anyone having to share again.
   */
  const refreshSnapshot = useCallback(async () => {
    setBusy(true);
    setError(null);
    setRerendered(false);
    try {
      await renderSnapshot(projectId, artifactId);
      if (!await waitForSnapshot(projectId, artifactId)) {
        throw new Error('snapshot_render_timeout');
      }
      const current = await describeArtifactShare(projectId, artifactId, normalized);
      setExistingUrl(current && current.shared && current.url ? current.url : null);
      setShare(null);
      setRerendered(true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'snapshot_failed');
    } finally {
      setBusy(false);
    }
  }, [artifactId, normalized, projectId]);

  return (
    <div className={styles.form}>
      <div className={styles.grid}>
        <label className={styles.field}>
          <span>{t('nextore.artifact.share.representation')}</span>
          {representationLocked ? (
            <span className={styles.lockedValue}>{t('nextore.artifact.share.source')}</span>
          ) : (
            <select
              ref={firstFieldRef}
              value={normalized}
              onChange={(event) => {
                setRepresentation(event.target.value as NextoreArtifactRepresentation);
              }}
              disabled={busy}
            >
              <option value="snapshot">{t('nextore.artifact.share.snapshot')}</option>
              <option value="source">{t('nextore.artifact.share.source')}</option>
            </select>
          )}
        </label>

        <label className={styles.field}>
          <span>{t('nextore.artifact.share.expiry')}</span>
          <select
            ref={expiryRef}
            value={String(expiryDays)}
            onChange={(event) => setExpiryDays(Number(event.target.value))}
            disabled={busy}
          >
            {EXPIRY_DAYS.map((days) => (
              <option key={days} value={String(days)}>
                {days === 0
                  ? t('nextore.artifact.share.never')
                  : t('nextore.artifact.share.days', { count: String(days) })}
              </option>
            ))}
          </select>
        </label>
      </div>

      {previewable ? (
        <label className={styles.checkbox}>
          <input
            type="checkbox"
            checked={allowDownload}
            onChange={(event) => setAllowDownload(event.target.checked)}
            disabled={busy}
          />
          <span>{t('nextore.artifact.share.allowDownload')}</span>
        </label>
      ) : null}

      <label className={styles.field}>
        <span>{t('nextore.artifact.share.password')}</span>
        <input
          type="password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          disabled={busy}
          autoComplete="new-password"
        />
      </label>

      {/* A Release ZIP is already the pinned artifact. Showing the generic
          "pin unavailable" note here contradicts the release summary above it. */}
      {representationLocked ? null : (
        <p className={styles.note}>{t('nextore.artifact.share.pinUnavailable')}</p>
      )}

      {error && (
        <p className={styles.error} role="alert">
          <Icon name="alert-triangle" size={14} aria-hidden="true" />
          <span>
            {t('nextore.artifact.share.failed')}
            <span className={styles.errorCode}> ({error})</span>
          </span>
        </p>
      )}

      {loadingExisting && !linkUrl ? (
        <p role="status" aria-live="polite">{t('nextore.artifact.status.loading')}</p>
      ) : linkUrl ? (
        <div className={styles.result}>
          <label className={styles.field}>
            <span>{t('nextore.artifact.share.link')}</span>
            <input
              ref={linkInputRef}
              readOnly
              value={linkUrl}
              onFocus={(event) => event.currentTarget.select()}
            />
          </label>
          <div className={styles.actions}>
            <button
              type="button"
              className={styles.primary}
              onClick={() => void copy()}
              disabled={busy}
              aria-busy={busy}
            >
              {copied === 'ok' ? t('nextore.artifact.share.copied') : t('nextore.artifact.share.copy')}
            </button>
            {normalized === 'snapshot' ? (
              <button
                type="button"
                onClick={() => void refreshSnapshot()}
                disabled={busy}
                aria-busy={busy}
              >
                {busy
                  ? t('nextore.artifact.share.rerendering')
                  : t('nextore.artifact.share.rerender')}
              </button>
            ) : null}
            <button
              type="button"
              className={styles.danger}
              onClick={() => void revoke()}
              disabled={busy}
              aria-busy={busy}
            >
              {t('nextore.artifact.share.revoke')}
            </button>
          </div>
          <p className={styles.srOnly} role="status" aria-live="polite">
            {copied === 'ok'
              ? t('nextore.artifact.share.copied')
              : copied === 'failed' ? t('nextore.artifact.share.copyFailed') : ''}
          </p>
          {copied === 'failed' && (
            <p className={styles.error} role="alert">{t('nextore.artifact.share.copyFailed')}</p>
          )}
          {rerendered && (
            <p className={styles.note} role="status" aria-live="polite">
              {t('nextore.artifact.share.rerendered')}
            </p>
          )}
        </div>
      ) : (
        <div className={styles.actions}>
          <button
            type="button"
            className={styles.primary}
            onClick={() => void create()}
            disabled={busy}
            aria-busy={busy}
          >
            {busy ? t('nextore.artifact.share.creating') : t('nextore.artifact.share.create')}
          </button>
        </div>
      )}
    </div>
  );
}

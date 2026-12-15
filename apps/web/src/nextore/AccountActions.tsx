'use client';

import { useState } from 'react';

import { Icon } from '../components/Icon';
import type { EntrySettingsSection } from '../components/EntrySettingsMenu';
import { useT } from '../i18n';
import { signInUrl, signOutOfDesigner } from './sign-out';
import styles from './AccountActions.module.css';

/** The site's own sign-out page; a top-level navigation carries the site cookie. */
function siteSwitchUrl(siteBaseUrl: string | undefined): string | null {
  const raw = siteBaseUrl?.trim();
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    parsed.search = '';
    parsed.hash = '';
    return parsed.toString().replace(/\/+$/u, '') + '/Login?handler=signout';
  } catch {
    return null;
  }
}

export interface NextoreAccountActionsProps {
  /** Injectable navigation so the flow is testable without a real page load. */
  onNavigate?: (url: string) => void;
  /** Injectable sign-out call for the same reason. */
  onSignOut?: () => Promise<boolean>;
  /** The site origin from /api/nextore/session; used for the account switch. */
  siteBaseUrl?: string;
  /**
   * Opens the settings dialog. This section is the edition's account menu, so
   * the personal settings entry lives here rather than on the rail.
   */
  onOpenSettings?: (section?: EntrySettingsSection) => void;
  /** Closes the switcher menu before the dialog takes over the screen. */
  onClose?: () => void;
}

/**
 * Session controls for the NexTore edition, inside the workspace switcher.
 *
 * The switcher is where this edition already answers "whose workspace am I
 * looking at", so ending or replacing that identity belongs here rather than
 * in the upstream account menu, which describes the AMR account.
 *
 * Both rows exist because the platform has no back-channel logout: signing out
 * of NexTore leaves this OAuth connection (and therefore this tab) working, so
 * the person at the keyboard has to be able to end it themselves.
 *
 * "Switch account" must end the site session first. Re-running the OAuth entry
 * alone reuses the live NexTore session and returns the same member, which is
 * why the button used to look like a refresh. The site's own sign-out page is
 * the only cross-origin way to clear that session; after signing in as another
 * account the person reopens Designer and binds the new identity.
 */
export function NextoreAccountActions({
  onNavigate = (url) => window.location.assign(url),
  onSignOut = () => signOutOfDesigner(),
  siteBaseUrl,
  onOpenSettings,
  onClose,
}: NextoreAccountActionsProps) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  async function endSession(): Promise<void> {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    const ended = await onSignOut();
    setBusy(false);
    if (ended) {
      onNavigate('/');
      return;
    }
    // The session is still live on the daemon. Saying nothing here would read
    // as a working sign-out, which is the one outcome we must not fake.
    setFailed(true);
  }

  function switchAccount(): void {
    if (busy) return;
    const siteSignOut = siteSwitchUrl(siteBaseUrl);
    if (siteSignOut) {
      onNavigate(siteSignOut);
      return;
    }
    // Older daemons do not expose the site origin. Keep the OAuth entry as a
    // fallback, but do not claim that it switches the live site identity.
    onNavigate(signInUrl('/'));
  }

  return (
    <div
      className="entry-nav-rail__workspace-actions"
      data-testid="nextore-account-actions"
    >
      <div className="entry-nav-rail__menu-divider" />
      {onOpenSettings ? (
        <button
          type="button"
          role="menuitem"
          className="entry-nav-rail__menu-item"
          data-testid="nextore-account-settings"
          onClick={() => {
            onClose?.();
            onOpenSettings();
          }}
        >
          <Icon name="settings" size={15} /> {t('entry.accountSettings')}
        </button>
      ) : null}
      <button
        type="button"
        role="menuitem"
        className="entry-nav-rail__menu-item"
        disabled={busy}
        onClick={switchAccount}
      >
        <Icon name="external-link" size={15} /> {t('nextoreAccount.switchAccount')}
      </button>
      <button
        type="button"
        role="menuitem"
        className="entry-nav-rail__menu-item"
        disabled={busy}
        onClick={() => {
          void endSession();
        }}
      >
        <Icon name="log-out" size={15} /> {t('nextoreAccount.signOut')}
      </button>
      {failed ? (
        <p className={styles.note} role="alert" data-testid="nextore-sign-out-failed">
          {t('nextoreAccount.signOutFailed')}
        </p>
      ) : null}
    </div>
  );
}

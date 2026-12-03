/**
 * Real-activity beacon for the NexTore edition.
 *
 * The daemon's sliding idle timeout must reflect a person using the app, not a
 * tab that merely keeps a heartbeat or an SSE stream open. Pointer, keyboard,
 * touch and wheel input (plus returning to the tab) posts `/auth/activity` at
 * most once a minute; the daemon updates its idle clock only from that endpoint
 * and from state-changing API requests.
 */
import { NEXTORE_WEB_EDITION } from './features';
import { isSignedOut } from './sign-out';

export const NEXTORE_ACTIVITY_INTERVAL_MS = 60 * 1000;
const PUBLIC_SHARE_PATH = '/share';
const ACTIVITY_EVENTS = ['pointerdown', 'keydown', 'touchstart', 'wheel'] as const;
const BEACON_WINDOW_KEY = '__nxdActivityBeaconCleanup';

export interface NextoreActivityBeaconOptions {
  /** Injectable for tests; defaults to the page's own fetch. */
  fetchImpl?: typeof fetch;
  /** Injectable clock; defaults to Date.now. */
  now?: () => number;
}

function isPublicShareRoute(): boolean {
  if (typeof window === 'undefined') return false;
  const currentPath = window.location.pathname.replace(/\/+$/u, '');
  return currentPath === PUBLIC_SHARE_PATH;
}

/** Install the one activity listener set for this document. */
export function installNextoreActivityBeacon(options: NextoreActivityBeaconOptions = {}): void {
  if (typeof window === 'undefined' || NEXTORE_WEB_EDITION !== 'nextore') return;
  if (isPublicShareRoute()) return;

  const holder = window as unknown as Record<string, unknown>;
  const previous = holder[BEACON_WINDOW_KEY];
  delete holder[BEACON_WINDOW_KEY];
  if (typeof previous === 'function') {
    try {
      (previous as () => void)();
    } catch {
      // A stale cleanup must not block the new install.
    }
  }

  const fetchImpl = options.fetchImpl ?? window.fetch.bind(window);
  const now = options.now ?? Date.now;
  let lastSentAt: number | null = null;

  function send(force: boolean): void {
    if (isSignedOut()) return;
    const at = now();
    if (!force && lastSentAt !== null && at - lastSentAt < NEXTORE_ACTIVITY_INTERVAL_MS) return;
    lastSentAt = at;
    void fetchImpl('/auth/activity', {
      method: 'POST',
      credentials: 'same-origin',
      keepalive: true,
      headers: { accept: 'application/json' },
    }).catch(() => {
      // Activity is advisory; the next real request or heartbeat still
      // detects a dead session.
    });
  }

  const onActivity = (): void => send(false);
  const onVisibility = (): void => {
    if (document.visibilityState === 'visible') send(false);
  };

  for (const event of ACTIVITY_EVENTS) {
    window.addEventListener(event, onActivity as EventListener, { capture: true, passive: true });
  }
  document.addEventListener('visibilitychange', onVisibility);
  // Focus without a visibility change (another window had focus) is the same
  // moment from the person's point of view.
  window.addEventListener('focus', onActivity);
  // Opening the app counts as activity: the entry handshake just created the
  // session, and a restored tab needs its idle clock to start here.
  send(true);

  const cleanup = (): void => {
    for (const event of ACTIVITY_EVENTS) {
      window.removeEventListener(event, onActivity as EventListener, { capture: true });
    }
    document.removeEventListener('visibilitychange', onVisibility);
    window.removeEventListener('focus', onActivity);
    delete holder[BEACON_WINDOW_KEY];
  };
  holder[BEACON_WINDOW_KEY] = cleanup;
}

/** Test helper: removes this document's activity listeners. */
export function resetNextoreActivityBeaconForTests(): void {
  if (typeof window === 'undefined') return;
  const holder = window as unknown as Record<string, unknown>;
  const cleanup = holder[BEACON_WINDOW_KEY];
  delete holder[BEACON_WINDOW_KEY];
  if (typeof cleanup === 'function') {
    try {
      (cleanup as () => void)();
    } catch {
      // Ignore a stale cleanup.
    }
  }
}

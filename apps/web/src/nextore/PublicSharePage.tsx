'use client';

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';

import type {
  NextorePublicArchiveDescriptor,
  NextorePublicArchiveEntry,
  NextorePublicShareDescriptor,
  NextorePublicShareItem,
} from '@open-design/contracts';

import { Icon } from '../components/Icon';
import { ShareRichDocumentView } from './ShareRichDocumentView';
import { ShareSheetView } from './ShareSheetView';
import styles from './PublicSharePage.module.css';

type Copy = {
  brand: string;
  brandSub: string;
  previewOnly: string;
  downloadable: string;
  loading: string;
  loadingHint: string;
  invalidTitle: string;
  invalidBody: string;
  notStartedTitle: string;
  notStartedBody: string;
  expiredTitle: string;
  expiredBody: string;
  restrictedTitle: string;
  restrictedBody: string;
  openInNextore: string;
  openFailedTitle: string;
  openFailedBody: string;
  retry: string;
  download: string;
  expires: string;
  unsupported: string;
  previewUnavailable: string;
  sheet: string;
  sheetTruncated: string;
  empty: string;
  pages: string;
  openPage: string;
  openFolder: string;
  folderLabel: string;
  allPages: string;
  close: string;
  previous: string;
  next: string;
  passwordTitle: string;
  passwordBody: string;
  passwordLabel: string;
  passwordSubmit: string;
  passwordBusy: string;
  passwordWrong: string;
  passwordShow: string;
  passwordHide: string;
  files: string;
  archiveTruncated: string;
  pageSwitcher: string;
  downloadShort: string;
  sharedPage: string;
  sharedPages: string;
};

const ZH: Copy = {
  brand: 'NexTore Designer',
  brandSub: '由 Nexify 出品',
  previewOnly: '僅供預覽',
  downloadable: '可下載',
  loading: '正在開啟分享內容',
  loadingHint: '文件較大時可能需要幾秒鐘。',
  invalidTitle: '此連結已失效',
  invalidBody: '分享者可能已撤銷連結，或連結已過期。請向分享者索取新的連結。',
  notStartedTitle: '此連結尚未生效',
  notStartedBody: '分享剛建立，請稍後重新整理。若持續出現，請向分享者確認時區設定。',
  expiredTitle: '此連結已過期',
  expiredBody: '連結已超過分享者設定的有效期。請向分享者索取新的連結。',
  restrictedTitle: '此連結需要額外驗證',
  restrictedBody: '這個分享設有密碼或對象限制，需要在 NexTore 中開啟。',
  openInNextore: '在 NexTore 開啟',
  openFailedTitle: '暫時無法開啟',
  openFailedBody: '分享服務沒有回應。請稍後再試一次。',
  retry: '重新整理',
  download: '下載檔案',
  expires: '有效至',
  unsupported: '此檔案格式無法在瀏覽器中預覽。',
  previewUnavailable: '此格式沒有線上預覽，請向分享者索取可下載的版本。',
  sheet: '工作表',
  sheetTruncated: '僅顯示前 200 列、30 欄。',
  empty: '此資料夾尚無可分享的內容。',
  pages: '個頁面',
  openPage: '開啟頁面',
  openFolder: '開啟資料夾',
  folderLabel: '資料夾',
  allPages: '全部',
  close: '關閉',
  previous: '上一頁',
  next: '下一頁',
  passwordTitle: '此分享受密碼保護',
  passwordBody: '輸入分享者設定的密碼即可在這裡開啟，不需要前往 NexTore。',
  passwordLabel: '密碼',
  passwordSubmit: '開啟分享',
  passwordBusy: '驗證中…',
  passwordWrong: '密碼不正確，請再試一次。',
  passwordShow: '顯示密碼',
  passwordHide: '隱藏密碼',
  files: '個檔案',
  archiveTruncated: '僅顯示前 500 個檔案。',
  pageSwitcher: '切換頁面',
  downloadShort: '下載',
  sharedPage: '共用頁面',
  sharedPages: '共用頁面',
};

const EN: Copy = {
  brand: 'NexTore Designer',
  brandSub: 'Made by Nexify',
  previewOnly: 'Preview only',
  downloadable: 'Downloadable',
  loading: 'Opening the shared document',
  loadingHint: 'Large files can take a few seconds.',
  invalidTitle: 'This link is no longer available',
  invalidBody: 'The sender may have revoked it, or it has expired. Ask them for a new link.',
  notStartedTitle: 'This link is not active yet',
  notStartedBody: 'The share was just created. Reload in a moment; if it persists, ask the sender to check their time zone.',
  expiredTitle: 'This link has expired',
  expiredBody: 'The link passed the expiry the sender set. Ask them for a new link.',
  restrictedTitle: 'This link needs extra verification',
  restrictedBody: 'This share has a password or an audience restriction, so it opens in NexTore.',
  openInNextore: 'Open in NexTore',
  openFailedTitle: 'Cannot open right now',
  openFailedBody: 'The share service did not answer. Please try again in a moment.',
  retry: 'Reload',
  download: 'Download file',
  expires: 'Valid until',
  unsupported: 'This file type cannot be previewed in the browser.',
  previewUnavailable: 'This format has no online preview. Ask the sender for a downloadable copy.',
  sheet: 'Sheets',
  sheetTruncated: 'Showing the first 200 rows and 30 columns only.',
  empty: 'This folder has nothing to show yet.',
  pages: 'pages',
  openPage: 'Open page',
  openFolder: 'Open folder',
  folderLabel: 'Folder',
  allPages: 'All',
  close: 'Close',
  previous: 'Previous',
  next: 'Next',
  passwordTitle: 'This share is password protected',
  passwordBody: 'Enter the password the sender set. It opens here, without leaving for NexTore.',
  passwordLabel: 'Password',
  passwordSubmit: 'Open share',
  passwordBusy: 'Checking…',
  passwordWrong: 'That password did not match. Try again.',
  passwordShow: 'Show password',
  passwordHide: 'Hide password',
  files: 'files',
  archiveTruncated: 'Showing the first 500 files only.',
  pageSwitcher: 'Switch page',
  downloadShort: 'Download',
  sharedPage: 'Shared page',
  sharedPages: 'Shared pages',
};

type View =
  | { status: 'loading' }
  | { status: 'ready'; data: NextorePublicShareDescriptor }
  | { status: 'error'; code: string; fallbackUrl: string | null };

type TrailEntry = { id: number; name: string; items: NextorePublicShareItem[] };

/** One page the viewer can show, from a folder, a single file, or a ZIP. */
type ViewerPage = { name: string; src: string; downloadUrl: string; downloadName: string };

function readKey(): string {
  if (typeof window === 'undefined') return '';
  return new URLSearchParams(window.location.search).get('key') ?? '';
}

function pickCopy(): Copy {
  if (typeof navigator === 'undefined') return ZH;
  return navigator.language.toLowerCase().startsWith('en') ? EN : ZH;
}

function formatDate(value: string | null, locale: string): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  try {
    return new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(date);
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

function extensionOf(fileName: string): string {
  const index = fileName.lastIndexOf('.');
  return index > 0 ? fileName.slice(index + 1).toLowerCase() : '';
}

function titleOf(fileName: string): string {
  const index = fileName.lastIndexOf('.');
  return index > 0 ? fileName.slice(0, index) : fileName;
}

/**
 * What the bar calls the thing on screen. A release archive is named after the
 * project id (`<uuid>-v1.zip`) and an entry page is `index.share.html`; neither
 * is a name a recipient can read. Anything machine-shaped returns null so the
 * caller can fall back to a neutral label instead of printing an id.
 */
export function shareDisplayName(fileName: string | null): string | null {
  if (!fileName) return null;
  const stem = titleOf(fileName)
    .replace(/[-_ ]v\d+$/iu, '')
    .trim();
  if (!stem) return null;
  if (/^index(?:\.share)?$/iu.test(stem)) return null;
  if (/^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{16,})$/iu.test(stem)) {
    return null;
  }
  return stem;
}

export function shareFileKind(fileName: string | null): 'pdf' | 'html' | 'image' | 'markdown' | 'docx' | 'sheet' | 'text' | 'archive' | 'other' {
  const extension = extensionOf(fileName ?? '');
  if (extension === 'pdf') return 'pdf';
  if (extension === 'zip') return 'archive';
  if (extension === 'html' || extension === 'htm') return 'html';
  if (extension === 'md' || extension === 'markdown') return 'markdown';
  if (extension === 'docx') return 'docx';
  if (extension === 'xlsx' || extension === 'xls') return 'sheet';
  if (['png', 'jpeg', 'jpg', 'webp', 'gif', 'svg', 'avif', 'bmp', 'ico'].includes(extension)) return 'image';
  if (
    ['txt', 'css', 'js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx', 'json', 'xml', 'csv', 'yml', 'yaml', 'log']
      .includes(extension)
  ) return 'text';
  return 'other';
}

function isHtmlPage(item: NextorePublicShareItem): boolean {
  // A page with no URL cannot be framed; leaving it out keeps the entry rule
  // from picking a page that would render blank.
  return item.kind === 'file'
    && shareFileKind(item.name) === 'html'
    && typeof item.contentUrl === 'string';
}

/**
 * The page a project share opens on.
 *
 * A generated project always writes `index.html`, so that wins; otherwise the
 * first `.html` in the share's own directory order is the entry, which keeps
 * the choice deterministic without storing a per-share setting. Everything
 * else in the folder is an asset, not a page to offer.
 */
export function resolveEntryPage(
  pages: NextorePublicShareItem[],
): NextorePublicShareItem | null {
  const byName = (name: string) => pages.find((page) => page.name.toLowerCase() === name);
  return byName('index.html') ?? byName('index.htm') ?? pages[0] ?? null;
}

function withSharePath(contentUrl: string | null, path: string | null): string | null {
  if (!contentUrl || !path) return contentUrl;
  return contentUrl + (contentUrl.includes('?') ? '&' : '?') + 'path=' + encodeURIComponent(path);
}

function withDownloadFlag(contentUrl: string | null): string | null {
  if (!contentUrl) return contentUrl;
  return contentUrl + (contentUrl.includes('?') ? '&' : '?') + 'download=1';
}

function viewerUrl(contentUrl: string, fileName: string | null): string {
  // Keep the browser's own PDF toolbar: readers use it for page jumps, zoom and
  // printing. Only the initial view is set, so the page fits the frame width.
  if (shareFileKind(fileName) !== 'pdf') return contentUrl;
  return contentUrl + '#view=FitH';
}

function thumbUrl(item: NextorePublicShareItem): string {
  const url = item.contentUrl ?? '';
  if (shareFileKind(item.name) !== 'pdf') return url;
  // FitH fills the thumbnail width instead of fitting the whole page, which
  // otherwise leaves wide grey bands on both sides of the preview.
  return url + '#page=1&view=FitH&toolbar=0&navpanes=0&statusbar=0';
}

function frameProps(fileName: string | null) {
  // Untrusted document HTML runs in an opaque origin so it can never touch the
  // Designer's storage. PDFs stay unsandboxed: the built-in viewer is a plugin
  // frame and will not render inside a sandbox.
  return shareFileKind(fileName) === 'html'
    ? { sandbox: 'allow-scripts allow-popups allow-forms' }
    : {};
}

/**
 * Narrow one descriptor item. The share endpoint is remote input even when it
 * is same-origin, so a missing field must drop the card, not throw while the
 * page is rendering.
 */
export function isShareItem(value: unknown): value is NextorePublicShareItem {
  if (!value || typeof value !== 'object') return false;
  const item = value as Partial<NextorePublicShareItem>;
  return typeof item.id === 'number'
    && typeof item.name === 'string'
    && (item.kind === 'file' || item.kind === 'folder')
    && (item.contentUrl === null || typeof item.contentUrl === 'string')
    && (item.childrenUrl === null || typeof item.childrenUrl === 'string');
}

function isArchiveEntry(value: unknown): value is NextorePublicArchiveEntry {
  if (!value || typeof value !== 'object') return false;
  const entry = value as Partial<NextorePublicArchiveEntry>;
  return typeof entry.path === 'string'
    && typeof entry.name === 'string'
    && typeof entry.mimeType === 'string'
    && typeof entry.url === 'string'
    && typeof entry.size === 'number';
}

function formatBytes(size: number): string {
  if (!Number.isFinite(size) || size <= 0) return '0 B';
  if (size < 1024) return size + ' B';
  if (size < 1024 * 1024) return (size / 1024).toFixed(1) + ' KB';
  return (size / (1024 * 1024)).toFixed(1) + ' MB';
}

/**
 * Release ZIP share: one file list beside a sandboxed entry preview. Opening
 * the root index.html first keeps the prototype one click away while still
 * letting the recipient inspect every packaged file.
 */
function ArchivePane({ url, name, copy }: { url: string | null; name: string | null; copy: Copy }) {
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [data, setData] = useState<NextorePublicArchiveDescriptor | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  // Warm the entry with a normal same-origin fetch before handing it to the
  // iframe. A cold first navigation can commit a blank document (and a srcDoc
  // would lose the document URL, which ORB needs for its same-origin assets),
  // so the frame only starts once the entry actually answers 200.
  const [entryWarm, setEntryWarm] = useState(false);
  const [frameReady, setFrameReady] = useState(false);
  const [frameTimedOut, setFrameTimedOut] = useState(false);
  const [frameAttempt, setFrameAttempt] = useState(0);
  const frameReadyRef = useRef(false);
  const retriedForRef = useRef<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    if (!url) {
      setState('error');
      return;
    }
    let cancelled = false;
    setState('loading');
    void (async () => {
      try {
        const response = await fetch(url, { headers: { accept: 'application/json' } });
        const payload = await response.json().catch(() => null) as NextorePublicArchiveDescriptor | null;
        if (cancelled) return;
        if (!response.ok || !payload || !Array.isArray(payload.entries)) {
          setState('error');
          return;
        }
        const entries = payload.entries.filter(isArchiveEntry);
        const entryUrl = typeof payload.entryUrl === 'string' ? payload.entryUrl : null;
        setData({ entries, entryUrl, truncated: payload.truncated === true });
        setSelected(
          entryUrl
            ?? entries.find((entry) => entry.mimeType === 'text/html')?.url
            ?? entries[0]?.url
            ?? null,
        );
        setState('ready');
      } catch {
        if (!cancelled) setState('error');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [url]);

  useEffect(() => {
    setEntryWarm(false);
    if (!selected) return;
    let cancelled = false;
    const warm = async (attempt: number): Promise<void> => {
      if (cancelled) return;
      try {
        const response = await fetch(selected, { cache: 'no-store' });
        if (!response.ok) throw new Error('entry_unavailable');
        if (!cancelled) setEntryWarm(true);
      } catch {
        if (cancelled) return;
        if (attempt < 1) {
          await new Promise((resolve) => setTimeout(resolve, 400));
          return warm(attempt + 1);
        }
        // Let the frame try anyway; the watchdog below retries once more.
        if (!cancelled) setEntryWarm(true);
      }
    };
    void warm(0);
    return () => {
      cancelled = true;
    };
  }, [reloadKey, selected]);

  useEffect(() => {
    retriedForRef.current = null;
    setFrameTimedOut(false);
    setFrameReady(false);
    frameReadyRef.current = false;
  }, [selected]);

  useEffect(() => {
    setFrameReady(false);
    frameReadyRef.current = false;
    if (!entryWarm) return;
    const timer = window.setTimeout(() => {
      if (frameReadyRef.current) return;
      if (retriedForRef.current !== selected) {
        // A second navigation is the reliable fallback observed in the field.
        retriedForRef.current = selected;
        setFrameAttempt((attempt) => attempt + 1);
        return;
      }
      setFrameTimedOut(true);
    }, 6000);
    return () => window.clearTimeout(timer);
  }, [entryWarm, frameAttempt, selected]);

  if (state === 'loading') {
    return (
      <div className={styles.state} role="status" aria-live="polite">
        <p className={styles.stateTitle}>{copy.loading}</p>
        <p className={styles.stateBody}>{copy.loadingHint}</p>
      </div>
    );
  }
  if (state === 'error' || !data) {
    return (
      <div className={styles.state} role="alert">
        <p className={styles.stateTitle}>{copy.openFailedTitle}</p>
        <p className={styles.stateBody}>{copy.openFailedBody}</p>
      </div>
    );
  }

  const current = data.entries.find((entry) => entry.url === selected) ?? null;
  return (
    <div className={styles.archive}>
      <div className={styles.archiveBar}>
        <span className={styles.archiveCount}>{data.entries.length} {copy.files}</span>
        <span className={styles.archiveCurrent} title={current?.path ?? undefined}>
          {current?.path ?? ''}
        </span>
        {data.truncated ? <span className={styles.archiveNote}>{copy.archiveTruncated}</span> : null}
      </div>
      <div className={styles.archiveBody}>
        <nav className={styles.archiveList} aria-label={copy.files}>
          {data.entries.map((entry) => (
            <button
              key={entry.path}
              type="button"
              className={entry.url === selected ? styles.archiveItemActive : styles.archiveItem}
              aria-current={entry.url === selected ? 'page' : undefined}
              onClick={() => setSelected(entry.url)}
              title={entry.path}
            >
              <span className={styles.archiveName}>{entry.path}</span>
              <span className={styles.archiveSize}>{formatBytes(entry.size)}</span>
            </button>
          ))}
        </nav>
        {selected ? (
          <div className={styles.archiveFrameWrap}>
            {entryWarm ? (
              <>
                <iframe
                  key={`${selected}:${frameAttempt}`}
                  className={styles.archiveFrame}
                  src={frameAttempt === 0
                    ? selected
                    : `${selected}${selected.includes('?') ? '&' : '?'}odRetry=${frameAttempt}`}
                  title={current?.name ?? name ?? copy.files}
                  {...frameProps(current?.name ?? null)}
                  referrerPolicy="no-referrer"
                  onLoad={() => {
                    frameReadyRef.current = true;
                    setFrameReady(true);
                    setFrameTimedOut(false);
                  }}
                />
                {frameReady ? null : frameTimedOut ? (
                  <div className={styles.archiveFrameOverlay} role="alert">
                    <p className={styles.stateTitle}>{copy.openFailedTitle}</p>
                    <p className={styles.stateBody}>{copy.openFailedBody}</p>
                    <button
                      type="button"
                      className={styles.primaryAction}
                      onClick={() => {
                        retriedForRef.current = null;
                        setFrameTimedOut(false);
                        setFrameAttempt(0);
                        setReloadKey((key) => key + 1);
                      }}
                    >
                      {copy.retry}
                    </button>
                  </div>
                ) : (
                  <div className={styles.archiveFrameOverlay} role="status" aria-live="polite">
                    <p className={styles.stateBody}>{copy.loading}</p>
                    <p className={styles.stateBody}>{copy.loadingHint}</p>
                  </div>
                )}
              </>
            ) : (
              <div className={styles.archiveFrameOverlay} role="status" aria-live="polite">
                <p className={styles.stateBody}>{copy.loading}</p>
                <p className={styles.stateBody}>{copy.loadingHint}</p>
              </div>
            )}
          </div>
        ) : (
          <div className={styles.state}>
            <p className={styles.stateBody}>{copy.previewUnavailable}</p>
          </div>
        )}
      </div>
    </div>
  );
}

function TextPane({ url, name, copy }: { url: string; name: string; copy: Copy }) {
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [text, setText] = useState('');

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const response = await fetch(url, { headers: { accept: 'text/plain' } });
        if (!response.ok) throw new Error('text_unavailable');
        const raw = await response.text();
        if (cancelled) return;
        // A shared document is read, not downloaded: cap the render so a 5 MB
        // log cannot freeze the tab.
        setText(raw.length > 200_000 ? raw.slice(0, 200_000) + '\n\n…' : raw);
        setState('ready');
      } catch {
        if (!cancelled) setState('error');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [url]);

  if (state === 'loading') {
    return <div className={styles.state} role="status" aria-live="polite"><p className={styles.stateBody}>{copy.loading}</p></div>;
  }
  if (state === 'error') {
    return <div className={styles.state} role="alert"><p className={styles.stateBody}>{copy.openFailedBody}</p></div>;
  }
  return <pre className={styles.textPane} aria-label={name}>{text}</pre>;
}

/**
 * Page switcher for the share bar.
 *
 * A native select could not carry the product styling or show which page is
 * current, so this is a small listbox: the trigger keeps the bar rhythm, the
 * menu opens from its own corner, and arrows/Enter/Escape work as expected.
 */
function PageMenu({
  pages,
  activeName,
  label,
  onSelect,
}: {
  pages: ViewerPage[];
  activeName: string;
  label: string;
  onSelect: (name: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const listRef = useRef<HTMLUListElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (!rootRef.current || rootRef.current.contains(event.target as Node)) return;
      setOpen(false);
    };
    // Tabbing past the last option leaves the popup behind; a menubutton closes
    // when focus moves out of it.
    const onFocusIn = (event: FocusEvent) => {
      if (!rootRef.current || rootRef.current.contains(event.target as Node)) return;
      setOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('focusin', onFocusIn);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('focusin', onFocusIn);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const current = listRef.current?.querySelector<HTMLElement>('[aria-selected="true"]');
    current?.focus();
  }, [open]);

  function onTriggerKeyDown(event: ReactKeyboardEvent<HTMLButtonElement>): void {
    if (open) return;
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    setOpen(true);
  }

  function onMenuKeyDown(event: ReactKeyboardEvent<HTMLUListElement>): void {
    if (event.key === 'Escape') {
      event.preventDefault();
      setOpen(false);
      rootRef.current?.querySelector<HTMLElement>('button')?.focus();
      return;
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('[role="option"]'));
    if (items.length === 0) return;
    const index = items.indexOf(document.activeElement as HTMLElement);
    const nextIndex = event.key === 'ArrowDown' ? index + 1 : index - 1;
    const next = items[nextIndex];
    if (!next) return;
    event.preventDefault();
    next.focus();
  }

  return (
    <div className={styles.pageMenu} ref={rootRef}>
      <button
        type="button"
        className={styles.pageMenuTrigger}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={label}
        onClick={() => setOpen((value) => !value)}
        onKeyDown={onTriggerKeyDown}
      >
        <span className={styles.pageMenuLabel}>{titleOf(activeName)}</span>
        <svg className={styles.pageMenuChevron} viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">
          <path d="M3 5l3 3 3-3" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {open ? (
        <ul
          className={styles.pageMenuList}
          role="listbox"
          aria-label={label}
          ref={listRef}
          onKeyDown={onMenuKeyDown}
        >
          {pages.map((page) => {
            const selected = page.name === activeName;
            return (
              <li key={page.name} role="none">
                <button
                  type="button"
                  role="option"
                  aria-selected={selected}
                  className={styles.pageMenuItem}
                  tabIndex={-1}
                  onClick={() => {
                    onSelect(page.name);
                    setOpen(false);
                  }}
                >
                  <span className={styles.pageMenuItemLabel}>{titleOf(page.name)}</span>
                  {selected ? <span className={styles.pageMenuCheck} aria-hidden="true">✓</span> : null}
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}

export function PublicSharePage() {
  const copy = useMemo(pickCopy, []);
  const locale = typeof navigator === 'undefined' ? 'zh-Hant' : navigator.language;
  const key = useMemo(readKey, []);
  const [view, setView] = useState<View>({ status: 'loading' });
  const [trail, setTrail] = useState<TrailEntry[]>([]);
  const [openItem, setOpenItem] = useState<NextorePublicShareItem | null>(null);
  const [folderError, setFolderError] = useState<string | null>(null);
  // An unlocked share hands back a short-lived token instead of remembering the
  // password: the page appends it to preview/download URLs, and the daemon
  // swaps it for the secret when it calls the module.
  const [unlockToken, setUnlockToken] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [password, setPassword] = useState('');
  const [passwordBusy, setPasswordBusy] = useState(false);
  const [passwordError, setPasswordError] = useState(false);
  const [passwordVisible, setPasswordVisible] = useState(false);
  // Which page a member switched to inside a project share. Empty means "the
  // entry page", so a fresh link always opens where the project says it should.
  const [activePageName, setActivePageName] = useState<string | null>(null);
  // Release ZIPs list their files separately; a ZIP with a root entry page
  // feeds the same viewer as a live project.
  const [archivePages, setArchivePages] = useState<ViewerPage[] | null>(null);

  const withToken = useCallback((url: unknown): string | null => {
    if (typeof url !== 'string') return null;
    if (!unlockToken) return url;
    return url + (url.includes('?') ? '&' : '?') + 't=' + encodeURIComponent(unlockToken);
  }, [unlockToken]);

  useEffect(() => {
    if (!key) {
      setView({ status: 'error', code: 'invalid_key', fallbackUrl: null });
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const response = await fetch(
          '/api/public-share/' + encodeURIComponent(key)
            + (unlockToken ? '?t=' + encodeURIComponent(unlockToken) : ''),
          { headers: { accept: 'application/json' } },
        );
        const payload = await response.json().catch(() => null) as
          | (Partial<NextorePublicShareDescriptor> & { error?: string; fallbackUrl?: string })
          | null;
        if (cancelled) return;
        if (response.ok && payload) {
          const kind = payload.kind === 'folder' ? 'folder' : 'file';
          setView({
            status: 'ready',
            data: {
              kind,
              fileName: typeof payload.fileName === 'string' ? payload.fileName : null,
              previewOnly: payload.previewOnly !== false,
              expiresAt: typeof payload.expiresAt === 'string' ? payload.expiresAt : null,
              contentUrl: withToken(payload.contentUrl),
              archiveUrl: withToken(payload.archiveUrl),
              items: Array.isArray(payload.items)
                ? payload.items.filter(isShareItem).map((item) => ({
                    ...item,
                    contentUrl: withToken(item.contentUrl),
                    childrenUrl: withToken(item.childrenUrl),
                  }))
                : [],
            },
          });
          return;
        }
        setView({
          status: 'error',
          code: typeof payload?.error === 'string' ? payload.error : 'share_unavailable',
          fallbackUrl: typeof payload?.fallbackUrl === 'string' ? payload.fallbackUrl : null,
        });
      } catch {
        if (!cancelled) setView({ status: 'error', code: 'network', fallbackUrl: null });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [attempt, key, unlockToken, withToken]);

  const unlock = useCallback(async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const candidate = password.trim();
    if (!key || candidate.length === 0 || passwordBusy) return;
    setPasswordBusy(true);
    setPasswordError(false);
    try {
      const response = await fetch(
        '/api/public-share/' + encodeURIComponent(key) + '/unlock',
        {
          method: 'POST',
          headers: { accept: 'application/json', 'x-share-password': candidate },
        },
      );
      const payload = await response.json().catch(() => null) as { token?: unknown } | null;
      if (!response.ok || typeof payload?.token !== 'string' || payload.token.length === 0) {
        setPasswordError(true);
        return;
      }
      setUnlockToken(payload.token);
      setPassword('');
      setAttempt((value) => value + 1);
    } catch {
      setPasswordError(true);
    } finally {
      setPasswordBusy(false);
    }
  }, [key, password, passwordBusy]);

  const rootItems = view.status === 'ready' ? view.data.items : [];
  const currentItems = trail.length > 0 ? trail[trail.length - 1]!.items : rootItems;
  // Guards against a page that opens a dozen documents at once: past eight
  // entries the cards fall back to type + name only.
  const showThumbs = currentItems.length <= 8 && currentItems.some((item) => item.kind === 'file');

  const archiveUrlForViewer = view.status === 'ready'
    && view.data.kind === 'file'
    && shareFileKind(view.data.fileName) === 'archive'
    ? view.data.archiveUrl
    : null;
  const sharedContentUrl = view.status === 'ready' ? view.data.contentUrl : null;
  const sharedFileName = view.status === 'ready' ? view.data.fileName : null;

  useEffect(() => {
    if (!archiveUrlForViewer) {
      setArchivePages(null);
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const response = await fetch(archiveUrlForViewer, { headers: { accept: 'application/json' } });
        const payload = await response.json().catch(() => null) as NextorePublicArchiveDescriptor | null;
        if (cancelled) return;
        if (!response.ok || !payload || !Array.isArray(payload.entries)) {
          setArchivePages([]);
          return;
        }
        const rootHtml = payload.entries
          .filter(isArchiveEntry)
          .filter((entry) => !entry.path.includes('/') && /\.html?$/iu.test(entry.path));
        const ordered = [...rootHtml].sort((a, b) => {
          const rank = (path: string) => /^index\.html?$/iu.test(path) ? 0 : 1;
          return rank(a.path) - rank(b.path) || a.path.localeCompare(b.path);
        });
        setArchivePages(ordered.map((entry) => ({
          name: entry.name,
          src: entry.url,
          downloadUrl: sharedContentUrl ?? entry.url,
          // Downloading a ZIP share gives back the ZIP, not one page in it.
          downloadName: sharedFileName ?? entry.name,
        })));
      } catch {
        if (!cancelled) setArchivePages([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [archiveUrlForViewer, sharedFileName, sharedContentUrl]);

  // A share that can be read as a page — a project folder with HTML, a single
  // HTML file, or a Release ZIP with a root entry page — gets the same viewer:
  // one page fills the screen and any siblings move into the top bar.
  const projectPages = view.status === 'ready' && view.data.kind === 'folder'
    ? view.data.items.filter(isHtmlPage)
    : [];
  const entryPage = resolveEntryPage(projectPages);
  const folderViewerPages: ViewerPage[] = projectPages
    .map((page) => ({
      name: page.name,
      src: withSharePath(page.contentUrl, page.name) ?? page.contentUrl ?? '',
      downloadUrl: page.contentUrl ?? '',
      downloadName: page.name,
    }))
    .sort((a, b) => (a.name === entryPage?.name ? -1 : b.name === entryPage?.name ? 1 : 0));

  const singleHtmlPage: ViewerPage | null = view.status === 'ready'
    && view.data.kind === 'file'
    && shareFileKind(view.data.fileName) === 'html'
    && view.data.contentUrl
    ? {
      name: view.data.fileName ?? copy.brand,
      src: withSharePath(view.data.contentUrl, view.data.fileName) ?? view.data.contentUrl,
      downloadUrl: view.data.contentUrl,
      downloadName: view.data.fileName ?? copy.brand,
    }
    : null;

  const viewerPages: ViewerPage[] = folderViewerPages.length > 0
    ? folderViewerPages
    : archivePages && archivePages.length > 0
      ? archivePages
      : singleHtmlPage
        ? [singleHtmlPage]
        : [];
  const viewerPage = (activePageName
    ? viewerPages.find((page) => page.name === activePageName)
    : undefined) ?? viewerPages[0] ?? null;
  const pageViewer = viewerPage !== null;

  const openFolder = useCallback(async (item: NextorePublicShareItem) => {
    if (!item.childrenUrl) return;
    setFolderError(null);
    try {
      const response = await fetch(item.childrenUrl, { headers: { accept: 'application/json' } });
      const payload = await response.json().catch(() => null) as
        | Partial<NextorePublicShareDescriptor>
        | null;
      if (!response.ok || !payload) {
        setFolderError('folder_unavailable');
        return;
      }
      setTrail((current) => [
        ...current,
        {
          id: item.id,
          name: item.name,
          items: Array.isArray(payload.items) ? payload.items : [],
        },
      ]);
    } catch {
      setFolderError('folder_unavailable');
    }
  }, []);

  const step = useCallback((delta: number) => {
    setOpenItem((current) => {
      if (!current) return current;
      const index = currentItems.findIndex((entry) => entry.id === current.id);
      if (index < 0) return current;
      const next = index + delta;
      return next < 0 || next >= currentItems.length ? current : currentItems[next]!;
    });
  }, [currentItems]);

  useEffect(() => {
    if (!openItem) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setOpenItem(null);
        return;
      }
      if (event.key === 'ArrowRight') {
        event.preventDefault();
        step(1);
        return;
      }
      if (event.key === 'ArrowLeft') {
        event.preventDefault();
        step(-1);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [openItem, step]);

  const expiryLabel = view.status === 'ready' ? formatDate(view.data.expiresAt, locale) : null;
  const previewOnly = view.status === 'ready' ? view.data.previewOnly : true;
  const isFolder = view.status === 'ready' && view.data.kind === 'folder';
  const openIndex = openItem ? currentItems.findIndex((entry) => entry.id === openItem.id) : -1;
  // Terminal failures (revoked, expired, invalid, not started) cannot be
  // fixed by retrying or by bouncing to the host product; offering either
  // action is a dead end. Only transient failures get Reload, and only the
  // "needs host access" case points at NexTore.
  const errorCode = view.status === 'error' ? view.code : null;
  const canRetry = errorCode === 'network' || errorCode === 'share_lookup_failed';
  const canOpenInNextore = errorCode === 'share_restricted';
  // Folder shares serve HTML through an asset proxy. The item's path gives the
  // daemon the base directory for its relative CSS/JS/font requests.
  const openItemPath = openItem && isFolder
    ? [...trail.map((entry) => entry.name), openItem.name].join('/')
    : null;

  return (
    <div className={styles.shell}>
      <a className={styles.skip} href="#share-document">{copy.brand}</a>

      <header className={styles.header}>
        {view.status === 'ready' && viewerPage ? (
          <div className={styles.pageBar}>
            <span className={styles.pageTitle} title={view.data.fileName ?? undefined}>
              {view.data.fileName
                ? shareDisplayName(view.data.fileName)
                  ?? (viewerPages.length > 1 ? copy.sharedPages : copy.sharedPage)
                : copy.brand}
            </span>
            <div className={styles.pageTools}>
              {viewerPages.length > 1 ? (
                <PageMenu
                  pages={viewerPages}
                  activeName={viewerPage.name}
                  label={copy.pageSwitcher}
                  onSelect={setActivePageName}
                />
              ) : null}
              {!view.data.previewOnly && viewerPage.downloadUrl ? (
                <a
                  className={styles.downloadAction}
                  href={withDownloadFlag(viewerPage.downloadUrl) ?? undefined}
                  download={viewerPage.downloadName}
                >
                  {copy.downloadShort}
                </a>
              ) : null}
            </div>
          </div>
        ) : (
          <>
        <div className={styles.brand}>
          <span className={styles.mark} aria-hidden="true">
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.6">
              <path d="M4 15 12 4l8 11-8 5z" strokeLinejoin="round" />
              <path d="M8 20h8" strokeLinecap="round" />
            </svg>
          </span>
          <span className={styles.brandText}>
            <span className={styles.brandName}>{copy.brand}</span>
            <span className={styles.brandSub}>{copy.brandSub}</span>
          </span>
        </div>

        {view.status === 'ready' ? (
          <div className={styles.headMeta}>
            <span className={styles.fileName} title={view.data.fileName ?? undefined}>
              {view.data.fileName ?? ''}
            </span>
            {isFolder ? (
              <>
                <span aria-hidden="true">·</span>
                <span className={styles.expiry}>{currentItems.length} {copy.pages}</span>
              </>
            ) : null}
            {expiryLabel ? (
              <>
                <span aria-hidden="true">·</span>
                <span className={styles.expiry}>{copy.expires} {expiryLabel}</span>
              </>
            ) : null}
            {!view.data.previewOnly && !isFolder && view.data.contentUrl ? (
              <a
                className={styles.downloadAction}
                href={withDownloadFlag(view.data.contentUrl) ?? undefined}
                download={view.data.fileName ?? undefined}
              >
                {copy.download}
              </a>
            ) : null}
            {/* Only the restriction is worth a chip. "Downloadable" sat
                beside a Download button and repeated the action in words. */}
            {view.data.previewOnly ? (
              <span className={styles.chip}>{copy.previewOnly}</span>
            ) : null}
          </div>
        ) : null}
          </>
        )}
      </header>

      <main className={pageViewer ? styles.mainBare : styles.main} id="share-document">
        {view.status === 'loading' ? (
          <div className={styles.sheet}>
            <div className={styles.state} role="status" aria-live="polite">
              <div className={styles.sheetSkeleton} aria-hidden="true" />
              <p className={styles.stateTitle}>{copy.loading}</p>
              <p className={styles.stateBody}>{copy.loadingHint}</p>
            </div>
          </div>
        ) : null}

        {view.status === 'error' ? (
          <div className={styles.sheet}>
            <div className={styles.state} role="alert">
              {view.code === 'share_needs_password' ? null : (
                <span className={styles.stateIcon} aria-hidden="true">
                  <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8">
                    <circle cx="12" cy="12" r="9" />
                    <path d="M12 7.6v5.6" strokeLinecap="round" />
                    <circle cx="12" cy="16.7" r="1" fill="currentColor" stroke="none" />
                  </svg>
                </span>
              )}
              <h1 className={styles.stateTitle}>
                {view.code === 'share_expired'
                  ? copy.expiredTitle
                  : view.code === 'share_needs_password'
                    ? copy.passwordTitle
                    : view.code === 'share_not_started'
                      ? copy.notStartedTitle
                    : view.code === 'share_restricted'
                      ? copy.restrictedTitle
                      : view.code === 'network'
                        || view.code === 'share_unavailable'
                        || view.code === 'share_lookup_failed'
                        ? copy.openFailedTitle
                        : copy.invalidTitle}
              </h1>
              <p className={styles.stateBody}>
                {view.code === 'share_expired'
                  ? copy.expiredBody
                  : view.code === 'share_needs_password'
                    ? copy.passwordBody
                    : view.code === 'share_not_started'
                      ? copy.notStartedBody
                    : view.code === 'share_restricted'
                      ? copy.restrictedBody
                      : view.code === 'network'
                        || view.code === 'share_unavailable'
                        || view.code === 'share_lookup_failed'
                        ? copy.openFailedBody
                        : copy.invalidBody}
              </p>
              {view.code === 'share_needs_password' ? (
                <form className={styles.passwordForm} onSubmit={unlock}>
                  <label className={styles.passwordField}>
                    <span>{copy.passwordLabel}</span>
                    <span className={styles.passwordInputWrap}>
                      <input
                        type={passwordVisible ? 'text' : 'password'}
                        value={password}
                        autoComplete="current-password"
                        autoFocus
                        disabled={passwordBusy}
                        onChange={(event) => {
                          setPassword(event.target.value);
                          setPasswordError(false);
                        }}
                      />
                      <button
                        type="button"
                        className={styles.passwordToggle}
                        aria-pressed={passwordVisible}
                        aria-label={passwordVisible ? copy.passwordHide : copy.passwordShow}
                        onClick={() => setPasswordVisible((value) => !value)}
                      >
                        <Icon name={passwordVisible ? 'eye-off' : 'eye'} size={18} />
                      </button>
                    </span>
                  </label>
                  {passwordError ? (
                    <p className={styles.passwordError} role="alert">{copy.passwordWrong}</p>
                  ) : null}
                  <div className={styles.stateActions}>
                    <button
                      type="submit"
                      className={styles.primaryAction}
                      disabled={passwordBusy || password.trim().length === 0}
                    >
                      {passwordBusy ? copy.passwordBusy : copy.passwordSubmit}
                    </button>
                  </div>
                </form>
              ) : canOpenInNextore || canRetry ? (
                <div className={styles.stateActions}>
                  {canOpenInNextore && view.fallbackUrl ? (
                    <a className={styles.primaryAction} href={view.fallbackUrl} rel="noreferrer noopener">
                      {copy.openInNextore}
                    </a>
                  ) : null}
                  {canRetry ? (
                    <button type="button" className={styles.secondaryAction} onClick={() => window.location.reload()}>
                      {copy.retry}
                    </button>
                  ) : null}
                </div>
              ) : null}
            </div>
          </div>
        ) : null}

        {view.status === 'ready' && viewerPage ? (
          <div className={styles.pageStage}>
            <iframe
              key={viewerPage.name}
              className={styles.pageFrame}
              src={viewerPage.src}
              title={viewerPage.name}
              {...frameProps(viewerPage.name)}
              referrerPolicy="no-referrer"
            />
          </div>
        ) : null}

        {view.status === 'ready' && isFolder && !pageViewer ? (
          <div className={styles.index}>
            <div className={styles.crumbs}>
              <button
                type="button"
                className={styles.crumb}
                onClick={() => setTrail([])}
                disabled={trail.length === 0}
              >
                {copy.allPages}
              </button>
              {trail.map((entry, index) => (
                <span key={entry.id} className={styles.crumbGroup}>
                  <span className={styles.crumbSep} aria-hidden="true">/</span>
                  <button
                    type="button"
                    className={styles.crumb}
                    onClick={() => setTrail((current) => current.slice(0, index + 1))}
                    disabled={index === trail.length - 1}
                  >
                    {entry.name}
                  </button>
                </span>
              ))}
            </div>

            {folderError ? (
              <p className={styles.folderError} role="alert">{copy.openFailedBody}</p>
            ) : null}

            {currentItems.length === 0 ? (
              <div className={styles.state}>
                <p className={styles.stateTitle}>{copy.empty}</p>
                <p className={styles.stateBody}>{trail.length ? trail[trail.length - 1]!.name : view.data.fileName}</p>
              </div>
            ) : (
              <div className={styles.grid}>
                {currentItems.map((item) => {
                  const isFolder = item.kind === 'folder';
                  const open = () => {
                    if (isFolder) void openFolder(item);
                    else setOpenItem(item);
                  };
                  return (
                    <div
                      key={item.id}
                      role="button"
                      tabIndex={0}
                      className={isFolder ? styles.cardFolder : styles.card}
                      onClick={open}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter' || event.key === ' ') {
                          event.preventDefault();
                          open();
                        }
                      }}
                    >
                      {!isFolder && showThumbs && item.contentUrl ? (
                        <span className={styles.cardThumb} aria-hidden="true">
                          {shareFileKind(item.name) === 'image' ? (
                            <img
                              className={styles.cardThumbImg}
                              src={item.contentUrl}
                              alt=""
                              loading="lazy"
                            />
                          ) : shareFileKind(item.name) === 'text' || shareFileKind(item.name) === 'markdown' || shareFileKind(item.name) === 'docx' || shareFileKind(item.name) === 'sheet' || shareFileKind(item.name) === 'archive' || shareFileKind(item.name) === 'other' ? (
                            <span className={styles.cardThumbText}>
                              <span className={styles.cardThumbExt}>
                                {extensionOf(item.name).toUpperCase() || 'FILE'}
                              </span>
                            </span>
                          ) : (
                            <iframe
                              className={styles.cardThumbFrame}
                              src={thumbUrl(item)}
                              tabIndex={-1}
                              aria-hidden="true"
                              title=""
                              scrolling="no"
                              {...frameProps(item.name)}
                            />
                          )}
                        </span>
                      ) : null}
                      <span className={styles.cardKind} data-kind={isFolder ? 'folder' : shareFileKind(item.name)} aria-hidden="true">
                        {isFolder ? 'DIR' : (extensionOf(item.name).toUpperCase() || 'FILE')}
                      </span>
                      <span className={styles.cardTitle}>
                        {isFolder ? item.name : titleOf(item.name)}
                      </span>
                      <span className={styles.cardMeta}>
                        <span className={styles.cardName}>
                          {isFolder ? copy.folderLabel : item.name}
                        </span>
                        <span className={styles.cardAction}>
                          {isFolder ? copy.openFolder : copy.openPage}
                        </span>
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        ) : null}

        {view.status === 'ready' && !isFolder && !pageViewer ? (
          <div className={styles.sheet}>
            {!view.data.contentUrl ? (
              <div className={styles.state}>
                <p className={styles.stateTitle}>{copy.unsupported}</p>
                <p className={styles.stateBody}>{view.data.fileName}</p>
              </div>
            ) : shareFileKind(view.data.fileName) === 'archive' && view.data.archiveUrl ? (
              <ArchivePane url={view.data.archiveUrl} name={view.data.fileName} copy={copy} />
            ) : shareFileKind(view.data.fileName) === 'other' ? (
              <div className={styles.state}>
                <p className={styles.stateTitle}>{copy.unsupported}</p>
                <p className={styles.stateBody}>{view.data.fileName}</p>
                {!view.data.previewOnly ? (
                  <a
                    className={styles.primaryAction}
                    href={withDownloadFlag(view.data.contentUrl) ?? undefined}
                    download={view.data.fileName ?? undefined}
                  >
                    {copy.download}
                  </a>
                ) : (
                  <p className={styles.stateBody}>{copy.previewUnavailable}</p>
                )}
              </div>
            ) : shareFileKind(view.data.fileName) === 'markdown' || shareFileKind(view.data.fileName) === 'docx' ? (
              <ShareRichDocumentView
                url={view.data.contentUrl}
                format={shareFileKind(view.data.fileName) as 'markdown' | 'docx'}
                labels={{ loading: copy.loading, failed: copy.openFailedBody }}
              />
            ) : shareFileKind(view.data.fileName) === 'sheet' ? (
              <ShareSheetView
                url={view.data.contentUrl}
                labels={{
                  loading: copy.loading,
                  failed: copy.openFailedBody,
                  sheet: copy.sheet,
                  truncated: copy.sheetTruncated,
                }}
              />
            ) : shareFileKind(view.data.fileName) === 'text' ? (
              <TextPane url={view.data.contentUrl} name={view.data.fileName ?? copy.brand} copy={copy} />
            ) : shareFileKind(view.data.fileName) === 'image' ? (
              <div className={styles.imagePane}>
                <img src={view.data.contentUrl} alt={view.data.fileName ?? copy.brand} />
              </div>
            ) : (
              <iframe
                className={styles.frame}
                src={viewerUrl(view.data.contentUrl, view.data.fileName)}
                title={view.data.fileName ?? copy.brand}
                {...frameProps(view.data.fileName)}
                referrerPolicy="no-referrer"
              />
            )}
          </div>
        ) : null}
      </main>

      {openItem ? (
        <div className={styles.viewer} role="dialog" aria-modal="true" aria-label={openItem.name}>
          <div className={styles.viewerBar}>
            <span className={styles.viewerTitle}>{openItem.name}</span>
            <div className={styles.viewerNav}>
              <button
                type="button"
                className={styles.navButton}
                onClick={() => step(-1)}
                disabled={openIndex <= 0}
              >
                {copy.previous}
              </button>
              <button
                type="button"
                className={styles.navButton}
                onClick={() => step(1)}
                disabled={openIndex < 0 || openIndex >= currentItems.length - 1}
              >
                {copy.next}
              </button>
              <button
                type="button"
                className={styles.navButton}
                onClick={() => setOpenItem(null)}
                aria-label={copy.close}
                autoFocus
              >
                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                  <path d="M6 6l12 12M18 6 6 18" strokeLinecap="round" />
                </svg>
              </button>
            </div>
          </div>
          {shareFileKind(openItem.name) === 'archive' || shareFileKind(openItem.name) === 'other' || !openItem.contentUrl ? (
            <div className={styles.viewerState}>
              <p className={styles.stateTitle}>{copy.unsupported}</p>
              <p className={styles.stateBody}>{openItem.name}</p>
              {!previewOnly && openItem.contentUrl ? (
                <a className={styles.primaryAction} href={withDownloadFlag(openItem.contentUrl) ?? undefined} download={openItem.name}>
                  {copy.download}
                </a>
              ) : (
                <p className={styles.stateBody}>{copy.previewUnavailable}</p>
              )}
            </div>
          ) : shareFileKind(openItem.name) === 'markdown' || shareFileKind(openItem.name) === 'docx' ? (
            <ShareRichDocumentView
              url={openItem.contentUrl}
              format={shareFileKind(openItem.name) as 'markdown' | 'docx'}
              labels={{ loading: copy.loading, failed: copy.openFailedBody }}
            />
          ) : shareFileKind(openItem.name) === 'sheet' ? (
            <ShareSheetView
              url={openItem.contentUrl}
              labels={{
                loading: copy.loading,
                failed: copy.openFailedBody,
                sheet: copy.sheet,
                truncated: copy.sheetTruncated,
              }}
            />
          ) : shareFileKind(openItem.name) === 'text' ? (
            <TextPane url={openItem.contentUrl} name={openItem.name} copy={copy} />
          ) : shareFileKind(openItem.name) === 'image' ? (
            <div className={styles.imagePane}>
              <img src={openItem.contentUrl} alt={openItem.name} />
            </div>
          ) : (
            <iframe
              className={styles.viewerFrame}
              src={viewerUrl(
                withSharePath(
                  openItem.contentUrl,
                  shareFileKind(openItem.name) === 'html' ? openItemPath : null,
                ) ?? '',
                openItem.name,
              )}
              title={openItem.name}
              {...frameProps(openItem.name)}
              referrerPolicy="no-referrer"
            />
          )}
        </div>
      ) : null}
    </div>
  );
}

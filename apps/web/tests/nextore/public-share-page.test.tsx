// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  PublicSharePage,
  resolveEntryPage,
  shareDisplayName,
} from '../../src/nextore/PublicSharePage';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function descriptor(overrides: Record<string, unknown> = {}) {
  return {
    kind: 'folder',
    fileName: 'Campaign 2027',
    previewOnly: false,
    expiresAt: null,
    contentUrl: '/api/public-share/key-1/file',
    items: [
      { id: 1, name: 'about.html', kind: 'file', contentUrl: '/api/public-share/key-1/file?path=about.html', childrenUrl: null },
      { id: 2, name: 'index.html', kind: 'file', contentUrl: '/api/public-share/key-1/file?path=index.html', childrenUrl: null },
      { id: 3, name: 'styles.css', kind: 'file', contentUrl: '/api/public-share/key-1/file?path=styles.css', childrenUrl: null },
      { id: 4, name: 'assets', kind: 'folder', contentUrl: null, childrenUrl: '/api/public-share/key-1/folder/4' },
    ],
    ...overrides,
  };
}

function renderShare() {
  return render(<PublicSharePage />);
}

beforeEach(() => {
  window.history.replaceState({}, '', '/share?key=key-1');
});

describe('shareDisplayName', () => {
  it('keeps a file name a person wrote', () => {
    expect(shareDisplayName('Campaign 2027.html')).toBe('Campaign 2027');
    expect(shareDisplayName('Q3 review.pdf')).toBe('Q3 review');
  });

  it('refuses the ids and entry names a release archive carries', () => {
    expect(shareDisplayName('e87a149a-f6c3-4502-8884-4e14465e4ff5-v1.zip')).toBeNull();
    expect(shareDisplayName('index.share.html')).toBeNull();
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('resolveEntryPage', () => {
  it('prefers index.html, then the first page in directory order', () => {
    const page = (name: string, id: number) =>
      ({ id, name, kind: 'file' as const, contentUrl: null, childrenUrl: null });

    expect(resolveEntryPage([page('about.html', 1), page('index.html', 2)])?.name).toBe('index.html');
    expect(resolveEntryPage([page('index.htm', 3), page('index.html', 4)])?.name).toBe('index.html');
    expect(resolveEntryPage([page('z.html', 5), page('a.html', 6)])?.name).toBe('z.html');
    expect(resolveEntryPage([])).toBeNull();
  });
});

describe('PublicSharePage project viewer', () => {
  it('opens the entry page full-bleed and keeps the sibling pages in the bar', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(descriptor())));

    renderShare();

    const frame = await screen.findByTitle('index.html') as HTMLIFrameElement;
    // The page is served through the share asset base so its relative CSS and
    // scripts resolve inside the shared folder.
    expect(frame.getAttribute('src')).toContain('path=index.html');
    expect(frame.getAttribute('sandbox')).toContain('allow-scripts');

    fireEvent.click(screen.getByLabelText('Switch page'));
    const options = screen.getAllByRole('option');
    // The entry page leads the switcher, then the folder's own order.
    expect(options).toHaveLength(2);
    expect(options[0]?.getAttribute('aria-selected')).toBe('true');

    fireEvent.click(screen.getByRole('option', { name: 'about' }));
    expect((screen.getByTitle('about.html') as HTMLIFrameElement).getAttribute('src')).toContain('path=about.html');

    // The cards are the fallback for a folder with no pages, not a second view
    // beside the page viewer.
    expect(screen.queryByText('styles.css')).toBeNull();
    expect(screen.getByRole('link', { name: 'Download' })).toBeTruthy();
  });

  it('hides the switcher when the project has a single page', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(descriptor({
      items: [
        { id: 2, name: 'index.html', kind: 'file', contentUrl: '/api/public-share/key-1/file?path=index.html', childrenUrl: null },
        { id: 3, name: 'styles.css', kind: 'file', contentUrl: '/api/public-share/key-1/file?path=styles.css', childrenUrl: null },
      ],
    }))));

    renderShare();

    await screen.findByTitle('index.html');
    expect(screen.queryByLabelText('Switch page')).toBeNull();
  });

  it('opens the page switcher from the keyboard', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(descriptor())));

    renderShare();

    await screen.findByTitle('index.html');
    const trigger = screen.getByLabelText('Switch page');
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    expect(screen.getByRole('listbox')).toBeTruthy();

    fireEvent.keyDown(document.activeElement as Element, { key: 'Escape' });
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('names an unnamed single-file share plainly instead of echoing its file name', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(descriptor({
      kind: 'file',
      fileName: 'index.share.html',
      contentUrl: '/api/public-share/key-1/file',
      items: [],
    }))));

    renderShare();

    await screen.findAllByTitle('index.share.html');
    // One page: the bar says "Shared page" and never prints the entry name.
    expect(screen.getByText('Shared page')).toBeTruthy();
    expect(screen.queryByText('index.share')).toBeNull();
  });

  it('shows no download action when the share is preview only', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(descriptor({ previewOnly: true }))));

    renderShare();

    await screen.findByTitle('index.html');
    expect(screen.queryByRole('link', { name: 'Download' })).toBeNull();
  });

  it('renders a single shared HTML file as a page, not a document sheet', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(descriptor({
      kind: 'file',
      fileName: 'landing.html',
      contentUrl: '/api/public-share/key-1/file',
      items: [],
    }))));

    renderShare();

    // The bar carries the same name in a title attribute, so pick the frame.
    const frames = await screen.findAllByTitle('landing.html');
    const frame = frames.find((element) => element.tagName === 'IFRAME') as HTMLIFrameElement;
    expect(frame.getAttribute('src')).toContain('/api/public-share/key-1/file');
    expect(screen.queryByLabelText('Switch page')).toBeNull();
    expect(screen.getByRole('link', { name: 'Download' })).toBeTruthy();
    // The brand header belongs to the old sheet; the page viewer replaces it.
    expect(screen.queryByText('Made by Nexify')).toBeNull();
  });

  it('gates a password share with a readable field and a show toggle', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ error: 'share_needs_password' }, 401)));

    renderShare();

    await screen.findByText('This share is password protected');
    const field = screen.getByLabelText('Password') as HTMLInputElement;
    expect(field.type).toBe('password');

    const submit = screen.getByRole('button', { name: 'Open share' }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);

    fireEvent.change(field, { target: { value: '123' } });
    expect(submit.disabled).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: 'Show password' }));
    expect((screen.getByLabelText('Password') as HTMLInputElement).type).toBe('text');
    fireEvent.click(screen.getByRole('button', { name: 'Hide password' }));
    expect((screen.getByLabelText('Password') as HTMLInputElement).type).toBe('password');
  });

  it('opens a Release ZIP on its entry page', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/archive')) {
        return jsonResponse({
          entries: [
            { path: 'assets/style.css', name: 'style.css', size: 10, mimeType: 'text/css', url: '/api/public-share/key-1/archive/entry/assets/style.css' },
            { path: 'about.html', name: 'about.html', size: 20, mimeType: 'text/html', url: '/api/public-share/key-1/archive/entry/about.html' },
            { path: 'index.html', name: 'index.html', size: 30, mimeType: 'text/html', url: '/api/public-share/key-1/archive/entry/index.html' },
          ],
          entryUrl: '/api/public-share/key-1/archive/entry/index.html',
          truncated: false,
        });
      }
      return jsonResponse(descriptor({
        kind: 'file',
        fileName: 'release-v2.zip',
        contentUrl: '/api/public-share/key-1/file',
        archiveUrl: '/api/public-share/key-1/archive',
        items: [],
      }));
    }));

    renderShare();

    const frames = await screen.findAllByTitle('index.html');
    const frame = frames.find((element) => element.tagName === 'IFRAME') as HTMLIFrameElement;
    expect(frame.getAttribute('src')).toBe('/api/public-share/key-1/archive/entry/index.html');

    fireEvent.click(screen.getByLabelText('Switch page'));
    expect(screen.getAllByRole('option')).toHaveLength(2);
    expect(screen.getByRole('link', { name: 'Download' }).getAttribute('download')).toBe('release-v2.zip');
  });

  it('falls back to the page cards when the project holds no HTML page', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(descriptor({
      items: [
        { id: 5, name: 'deck.pdf', kind: 'file', contentUrl: '/api/public-share/key-1/file?path=deck.pdf', childrenUrl: null },
      ],
    }))));

    renderShare();

    await waitFor(() => expect(screen.getByText('deck.pdf')).toBeTruthy());
    expect(screen.queryByTitle('index.html')).toBeNull();
    expect(screen.getByText('Open page')).toBeTruthy();
  });
});

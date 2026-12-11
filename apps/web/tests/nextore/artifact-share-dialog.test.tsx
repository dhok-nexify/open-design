// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../src/i18n';
import { ArtifactShareDialog } from '../../src/components/nextore/ArtifactShareDialog';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function renderDialog(onClose = vi.fn()) {
  render(
    <I18nProvider initial="en">
      <ArtifactShareDialog projectId="p1" artifactId="a1" onClose={onClose} />
    </I18nProvider>,
  );
  return onClose;
}

describe('ArtifactShareDialog', () => {
  it('creates a NexTore link with the chosen options and shows the URL', async () => {
    const calls: Array<{ url: string; method: string; body: unknown }> = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      const method = String(init?.method ?? 'GET').toUpperCase();
      calls.push({
        url: String(url),
        method,
        body: init?.body ? JSON.parse(String(init.body)) : null,
      });
      // The form reads the existing link before it offers to mint one, so the
      // first call is a describe that reports "nothing shared yet".
      if (method === 'GET') {
        return new Response(JSON.stringify({ shared: false }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({
        url: 'https://share.test/s/abc',
        representation: 'snapshot',
        previewOnly: true,
        pinnedVersion: null,
        expiresAt: null,
        hasPassword: false,
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }));

    renderDialog();
    fireEvent.click(await screen.findByRole('button', { name: 'Create file link' }));

    await waitFor(() => expect(screen.getByDisplayValue('https://share.test/s/abc')).toBeTruthy());
    const created = calls.find((call) => call.method === 'POST');
    expect(created?.url).toBe('/api/nextore/projects/p1/artifacts/a1/share');
    // Product default: a share link allows download, so the module is asked for
    // a preview *and* download link unless the member unchecks it.
    expect(created?.body).toMatchObject({ representation: 'snapshot', previewOnly: false });
  });

  it('tells the user pinned links are unavailable', () => {
    renderDialog();
    expect(screen.getByText(/Pinned single-file links are not supported yet/)).toBeTruthy();
    expect(screen.queryByRole('checkbox', { name: /pin/i })).toBeNull();
  });

  it('closes on Escape and on the close button', () => {
    const onClose = renderDialog();

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: /close/i }));
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('exposes a labelled modal dialog and moves focus inside it', () => {
    const opener = document.createElement('button');
    opener.textContent = 'open';
    document.body.appendChild(opener);
    opener.focus();
    expect(document.activeElement).toBe(opener);

    const onClose = renderDialog();
    const dialog = screen.getByRole('dialog');
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    const labelledBy = dialog.getAttribute('aria-labelledby');
    expect(labelledBy).toBeTruthy();
    expect(document.getElementById(labelledBy!)?.textContent).toBe('Share through NexTore');
    // Focus moves into the dialog when it opens.
    expect(dialog.contains(document.activeElement)).toBe(true);

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    opener.remove();
  });

  it('shows the link as a labelled, read-only field after creation', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      url: 'https://share.test/s/xyz',
      representation: 'snapshot',
      previewOnly: true,
      pinnedVersion: null,
      expiresAt: null,
      hasPassword: false,
    }), { status: 200, headers: { 'content-type': 'application/json' } })));

    renderDialog();
    fireEvent.click(await screen.findByRole('button', { name: 'Create file link' }));

    const field = await screen.findByDisplayValue('https://share.test/s/xyz');
    expect(field.getAttribute('readonly')).not.toBeNull();
    expect(screen.getByText('Share link')).toBeTruthy();
  });
});

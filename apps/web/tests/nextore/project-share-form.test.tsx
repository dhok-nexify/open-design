// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../src/i18n';
import { ProjectShareForm } from '../../src/components/nextore/ProjectShareForm';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function renderForm() {
  render(
    <I18nProvider initial="en">
      <ProjectShareForm projectId="p1" />
    </I18nProvider>,
  );
}

function jsonResponse(body: unknown) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

describe('ProjectShareForm', () => {
  it('renders the create action after the initial read resolves', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ shared: false, url: null }));
    vi.stubGlobal('fetch', fetchMock);

    // Before the read resolves the form renders nothing. Once the state lands it
    // must keep the same hook order; a hook declared after the early return made
    // React throw #310 and took the whole project page down with it.
    renderForm();

    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Create project link' })).toBeTruthy(),
    );
    expect(fetchMock).toHaveBeenCalledWith('/api/nextore/projects/p1/share', {
      headers: { accept: 'application/json' },
    });
  });

  it('shows the link the daemon returns and keeps it after the dialog reopens', async () => {
    const sharedUrl = 'https://designer.test/share?key=abc';
    // The key is host-independent; the form pins the link to this deployment so
    // a recipient never lands on another host first.
    const expectedUrl = window.location.origin + '/share?key=abc';
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ shared: true, url: sharedUrl })));

    renderForm();
    const first = await screen.findByDisplayValue(expectedUrl);
    expect((first as HTMLInputElement).value).toBe(expectedUrl);

    // Reopening mounts a fresh form. The read must render the identical string;
    // a project (folder) link must never fall back to the platform URL, which
    // renders an empty document viewer.
    cleanup();
    renderForm();
    const second = await screen.findByDisplayValue(expectedUrl);
    expect((second as HTMLInputElement).value).toBe(expectedUrl);
  });

  it('renders the created link pinned to this deployment', async () => {
    const sharedUrl = 'https://designer.test/share?key=created';
    const expectedUrl = window.location.origin + '/share?key=created';
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        return jsonResponse({
          url: sharedUrl,
          scope: 'project',
          previewOnly: true,
          expiresAt: null,
          hasPassword: false,
        });
      }
      return jsonResponse({ shared: false, url: null });
    }));

    renderForm();
    fireEvent.click(await screen.findByRole('button', { name: 'Create project link' }));

    const input = await screen.findByDisplayValue(expectedUrl);
    expect((input as HTMLInputElement).value).toBe(expectedUrl);
  });

  it('shares the live project without asking for a packed release', async () => {
    // A project link opens the live pages. Offering a "freeze a ZIP first" step
    // made the action look broken on any project that never published a
    // release, so the form must reach the folder share directly.
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      calls.push((init?.method ?? 'GET') + ' ' + url);
      if (url.endsWith('/share')) return jsonResponse({ shared: false, url: null });
      return new Response('{}', { status: 404, headers: { 'content-type': 'application/json' } });
    }));

    renderForm();

    fireEvent.click(await screen.findByRole('button', { name: 'Create project link' }));
    await waitFor(() => expect(calls).toContain('POST /api/nextore/projects/p1/share'));
    expect(calls.some((call) => call.includes('/releases'))).toBe(false);
    expect(screen.queryByText(/packed release/i)).toBeNull();
  });
});

// @vitest-environment jsdom
//
// The home empty state names ONE cause. A member with DesignerCreateProject who
// stands in a read-only workspace must not be told to ask an administrator for
// a right they already hold, and the page must not repeat the same sentence in
// the workspace bar as well.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

vi.mock('../../src/components/home-hero/PlaceholderCarousel', () => ({
  PlaceholderCarousel: () => null,
}));

import { HomeView } from '../../src/components/HomeView';
import { I18nProvider } from '../../src/i18n';

function stubFetch() {
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith('/api/workspace/context')) return Response.json({ context: null });
    if (url.endsWith('/api/plugins')) return Response.json({ plugins: [] });
    return Response.json({});
  }));
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

function renderBlocked(reason?: 'account' | 'workspace') {
  render(
    <I18nProvider initial="en">
      <HomeView
        projects={[]}
        canCreateProject={false}
        createBlockedReason={reason}
        onSubmit={() => undefined}
        onOpenProject={() => undefined}
      />
    </I18nProvider>,
  );
}

describe('HomeView create-blocked state', () => {
  it('names the workspace restriction once, without the account-level copy', async () => {
    stubFetch();
    renderBlocked('workspace');

    expect(await screen.findByTestId('home-create-blocked')).toBeTruthy();
    expect(screen.getByText("You can't create projects in this workspace")).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Switch workspace' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Browse existing projects' })).toBeTruthy();
    expect(screen.queryByText('Creating projects is not enabled for your account')).toBeNull();
    expect(screen.queryByTestId('home-readonly-notice')).toBeNull();
  });

  it('keeps the account-level copy when the member lacks the right', async () => {
    stubFetch();
    renderBlocked('account');

    expect(await screen.findByTestId('home-readonly-notice')).toBeTruthy();
    expect(screen.getByText('Creating projects is not enabled for your account')).toBeTruthy();
    expect(screen.queryByTestId('home-create-blocked')).toBeNull();
    // The workspace exits belong to the workspace cause only.
    expect(screen.queryByRole('button', { name: 'Switch workspace' })).toBeNull();
  });
});

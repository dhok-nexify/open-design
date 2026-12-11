// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../src/i18n';
import { ProjectPermissionsDialog } from '../../src/nextore/ProjectPermissionsDialog';

const ALL = { manage: true, read: true, edit: true, delete: true, download: true, checkOut: true, createFile: true, createFolder: true };
const EDITOR = { manage: false, read: true, edit: true, delete: false, download: true, checkOut: true, createFile: true, createFolder: true };
const READER = { manage: false, read: true, edit: false, delete: false, download: true, checkOut: false, createFile: false, createFolder: false };
// Read without download matches no role, so the drawer must not relabel it.
const CUSTOM = { manage: false, read: true, edit: false, delete: false, download: false, checkOut: false, createFile: false, createFolder: false };

const snapshot = {
  exists: true,
  canManage: true,
  isInherit: true,
  customized: [
    { recordId: 1, recordType: 'owner', name: 'AdminUser', inherited: false, rights: ALL },
    { recordId: 42, recordType: 'group', name: 'Design Team', inherited: false, rights: READER },
    { recordId: 77, recordType: 'member', name: 'Legacy Reader', inherited: false, rights: CUSTOM },
  ],
  inherited: [
    { recordId: 9, recordType: 'group', name: 'Workspace Editors', inherited: true, rights: EDITOR },
  ],
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function renderDialog() {
  return render(
    <I18nProvider initial="en">
      <ProjectPermissionsDialog projectId="project-1" open onClose={() => {}} />
    </I18nProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('ProjectPermissionsDialog', () => {
  it('shows one role per member or group and names legacy grants Custom', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(snapshot)));

    renderDialog();
    await screen.findByText('Project permissions');

    // The eight-rights matrix is gone: no rights are offered as columns.
    expect(screen.queryByRole('columnheader', { name: 'Manage' })).toBeNull();
    expect(screen.queryByLabelText('Edit — Design Team')).toBeNull();

    expect(screen.getByText('AdminUser')).toBeTruthy();

    // An owner row is fixed: it renders its role as text, not a control.
    const ownerRow = screen.getByText('AdminUser').closest('li') as HTMLElement;
    expect(ownerRow.querySelector('select')).toBeNull();
    expect(within(ownerRow).getByText('Manager')).toBeTruthy();

    const inheritedRow = screen.getByText('Workspace Editors').closest('li') as HTMLElement;
    expect(inheritedRow.querySelector('select')).toBeNull();
    expect(within(inheritedRow).getByText('Editor')).toBeTruthy();

    const groupRole = screen.getByLabelText('Role for Design Team') as HTMLSelectElement;
    expect(groupRole.value).toBe('reader');
    expect(groupRole.disabled).toBe(false);

    const custom = screen.getByLabelText('Role for Legacy Reader') as HTMLSelectElement;
    expect(custom.value).toBe('custom');
    expect(screen.getByText('This grant matches no role. Choose one to keep its access.')).toBeTruthy();
    expect(screen.getByText('Choose a role for the custom rows before saving.')).toBeTruthy();
  });

  it('blocks saving while a legacy grant stays custom, then saves the picked role', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/permissions') && init?.method === 'POST') {
        return jsonResponse({ ok: true });
      }
      return jsonResponse(snapshot);
    });
    vi.stubGlobal('fetch', fetchMock);

    renderDialog();
    await screen.findByText('Project permissions');

    const save = screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);

    fireEvent.change(screen.getByLabelText('Role for Legacy Reader'), { target: { value: 'editor' } });
    expect(screen.queryByText('Choose a role for the custom rows before saving.')).toBeNull();
    expect(save.disabled).toBe(false);

    fireEvent.click(save);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      '/api/projects/project-1/permissions',
      expect.objectContaining({ method: 'POST' }),
    ));
    const postCall = fetchMock.mock.calls.find(([url, init]) =>
      String(url) === '/api/projects/project-1/permissions' && init?.method === 'POST');
    const body = JSON.parse(String(postCall?.[1]?.body));
    expect(body.items).toEqual(expect.arrayContaining([
      { recordType: 'member', recordId: 77, rights: EDITOR },
    ]));
  });

  it('adds a group as Reader and posts the role rights', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/permission-groups')) {
        return jsonResponse({ groups: [{ id: 7, name: 'Content Group', parentId: 0 }] });
      }
      if (url.includes('/permission-members')) {
        return jsonResponse({ members: [] });
      }
      if (url.endsWith('/permissions') && init?.method === 'POST') {
        return jsonResponse({ ok: true });
      }
      return jsonResponse({ ...snapshot, customized: snapshot.customized.filter((row) => row.name !== 'Legacy Reader') });
    });
    vi.stubGlobal('fetch', fetchMock);

    renderDialog();
    await screen.findByText('Project permissions');

    fireEvent.click(screen.getByRole('button', { name: /Group \/ Member/ }));
    await screen.findByText('Add group or member');
    await screen.findByText('Content Group');
    const groupCheckbox = screen.getByLabelText('Content Group') as HTMLInputElement;
    fireEvent.click(groupCheckbox);
    const addButton = screen.getByRole('button', { name: 'Add selected' }) as HTMLButtonElement;
    fireEvent.click(addButton);

    await waitFor(() => expect(screen.getByText('Content Group')).toBeTruthy());
    expect((screen.getByLabelText('Role for Content Group') as HTMLSelectElement).value).toBe('reader');

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      '/api/projects/project-1/permissions',
      expect.objectContaining({ method: 'POST' }),
    ));
    const postCall = fetchMock.mock.calls.find(([url, init]) =>
      String(url) === '/api/projects/project-1/permissions' && init?.method === 'POST');
    const body = JSON.parse(String(postCall?.[1]?.body));
    expect(body.items).toEqual(expect.arrayContaining([
      { recordType: 'group', recordId: 7, rights: READER },
    ]));
  });
});

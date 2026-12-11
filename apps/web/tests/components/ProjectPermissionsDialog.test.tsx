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
    // The platform reports the workspace owner and the project owner separately,
    // which is the duplicate this page has to collapse.
    { recordId: 1, recordType: 'owner', name: 'AdminUser', inherited: true, rights: ALL },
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
  it('lists each person once with a role, and names a legacy grant Custom', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(snapshot)));

    renderDialog();
    await screen.findByText('Project permissions');

    // One list, no second "inherited" table and no rights matrix.
    expect(screen.queryByText('Inherited from workspace')).toBeNull();
    expect(screen.queryByRole('columnheader', { name: 'Manage' })).toBeNull();
    // The same owner arrived twice from the platform and is shown once.
    expect(screen.getAllByText('AdminUser')).toHaveLength(1);

    const ownerRow = screen.getByText('AdminUser').closest('li') as HTMLElement;
    expect(ownerRow.querySelector('select')).toBeNull();
    expect(within(ownerRow).getByText('Manager')).toBeTruthy();

    const workspaceRow = screen.getByText('Workspace Editors').closest('li') as HTMLElement;
    expect(workspaceRow.querySelector('select')).toBeNull();
    expect(within(workspaceRow).getByText('Editor')).toBeTruthy();
    expect(within(workspaceRow).getByText('From workspace')).toBeTruthy();

    const groupRole = screen.getByLabelText('Role for Design Team') as HTMLSelectElement;
    expect(groupRole.value).toBe('reader');

    const custom = screen.getByLabelText('Role for Legacy Reader') as HTMLSelectElement;
    expect(custom.value).toBe('custom');
    expect(screen.getByText('Choose a role for the custom rows before saving.')).toBeTruthy();
  });

  it('drops the bulk child-write switch and explains what inheritance does', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(snapshot)));

    renderDialog();
    await screen.findByText('Project permissions');

    expect(screen.queryByText('Apply to all children')).toBeNull();

    const inherit = screen.getByRole('checkbox', { name: 'Also use workspace permissions' }) as HTMLInputElement;
    expect(inherit.checked).toBe(true);
    expect(screen.getByText(/Everyone who can open this workspace/)).toBeTruthy();

    // Turning inheritance off removes the workspace rows and says what is left.
    fireEvent.click(inherit);
    expect(screen.queryByText('Workspace Editors')).toBeNull();
    expect(screen.getByText('Only the people and groups listed above can open this project.')).toBeTruthy();
  });

  it('shows the role word instead of an id when the platform sends no name', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({
      ...snapshot,
      customized: [{ recordId: 2209, recordType: 'owner', name: '', inherited: false, rights: ALL }],
      inherited: [],
    })));

    renderDialog();
    await screen.findByText('Project permissions');

    expect(screen.queryByText('#2209')).toBeNull();
    const row = screen.getByText('Owner').closest('li') as HTMLElement;
    expect(within(row).getByText('Manager')).toBeTruthy();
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
    expect(body.applyToAllChildren).toBe(false);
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

    fireEvent.click(screen.getByRole('button', { name: /Add people or groups/ }));
    await screen.findByRole('heading', { name: 'Add people or groups' });

    // One search drives both lists: typing a name is the only thing the page asks.
    fireEvent.change(screen.getByLabelText('Search'), { target: { value: 'Content' } });
    await screen.findByText('Content Group');
    fireEvent.click(screen.getByLabelText('Content Group'));

    await screen.findByRole('button', { name: 'Add 1' });
    expect(screen.getByText('1 selected')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Add 1' }));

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

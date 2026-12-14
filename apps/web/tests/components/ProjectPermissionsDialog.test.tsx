// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../src/i18n';
import { ProjectPermissionsDialog } from '../../src/nextore/ProjectPermissionsDialog';

const ALL = { manage: true, read: true, edit: true, delete: true, download: true, checkOut: true, createFile: true, createFolder: true };
const EDITOR = { manage: false, read: true, edit: true, delete: false, download: true, checkOut: true, createFile: true, createFolder: true };
const READER = { manage: false, read: true, edit: false, delete: false, download: false, checkOut: false, createFile: false, createFolder: false };
// Delete without Edit matches no role, so the drawer must not relabel it.
const CUSTOM = { manage: false, read: true, edit: false, delete: true, download: false, checkOut: false, createFile: false, createFolder: false };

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

/** A clean snapshot: no legacy grant, so Save state can be observed on its own. */
const cleanSnapshot = {
  ...snapshot,
  customized: snapshot.customized.filter((row) => row.name !== 'Legacy Reader'),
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

function postBody(fetchMock: ReturnType<typeof vi.fn>) {
  const call = fetchMock.mock.calls.find(([url, init]) =>
    String(url) === '/api/projects/project-1/permissions' && init?.method === 'POST');
  return JSON.parse(String(call?.[1]?.body));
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

    expect(screen.queryByText('Inherited from workspace')).toBeNull();
    expect(screen.getByText('General access')).toBeTruthy();
    expect(screen.getByText('People and groups')).toBeTruthy();
    // The same owner arrived twice from the platform and is shown once.
    expect(screen.getAllByText('AdminUser')).toHaveLength(1);

    const ownerRow = screen.getByText('AdminUser').closest('li') as HTMLElement;
    expect(ownerRow.querySelector('select')).toBeNull();
    expect(within(ownerRow).getByText('Manager')).toBeTruthy();
    expect(within(ownerRow).getByTitle('Owner always has Manager access')).toBeTruthy();

    const workspaceRow = screen.getByText('Workspace Editors').closest('li') as HTMLElement;
    expect(workspaceRow.querySelector('select')).toBeNull();
    expect(within(workspaceRow).getByText('Editor')).toBeTruthy();
    expect(within(workspaceRow).getByText('From workspace')).toBeTruthy();

    const custom = screen.getByLabelText('Role for Legacy Reader') as HTMLSelectElement;
    expect(custom.value).toBe('custom');
    expect(screen.getByText('Choose a role for the custom rows before saving.')).toBeTruthy();

    // Nothing has been edited yet, so there is nothing to write.
    expect(screen.getByText('No changes')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('puts general access on top and explains both states', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(cleanSnapshot)));

    renderDialog();
    await screen.findByText('Project permissions');

    const inherit = screen.getByRole('switch', { name: 'Workspace members' }) as HTMLInputElement;
    expect(inherit.checked).toBe(true);
    expect(screen.getByText('Everyone who can open this workspace can open this project.')).toBeTruthy();

    fireEvent.click(inherit);
    expect(screen.queryByText('Workspace Editors')).toBeNull();
    expect(screen.getByText('Only the people and groups listed below can open this project.')).toBeTruthy();
    expect(screen.getByText('Unsaved changes: 1')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(false);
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

  it('adds people from the same sheet with the role chosen before they join', async () => {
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
      return jsonResponse(cleanSnapshot);
    });
    vi.stubGlobal('fetch', fetchMock);

    renderDialog();
    await screen.findByText('Project permissions');

    // No second dialog: the search sits in the permissions sheet itself.
    fireEvent.change(screen.getByLabelText('Add people or groups by name or email'), {
      target: { value: 'Content' },
    });
    await screen.findByLabelText('Content Group');

    // The match is marked, but inside one inline run: the name must not be
    // split into flex items by the surrounding layout.
    const marked = await screen.findByText('Content');
    expect(marked.tagName).toBe('MARK');
    expect(marked.parentElement?.textContent).toBe('Content Group');
    fireEvent.click(screen.getByLabelText('Content Group'));

    // Choose the role first, then add: one decision instead of a follow-up edit.
    fireEvent.change(screen.getByLabelText('as'), { target: { value: 'manager' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));

    await waitFor(() => expect(screen.getByText('Content Group')).toBeTruthy());
    expect((screen.getByLabelText('Role for Content Group') as HTMLSelectElement).value).toBe('manager');
    expect(screen.getByText('New')).toBeTruthy();
    expect(screen.getByText('Unsaved changes: 1')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      '/api/projects/project-1/permissions',
      expect.objectContaining({ method: 'POST' }),
    ));
    const body = postBody(fetchMock);
    expect(body.applyToAllChildren).toBe(false);
    expect(body.items).toEqual(expect.arrayContaining([
      { recordType: 'group', recordId: 7, rights: ALL },
    ]));
  });

  it('marks people who already have access instead of offering them again', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/permission-groups')) {
        return jsonResponse({
          groups: [
            { id: 42, name: 'Design Team', parentId: 0 },
            { id: 8, name: 'Other Group', parentId: 0 },
          ],
        });
      }
      if (url.includes('/permission-members')) return jsonResponse({ members: [] });
      return jsonResponse(cleanSnapshot);
    }));

    renderDialog();
    await screen.findByText('Project permissions');

    fireEvent.change(screen.getByLabelText('Add people or groups by name or email'), {
      target: { value: 'Group' },
    });
    await screen.findByLabelText('Other Group');

    const tree = screen.getByRole('tree');
    const added = within(tree).getByLabelText(/Design Team/) as HTMLInputElement;
    expect(added.disabled).toBe(true);
    expect(screen.getByText('· already added')).toBeTruthy();

    const other = within(tree).getByLabelText(/Other Group/) as HTMLInputElement;
    expect(other.disabled).toBe(false);
  });

  it('unblocks saving once a legacy grant is given a role', async () => {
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
    expect(screen.getByText('Changed')).toBeTruthy();

    fireEvent.click(save);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      '/api/projects/project-1/permissions',
      expect.objectContaining({ method: 'POST' }),
    ));
    const body = postBody(fetchMock);
    expect(body.applyToAllChildren).toBe(false);
    expect(body.items).toEqual(expect.arrayContaining([
      { recordType: 'member', recordId: 77, rights: EDITOR },
    ]));
  });

  it('lets someone browse groups without typing anything', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/permission-groups')) {
        return jsonResponse({ groups: [{ id: 7, name: 'Design', parentId: 0 }] });
      }
      if (url.includes('/permission-members')) return jsonResponse({ members: [] });
      return jsonResponse(cleanSnapshot);
    }));

    renderDialog();
    await screen.findByText('Project permissions');

    // Focus alone opens the panel: nobody should have to guess a group name.
    fireEvent.focus(screen.getByLabelText('Add people or groups by name or email'));
    await screen.findByLabelText('Design');

    expect(screen.getByText('Type a name or email to search members.')).toBeTruthy();
    expect(screen.getByRole('tree')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Add' })).toBeTruthy();
  });

  it('says that a group grant covers its sub-groups', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/permission-groups')) {
        return jsonResponse({ groups: [{ id: 7, name: 'Design', parentId: 0 }] });
      }
      if (url.includes('/permission-members')) return jsonResponse({ members: [] });
      return jsonResponse(cleanSnapshot);
    }));

    renderDialog();
    await screen.findByText('Project permissions');
    fireEvent.change(screen.getByLabelText('Add people or groups by name or email'), {
      target: { value: 'Design' },
    });
    await screen.findByLabelText('Design');

    expect(screen.getByText('Adding a group also gives the members of every group nested inside it access.')).toBeTruthy();
  });

  it('says so when the directory only returned part of the matches', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/permission-groups')) {
        return jsonResponse({
          groups: [{ id: 7, name: 'Design', parentId: 0 }],
          truncated: true,
        });
      }
      if (url.includes('/permission-members')) {
        // The member endpoint stops at 50 without a flag, so a full page is the signal.
        return jsonResponse({
          members: Array.from({ length: 50 }, (_, index) => ({
            id: 100 + index,
            login: 'user' + index,
            fullName: 'User ' + index,
            email: 'user' + index + '@example.test',
          })),
        });
      }
      return jsonResponse(cleanSnapshot);
    }));

    renderDialog();
    await screen.findByText('Project permissions');
    fireEvent.change(screen.getByLabelText('Add people or groups by name or email'), {
      target: { value: 'Design' },
    });
    await screen.findByLabelText('Design');

    expect(await screen.findByText('Only the first 500 matches are shown. Type more to narrow the list.')).toBeTruthy();
    expect(await screen.findByText('Only the first 50 matches are shown. Type more to narrow the list.')).toBeTruthy();
  });

  it('lets a removal be undone before saving', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(cleanSnapshot)));

    renderDialog();
    await screen.findByText('Project permissions');

    fireEvent.click(screen.getByRole('button', { name: 'Remove Design Team' }));
    expect(screen.queryByText('Design Team')).toBeNull();
    expect(screen.getByText('Removed Design Team')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(screen.getByText('Design Team')).toBeTruthy();
    expect(screen.getByText('No changes')).toBeTruthy();
  });

  it('asks before throwing away unsaved changes, inside the sheet', async () => {
    const onClose = vi.fn();
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(cleanSnapshot)));
    const confirmSpy = vi.spyOn(window, 'confirm');

    render(
      <I18nProvider initial="en">
        <ProjectPermissionsDialog projectId="project-1" open onClose={onClose} />
      </I18nProvider>,
    );
    await screen.findByText('Project permissions');

    // A change is what makes closing worth a question.
    fireEvent.click(screen.getByRole('switch', { name: 'Workspace members' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByText('Discard your unsaved changes?')).toBeTruthy();
    expect(confirmSpy).not.toHaveBeenCalled();
    // Focus lands on the answer that keeps the edits.
    const keep = screen.getByRole('button', { name: 'Keep editing' });
    expect(document.activeElement).toBe(keep);

    fireEvent.click(keep);
    expect(screen.queryByText('Discard your unsaved changes?')).toBeNull();
    expect(screen.getByText('Unsaved changes: 1')).toBeTruthy();
    // The control the question replaced takes focus back.
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Cancel' }));

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(screen.getByRole('button', { name: 'Discard changes' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('reads the platform reader group as Reader and shows one unnamed owner', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({
      exists: true,
      canManage: true,
      isInherit: true,
      customized: [{ recordId: 2209, recordType: 'owner', name: '', inherited: false, rights: ALL }],
      inherited: [
        { recordId: 1, recordType: 'owner', name: '', inherited: true, rights: ALL },
        { recordId: 1198, recordType: 'group', name: 'NexTore Design Readers', inherited: true, rights: READER },
      ],
    })));

    renderDialog();
    await screen.findByText('Project permissions');

    // Two id-only owner rows are one line to a reader of this list.
    expect(screen.getAllByText('Owner')).toHaveLength(1);
    const readers = screen.getByText('NexTore Design Readers').closest('li') as HTMLElement;
    expect(within(readers).getByText('Reader')).toBeTruthy();
    expect(within(readers).queryByText('Custom')).toBeNull();
  });
});

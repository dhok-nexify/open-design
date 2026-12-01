// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/nextore/groups', () => ({
  fetchNextoreGroups: async () => ({
    groups: [
      { id: 1194, name: 'NexTore Design' },
      { id: 1196, name: 'NexTore Design Editors' },
    ],
    truncated: false,
  }),
}));

vi.mock('../../src/nextore/listing-store', () => ({
  refreshNextoreProjectListing: async () => undefined,
}));

import { I18nProvider } from '../../src/i18n';
import { NextoreTeamWorkspaceDialog } from '../../src/nextore/TeamWorkspaceDialog';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function renderDialog() {
  render(
    <I18nProvider initial="en">
      <NextoreTeamWorkspaceDialog
        groups={[{ id: 1194, name: 'NexTore Design' }]}
        onClose={() => undefined}
        onCreated={() => undefined}
      />
    </I18nProvider>,
  );
}

async function tick(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe('NextoreTeamWorkspaceDialog creator guard', () => {
  it('blocks creation when none of the selected groups contains the creator', async () => {
    renderDialog();
    await tick();

    const nameInput = await screen.findByPlaceholderText('e.g. Content Team');
    fireEvent.change(nameInput, { target: { value: 'QA Team' } });

    const foreign = await screen.findByLabelText('NexTore Design Editors');
    fireEvent.click(foreign);
    const notice = await screen.findByText('You are not in any selected group');
    // The notice must not live inside the scrolling group list: with a long
    // directory it would sit past the fold while Create stays disabled.
    expect(notice.closest('ul')).toBeNull();

    const submit = screen.getByRole('button', { name: 'Create workspace' }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    expect(submit.getAttribute('aria-describedby')).toBe('nextore-team-creator-notice');
  });

  it('offers a one-click join for the creator groups and unblocks creation', async () => {
    renderDialog();
    await tick();

    const nameInput = await screen.findByPlaceholderText('e.g. Content Team');
    fireEvent.change(nameInput, { target: { value: 'QA Team' } });

    const foreign = await screen.findByLabelText('NexTore Design Editors');
    fireEvent.click(foreign);
    await waitFor(() => expect(screen.getByText('You are not in any selected group')).toBeTruthy());

    fireEvent.click(screen.getByRole('button', { name: 'Add NexTore Design' }));

    await waitFor(() => expect(screen.queryByText('You are not in any selected group')).toBeNull());
    const submit = screen.getByRole('button', { name: 'Create workspace' }) as HTMLButtonElement;
    expect(submit.disabled).toBe(false);
    expect((screen.getByLabelText('NexTore Design') as HTMLInputElement).checked).toBe(true);
  });
});

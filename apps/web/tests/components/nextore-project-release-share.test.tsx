// @vitest-environment jsdom

/**
 * "Share whole project" must open the single-file share dialog for the
 * project's stable Release ZIP, not the old folder link. A folder link follows
 * the live folder, so its bytes change under the recipients on every
 * generation; the release ZIP is frozen.
 */
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const releases = vi.fn();
const ensure = vi.fn();
const prepare = vi.fn();

vi.mock('../../src/nextore/artifact-client', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../src/nextore/artifact-client')>();
  return {
    ...original,
    fetchProjectReleases: (...args: unknown[]) => releases(...args),
    ensureProjectRelease: (...args: unknown[]) => ensure(...args),
    prepareReleaseShare: (...args: unknown[]) => prepare(...args),
    describeArtifactShare: async () => null,
  };
});

import { I18nProvider } from '../../src/i18n';
import { ProjectReleaseShareDialog } from '../../src/components/nextore/ProjectReleaseShareDialog';
import type { ProjectRelease } from '../../src/nextore/artifact-client';

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function release(version: number, status: ProjectRelease['status']): ProjectRelease {
  return {
    releaseId: 'rel-v' + String(version),
    version,
    status,
    files: [
      { relativePath: 'index.html', artifactId: 'a1', mimeType: 'text/html', contentHash: 'h1' },
      { relativePath: 'assets/app.css', artifactId: 'a2', mimeType: 'text/css', contentHash: 'h2' },
      { relativePath: 'assets/app.js', artifactId: 'a3', mimeType: 'text/javascript', contentHash: 'h3' },
    ],
    createdAt: 0,
  };
}

function renderDialog() {
  return render(
    <I18nProvider initial="en">
      <ProjectReleaseShareDialog projectId="project-1" onClose={() => undefined} />
    </I18nProvider>,
  );
}

describe('ProjectReleaseShareDialog', () => {
  it('shares the newest packed release through the single-file share form', async () => {
    releases.mockResolvedValue([release(1, 'ready'), release(3, 'partial'), release(2, 'ready')]);
    prepare.mockResolvedValue({ artifactId: 'release:rel-v2', representation: 'source' });

    renderDialog();

    await waitFor(() => expect(prepare).toHaveBeenCalledWith('project-1', 'rel-v2'));
    expect(await screen.findByText('Sharing v2 · 3 files as a fixed ZIP.')).toBeTruthy();

    // The release ZIP has exactly one representation, so the dialog shows the
    // value instead of a select; only the expiry stays a control.
    expect(screen.getAllByRole('combobox')).toHaveLength(1);
    expect(screen.queryByRole('option', { name: 'Page snapshot' })).toBeNull();
    expect(screen.queryByText(/Pinned links are not supported/)).toBeNull();
  });

  it('backfills a legacy project release before opening the share form', async () => {
    releases.mockResolvedValue([]);
    ensure.mockResolvedValue(release(4, 'ready'));
    prepare.mockResolvedValue({ artifactId: 'release:rel-v4', representation: 'source' });

    renderDialog();

    await waitFor(() => expect(ensure).toHaveBeenCalledWith('project-1'));
    await waitFor(() => expect(prepare).toHaveBeenCalledWith('project-1', 'rel-v4'));
    expect(await screen.findByText('Sharing v4 · 3 files as a fixed ZIP.')).toBeTruthy();
  });

  it('reports a preparation failure instead of showing an empty form', async () => {
    releases.mockResolvedValue([release(1, 'ready')]);
    prepare.mockRejectedValue(new Error('release_zip_missing'));

    renderDialog();

    expect(await screen.findByText(/Could not prepare the stable release/)).toBeTruthy();
    expect(screen.getByText('(release_zip_missing)')).toBeTruthy();
    expect(screen.queryAllByRole('combobox')).toHaveLength(0);
  });
});

// @vitest-environment jsdom
/**
 * The artifact dialog is bound to one file, so its heading has to name that
 * file. A project with several pages otherwise shows the same dialog for every
 * row and nobody can tell which page a link belongs to.
 */
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../src/i18n';
import { NextoreArtifactDialog } from '../../src/components/nextore/NextoreArtifactDialog';
import { fetchProjectArtifacts } from '../../src/nextore/artifact-client';

const state = vi.hoisted(() => ({ records: [] as unknown[] }));

vi.mock('../../src/nextore/artifact-client', () => ({
  fetchProjectArtifacts: vi.fn(async () => state.records),
  fetchProjectReleases: vi.fn(async () => []),
  primaryArtifact: (rows: unknown[]) => rows[0] ?? null,
  artifactDownloadUrl: () => '',
  releaseDownloadUrl: () => '',
  describeArtifactError: () => '',
  describeArtifactShare: vi.fn(async () => ({})),
  shareArtifact: vi.fn(async () => ({})),
  revokeArtifactShare: vi.fn(async () => undefined),
  retryArtifact: vi.fn(async () => undefined),
  renderSnapshot: vi.fn(async () => undefined),
  waitForSnapshot: vi.fn(async () => undefined),
  subscribeArtifactEvents: () => () => {},
  prepareReleaseShare: vi.fn(async () => ({ artifactId: 'release:x', representation: 'source' })),
  ensureProjectRelease: vi.fn(async () => null),
}));

afterEach(() => cleanup());

function renderDialog(artifactId?: string, onClose: () => void = () => {}) {
  render(
    <I18nProvider initial="en">
      <NextoreArtifactDialog projectId="p1" {...(artifactId ? { artifactId } : {})} onClose={onClose} />
    </I18nProvider>,
  );
}

describe('NextoreArtifactDialog heading', () => {
  it('names the file it is bound to', async () => {
    renderDialog('equity-report.html');
    expect(await screen.findByText('equity-report.html')).toBeTruthy();
    expect(screen.getByRole('dialog').getAttribute('aria-labelledby')).toBe(
      'nextore-project-artifact-title nextore-project-artifact-file',
    );
  });

  it('stays unnamed for the project-level legacy entry', () => {
    renderDialog();
    expect(screen.queryByText('equity-report.html')).toBeNull();
    expect(screen.getByRole('dialog').getAttribute('aria-labelledby')).toBe(
      'nextore-project-artifact-title',
    );
  });

  it('finds the file by the path the share entry names', async () => {
    // The share entry passes a file name; a record can be keyed by a run id or a
    // composite export id. Matching only the artifact id left `primary` null and
    // the dialog closed itself, so the button looked dead.
    state.records = [{
      projectId: 'p1',
      artifactId: 'run-abc123',
      representation: 'source',
      relativePath: 'pricing-page.html',
      treeObjectId: 1,
      currentVersion: 2,
      contentHash: 'h',
      status: 'published',
      publishedAt: 1,
      updatedAt: 1,
      orphanedAt: null,
      lastError: null,
    }];
    const onClose = vi.fn();
    renderDialog('pricing-page.html', onClose);

    expect(await screen.findByText('pricing-page.html')).toBeTruthy();
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
    state.records = [];
  });

  it('offers a retry when the artifact status read fails', async () => {
    vi.mocked(fetchProjectArtifacts).mockRejectedValueOnce(new Error('module unavailable'));
    renderDialog('index.html');

    expect(await screen.findByText('Status unavailable')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
  });
});

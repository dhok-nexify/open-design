// @vitest-environment jsdom

import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProjectFile } from '../../src/types';

const previewPlan = {
  url: '/api/projects/project-1/preview/scope-1/index.html',
  file: 'index.html',
  csp: "connect-src 'none'",
  iframeSandbox: 'allow-scripts',
  opaqueOrigin: true as const,
  expiresAt: Date.now() + 5 * 60_000,
  transport: 'url-load' as const,
  reportUrl: '/api/projects/project-1/preview-report/scope-1/index.html',
  baseHref: '/api/projects/project-1/preview/scope-1/',
};

vi.mock('../../src/providers/registry', async () => {
  const actual = await vi.importActual<typeof import('../../src/providers/registry')>(
    '../../src/providers/registry',
  );
  return {
    ...actual,
    fetchProjectPreviewPlan: vi.fn(async () => previewPlan),
    fetchProjectPreviewReferenceReport: vi.fn(async () => ({
      entryFile: 'index.html',
      references: [],
      external: ['https://cdn.example/app.js'],
      dynamic: ['/data/${name}.json'],
      missing: [{
        raw: 'assets/missing.png',
        ownerFile: 'index.html',
        context: 'html' as const,
        kind: 'missing' as const,
        projectPath: 'assets/missing.png',
      }],
      invalid: [],
      warnings: [],
      recommendedTransport: 'inline' as const,
      multiPage: false,
    })),
  };
});

import { FileViewer } from '../../src/components/FileViewer';

function file(): ProjectFile {
  return {
    name: 'index.html',
    path: 'index.html',
    type: 'file',
    size: 100,
    mtime: 1710000000,
    kind: 'html',
    mime: 'text/html',
    artifactManifest: {
      version: 1,
      kind: 'html',
      title: 'Page',
      entry: 'index.html',
      renderer: 'html',
      exports: ['html'],
    },
  };
}

afterEach(() => cleanup());

describe('FileViewer preview plan', () => {
  it('uses the normalized preview document URL for URL-load', async () => {
    render(
      <FileViewer
        projectId="project-1"
        projectKind="prototype"
        file={file()}
        liveHtml="<html><body><main>Plan</main></body></html>"
      />,
    );

    const frame = await screen.findByTestId('artifact-preview-frame');
    await waitFor(() => {
      expect(frame.getAttribute('src')).toContain('/api/projects/project-1/preview/scope-1/index.html');
    });
    const warning = await screen.findByTitle(/assets\/missing\.png/);
    expect(warning.textContent).toContain('1');
    expect(warning.getAttribute('data-od-reference-missing')).toBe('1');

    const note = await screen.findByRole('note');
    expect(note.getAttribute('data-od-reference-external')).toBe('1');
    expect(note.getAttribute('data-od-reference-dynamic')).toBe('1');
    expect(note.textContent).toContain('2');
  });
});

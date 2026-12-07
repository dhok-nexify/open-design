// @vitest-environment jsdom

import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProjectFile } from '../../src/types';
import { __resetPreviewIsolationCache } from '../../src/runtime/powered-preview';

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
      external: [],
      dynamic: [],
      missing: [],
      invalid: [],
      warnings: [],
      recommendedTransport: 'powered' as const,
      multiPage: false,
      requiresPoweredPreview: true,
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

afterEach(() => {
  cleanup();
  __resetPreviewIsolationCache();
  vi.unstubAllGlobals();
});

describe('FileViewer report-powered transport', () => {
  it('uses the isolated powered document when the daemon report requires it', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/preview/isolation')) {
        return new Response(JSON.stringify({
          supported: true,
          projectOrigins: true,
          baseOrigin: 'http://127.0.0.1:17456',
          pathPrefix: 'powered',
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response(JSON.stringify({ deployments: [] }), { status: 200 });
    }));

    render(
      <FileViewer
        projectId="project-1"
        projectKind="prototype"
        file={file()}
        liveHtml="<html><body>plain</body></html>"
      />,
    );

    await waitFor(() => {
      const frame = screen.getByTestId('artifact-preview-frame') as HTMLIFrameElement;
      expect(frame.getAttribute('src')).toMatch(
        /^http:\/\/od-[0-9a-f]+\.localhost:17456\/api\/projects\/project-1\/powered\/index\.html/,
      );
    });
  });
});

// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FileViewer } from '../../src/components/FileViewer';
import type { PreviewComment, ProjectFile } from '../../src/types';

const file: ProjectFile = {
  name: 'index.html', path: 'index.html', type: 'file', size: 100, mtime: 1,
  kind: 'html', mime: 'text/html',
};

function comment(id: string): PreviewComment {
  return {
    id, projectId: 'p', conversationId: 'c', filePath: file.name,
    elementId: `pin-${id}`, selector: `[data-od-id="${id}"]`, label: id, text: '', htmlHint: '',
    position: { x: 0, y: 0, width: 10, height: 10 }, note: `note-${id}`,
    status: 'open', createdAt: 1, updatedAt: 1,
  };
}

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ deployments: [] })));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('comment count badge', () => {
  it('increments when a saved comment arrives through the previewComments prop', () => {
    const view = render(
      <FileViewer projectId="p" projectKind="prototype" file={file}
        liveHtml="<html><body>Hello</body></html>" previewComments={[]} />,
    );
    expect(screen.getByTestId('comment-panel-toggle')).toHaveTextContent('0');

    view.rerender(
      <FileViewer projectId="p" projectKind="prototype" file={file}
        liveHtml="<html><body>Hello</body></html>" previewComments={[comment('saved')]} />,
    );
    expect(screen.getByTestId('comment-panel-toggle')).toHaveTextContent('1');
  });
});

// @vitest-environment jsdom
/**
 * NexTore edition: the sandboxed preview of a standalone bundle has to be able
 * to `fetch` the artifact's own inlined `data:`/`blob:` bytes. The strict
 * `connect-src 'none'` policy blocked them, so a bundled page that reads an
 * embedded data file silently failed even though every byte was present.
 *
 * The edition module is mocked (not stubbed through env) for the same reason as
 * the other NexTore tests: `vi.mock` is hoisted before any setup file can read
 * the real edition.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/nextore/features', () => ({
  NEXTORE_WEB_EDITION: 'nextore',
  isFeatureEnabled: () => false,
}));

import { openBundledSandboxedPreviewInNewTab } from '../src/runtime/exports';

describe('bundled preview CSP', () => {
  let capturedBlob: Blob | undefined;
  let mockWin: { opener: unknown; location: { href: string } };

  beforeEach(() => {
    capturedBlob = undefined;
    mockWin = { opener: {}, location: { href: '' } };
    vi.stubGlobal('URL', {
      createObjectURL: (blob: Blob) => {
        capturedBlob = blob;
        return 'blob:test';
      },
      revokeObjectURL: vi.fn(),
    });
    vi.stubGlobal('window', {
      location: { href: 'https://open-design.test/file', origin: 'https://open-design.test' },
      open: () => mockWin,
      addEventListener: () => {},
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('lets the bundle read its embedded data while the network stays blocked', async () => {
    openBundledSandboxedPreviewInNewTab(
      async () => '<!doctype html><html><head></head><body><script>fetch("data:text/plain,x")</script></body></html>',
      'Bundled preview',
    );

    await vi.waitFor(() => expect(mockWin.location.href).toBe('blob:test'));
    const wrapper = await capturedBlob!.text();
    expect(wrapper).toContain('content=&quot;connect-src data: blob:&quot;');
    expect(wrapper).not.toContain("connect-src 'none'");
    expect(wrapper).not.toContain("connect-src 'self' data: blob:");
    // Isolation is unchanged: the iframe still has no same-origin access.
    expect(wrapper).toContain('sandbox="allow-scripts"');
    expect(wrapper).not.toContain('allow-same-origin');
  });
});

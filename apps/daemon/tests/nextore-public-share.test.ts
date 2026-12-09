import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import JSZip from 'jszip';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { NextoreClientError, type NextoreArtifactClient } from '../src/nextore/client.js';
import { registerNextorePublicShareRoutes } from '../src/nextore/public-share-routes.js';

function clientStub(handlers: {
  describePublicShare?: (key: string, sharePassword?: string) => Promise<unknown>;
  fetchPublicShareContent?: (key: string, sharePassword?: string) => Promise<Response>;
  describePublicShareItem?: (key: string, itemId: number, sharePassword?: string) => Promise<unknown>;
  fetchPublicShareItemContent?: (key: string, itemId: number, sharePassword?: string) => Promise<Response>;
}): NextoreArtifactClient {
  return {
    describePublicShare: vi.fn(handlers.describePublicShare ?? (async () => ({
      fileName: 'blog-post.pdf',
      previewOnly: true,
      expiresAt: '2026-12-01T02:37:00.927',
    }))),
    fetchPublicShareContent: vi.fn(handlers.fetchPublicShareContent ?? (async () =>
      new Response('pdf-bytes', { status: 200, headers: { 'content-type': 'application/pdf' } }))),
    describePublicShareItem: vi.fn(handlers.describePublicShareItem ?? (async () => ({ kind: 'file', fileName: 'x', previewOnly: true, expiresAt: null, items: [] }))),
    fetchPublicShareItemContent: vi.fn(handlers.fetchPublicShareItemContent ?? (async () =>
      new Response('item-bytes', { status: 200, headers: { 'content-type': 'text/html' } }))),
    publicShareFallbackUrl: (key: string) => 'https://v4.nexify.hk/PublicShare?key=' + key,
  } as unknown as NextoreArtifactClient;
}

let server: Server | null = null;

afterEach(async () => {
  if (!server) return;
  await new Promise<void>((resolve) => server!.close(() => resolve()));
  server = null;
});

async function startApp(client: NextoreArtifactClient): Promise<string> {
  const app = express();
  registerNextorePublicShareRoutes(app, { client, edition: 'nextore' });
  server = createServer(app);
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', () => resolve()));
  const { port } = server.address() as AddressInfo;
  return 'http://127.0.0.1:' + port;
}

describe('public share routes', () => {
  it('returns the descriptor with a same-origin content url', async () => {
    const base = await startApp(clientStub({}));
    const response = await fetch(base + '/api/public-share/key-1');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      kind: 'file',
      fileName: 'blog-post.pdf',
      previewOnly: true,
      expiresAt: '2026-12-01T02:37:00.927',
      contentUrl: '/api/public-share/key-1/content',
      items: [],
    });
  });

  it('maps a folder share to its child pages', async () => {
    const base = await startApp(clientStub({
      describePublicShare: async () => ({
        kind: 'folder',
        fileName: 'Project One',
        previewOnly: true,
        expiresAt: null,
        items: [
          { id: 11, name: 'index.html' },
          { id: 12, name: 'blog-post.pdf' },
        ],
      }),
    }));
    const response = await fetch(base + '/api/public-share/key-folder');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      kind: 'folder',
      fileName: 'Project One',
      previewOnly: true,
      expiresAt: null,
      contentUrl: null,
      items: [
        {
          id: 11,
          name: 'index.html',
          kind: 'file',
          contentUrl: '/api/public-share/key-folder/item/11/content',
          childrenUrl: null,
        },
        {
          id: 12,
          name: 'blog-post.pdf',
          kind: 'file',
          contentUrl: '/api/public-share/key-folder/item/12/content',
          childrenUrl: null,
        },
      ],
    });
  });

  it('exposes a subfolder as a navigable item', async () => {
    const base = await startApp(clientStub({
      describePublicShare: async () => ({
        kind: 'folder',
        fileName: 'Project One',
        previewOnly: true,
        expiresAt: null,
        items: [{ id: 20, name: 'chapters', kind: 'folder' }],
      }),
    }));
    const response = await fetch(base + '/api/public-share/key-folder');
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      items: [
        {
          id: 20,
          name: 'chapters',
          kind: 'folder',
          contentUrl: null,
          childrenUrl: '/api/public-share/key-folder/item/20',
        },
      ],
    });
  });

  it('describes one node inside a shared folder', async () => {
    const client = clientStub({
      describePublicShareItem: async () => ({
        kind: 'folder',
        fileName: 'chapters',
        previewOnly: true,
        expiresAt: null,
        items: [{ id: 21, name: 'intro.html', kind: 'file' }],
      }),
    });
    const base = await startApp(client);
    const response = await fetch(base + '/api/public-share/key-folder/item/20');
    expect(response.status).toBe(200);
    // The third argument carries the unlock token's password, undefined when the
    // share is open; the route always passes it through.
    expect(client.describePublicShareItem).toHaveBeenCalledWith('key-folder', 20, undefined);
    expect(await response.json()).toMatchObject({
      kind: 'folder',
      fileName: 'chapters',
      items: [{ id: 21, name: 'intro.html', kind: 'file' }],
    });
  });

  it('streams one child of a folder share', async () => {
    const client = clientStub({});
    const base = await startApp(client);
    const response = await fetch(base + '/api/public-share/key-folder/item/12/content');
    expect(response.status).toBe(200);
    expect(client.fetchPublicShareItemContent).toHaveBeenCalledWith('key-folder', 12, undefined);
  });

  it('serves a folder HTML with a shared base and the opaque-origin storage shim', async () => {
    const client = clientStub({
      fetchPublicShareItemContent: async () => new Response(
        '<!doctype html><html><head><link rel="stylesheet" href="assets/site.css"></head><body>Shared</body></html>',
        { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } },
      ),
    });
    const base = await startApp(client);
    const response = await fetch(base + '/api/public-share/key-folder/item/11/content?path=index.html');
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain('<base href="/api/public-share/key-folder/asset/">');
    expect(html).toContain('data-od-sandbox-shim');
    expect(html).toContain('Shared');
  });

  it('rebases root-relative assets in a shared folder document and stylesheet', async () => {
    const client = clientStub({
      describePublicShare: async () => ({
        kind: 'folder',
        fileName: 'Project One',
        previewOnly: true,
        expiresAt: null,
        items: [
          { id: 11, name: 'index.html', kind: 'file' },
          { id: 20, name: 'assets', kind: 'folder' },
        ],
      }),
      describePublicShareItem: async (_key, itemId) => itemId === 20
        ? {
            kind: 'folder',
            fileName: 'assets',
            previewOnly: true,
            expiresAt: null,
            items: [{ id: 21, name: 'site.css', kind: 'file' }],
          }
        : { kind: 'file', fileName: 'x', previewOnly: true, expiresAt: null, items: [] },
      fetchPublicShareItemContent: async (_key, itemId) => itemId === 21
        ? new Response(
            'body{background:url(/images/hero.png)} @import "/assets/theme.css";',
            { status: 200, headers: { 'content-type': 'text/css; charset=utf-8' } },
          )
        : new Response(
            '<!doctype html><html><head><base href="/"><link rel="stylesheet" href="/assets/site.css">'
            + '<style>.x{background:url("/images/hero.png")}</style></head>'
            + '<body><img src="/images/hero.png"><div style="background:url(/images/hero.png)"></div>'
            + '<svg><use href="/icons.svg#star"></use><use xlink:href="/icons.svg#bell"></use>'
            + '<image href="/images/hero.png"></image></svg></body></html>',
            { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } },
          ),
    });
    const base = await startApp(client);

    const response = await fetch(base + '/api/public-share/key-folder/item/11/content?path=index.html');
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain('<base href="/api/public-share/key-folder/asset/">');
    expect(html.match(/<base\b/giu)).toHaveLength(1);
    expect(html).toContain('href="assets/site.css"');
    expect(html).toContain('src="images/hero.png"');
    expect(html).toContain('url(images/hero.png)');
    // SVG sprite references are assets too, in both attribute spellings.
    expect(html).toContain('<use href="icons.svg#star">');
    expect(html).toContain('<use xlink:href="icons.svg#bell">');
    expect(html).toContain('<image href="images/hero.png">');

    const css = await fetch(base + '/api/public-share/key-folder/asset/assets/site.css');
    expect(css.status).toBe(200);
    const cssBody = await css.text();
    expect(cssBody).toContain('url(../images/hero.png)');
    expect(cssBody).toContain('@import "theme.css"');
  });

  it('rebases root-relative JavaScript URLs inside a shared folder asset', async () => {
    const client = clientStub({
      describePublicShare: async () => ({
        kind: 'folder',
        fileName: 'Project One',
        previewOnly: true,
        expiresAt: null,
        items: [{ id: 11, name: 'assets', kind: 'folder' }],
      }),
      describePublicShareItem: async (_key, itemId) => itemId === 11
        ? {
            kind: 'folder',
            fileName: 'assets',
            previewOnly: true,
            expiresAt: null,
            items: [{ id: 21, name: 'app.js', kind: 'file' }],
          }
        : { kind: 'file', fileName: 'x', previewOnly: true, expiresAt: null, items: [] },
      fetchPublicShareItemContent: async (_key, itemId) => itemId === 21
        ? new Response('fetch("/data.json");', {
            status: 200,
            headers: { 'content-type': 'text/javascript; charset=utf-8' },
          })
        : new Response('', { status: 404 }),
    });
    const base = await startApp(client);

    const asset = await fetch(base + '/api/public-share/key-folder/asset/assets/app.js');
    expect(asset.status).toBe(200);
    expect(await asset.text()).toContain('/api/public-share/key-folder/asset/data.json');
  });

  it('rebases page navigation inside a shared folder document', async () => {
    const client = clientStub({
      describePublicShare: async () => ({
        kind: 'folder',
        fileName: 'Project One',
        previewOnly: true,
        expiresAt: null,
        items: [
          { id: 11, name: 'pages', kind: 'folder' },
          { id: 12, name: 'pricing.html', kind: 'file' },
          { id: 13, name: 'docs', kind: 'folder' },
        ],
      }),
      describePublicShareItem: async () => ({ kind: 'file', fileName: 'x', previewOnly: true, expiresAt: null, items: [] }),
      fetchPublicShareItemContent: async () => new Response(
        '<!doctype html><html><head><base href="/"></head><body>'
        + '<a href="/pricing.html">Pricing</a>'
        + '<a href="/docs/?ref=nav#top">Docs</a>'
        + '<a href="#section">Jump</a>'
        + '<a href="https://example.com/x">External</a>'
        + '<a href="/api/projects/p1/files">API</a>'
        + '<map><area href="/pricing.html" alt="Pricing"></map>'
        + '<svg><use href="/icons.svg#star"></use></svg>'
        + '<form action="/submit"><input name="q"></form>'
        + '</body></html>',
        { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } },
      ),
    });
    const base = await startApp(client);

    const html = await (await fetch(base + '/api/public-share/key-folder/item/11/content?path=pages/index.html')).text();
    // The authored root base makes refs resolve from the share root, so the
    // rewritten links stay root-relative to that base instead of climbing out
    // of the page's own folder.
    expect(html).toContain('<base href="/api/public-share/key-folder/asset/">');
    expect(html).toContain('href="pricing.html"');
    expect(html).toContain('<area href="pricing.html" alt="Pricing">');
    expect(html).toContain('<use href="icons.svg#star">');
    expect(html).toContain('href="docs/?ref=nav#top"');
    expect(html).toContain('href="#section"');
    expect(html).toContain('href="https://example.com/x"');
    // Daemon endpoints are runtime targets, not files inside the share.
    expect(html).toContain('href="/api/projects/p1/files"');
    expect(html).toContain('action="submit"');
  });

  it('rebases root-relative assets and navigation inside a shared Release ZIP entry and stylesheet', async () => {
    const zip = new JSZip();
    zip.file(
      'index.html',
      '<!doctype html><html><head><base href="/"><link rel="stylesheet" href="/assets/app.css"></head>'
      + '<body><img src="/images/hero.png"><a href="/about.html">About</a>'
      + '<svg><use href="/icons.svg#star"></use></svg></body></html>',
    );
    zip.file('assets/app.css', 'body{background:url(/images/hero.png)}');
    const bytes = await zip.generateAsync({ type: 'uint8array' });
    const base = await startApp(clientStub({
      describePublicShare: async () => ({
        fileName: 'release-root-relative.zip',
        previewOnly: true,
        expiresAt: null,
      }),
      fetchPublicShareContent: async () => new Response(bytes, {
        status: 200,
        headers: { 'content-type': 'application/zip' },
      }),
    }));

    const html = await (await fetch(base + '/api/public-share/key-zip-root/archive/index.html')).text();
    expect(html).toContain('<base href="/api/public-share/key-zip-root/archive/">');
    expect(html.match(/<base\b/giu)).toHaveLength(1);
    expect(html).toContain('href="assets/app.css"');
    expect(html).toContain('src="images/hero.png"');
    expect(html).toContain('<a href="about.html">About</a>');
    expect(html).toContain('<use href="icons.svg#star">');

    const css = await (await fetch(base + '/api/public-share/key-zip-root/archive/assets/app.css')).text();
    expect(css).toContain('url(../images/hero.png)');
  });

  it('propagates the unlock token through the HTML base and asset path', async () => {
    const client = clientStub({
      describePublicShare: async () => ({
        kind: 'folder',
        fileName: 'Protected project',
        previewOnly: true,
        expiresAt: null,
        items: [
          { id: 11, name: 'index.html', kind: 'file' },
          { id: 20, name: 'assets', kind: 'folder' },
        ],
      }),
      describePublicShareItem: async (_key, itemId) => itemId === 20
        ? {
            kind: 'folder',
            fileName: 'assets',
            previewOnly: true,
            expiresAt: null,
            items: [{ id: 21, name: 'site.css', kind: 'file' }],
          }
        : { kind: 'file', fileName: 'x', previewOnly: true, expiresAt: null, items: [] },
      fetchPublicShareItemContent: async (_key, itemId) => new Response(
        itemId === 11 ? '<html><head></head><body>Protected</body></html>' : 'body{color:#000}',
        { status: 200, headers: { 'content-type': itemId === 11 ? 'text/html' : 'text/css' } },
      ),
    });
    const base = await startApp(client);
    const unlock = await fetch(base + '/api/public-share/key-protected/unlock', {
      method: 'POST',
      headers: { 'x-share-password': 'secret' },
    });
    expect(unlock.status).toBe(200);
    const { token } = await unlock.json() as { token: string };
    expect(token).toBeTruthy();

    const html = await fetch(
      base + '/api/public-share/key-protected/item/11/content?path=index.html&t=' + encodeURIComponent(token),
    );
    expect(html.status).toBe(200);
    const htmlBody = await html.text();
    expect(htmlBody).toContain('/asset/t/' + encodeURIComponent(token) + '/');

    const asset = await fetch(
      base + '/api/public-share/key-protected/asset/t/' + encodeURIComponent(token) + '/assets/site.css',
    );
    expect(asset.status).toBe(200);
    expect(await asset.text()).toBe('body{color:#000}');
  });

  it('resolves and streams a relative asset inside a shared folder', async () => {
    const client = clientStub({
      describePublicShare: async () => ({
        kind: 'folder',
        fileName: 'Project One',
        previewOnly: true,
        expiresAt: null,
        items: [
          { id: 11, name: 'index.html', kind: 'file' },
          { id: 20, name: 'assets', kind: 'folder' },
        ],
      }),
      describePublicShareItem: async (_key, itemId) => itemId === 20
        ? {
            kind: 'folder',
            fileName: 'assets',
            previewOnly: true,
            expiresAt: null,
            items: [{ id: 21, name: 'site.css', kind: 'file' }],
          }
        : { kind: 'file', fileName: 'x', previewOnly: true, expiresAt: null, items: [] },
      fetchPublicShareItemContent: async (_key, itemId) => new Response(
        itemId === 21 ? 'body{background:#fff}' : 'wrong',
        { status: 200, headers: { 'content-type': 'text/css; charset=utf-8' } },
      ),
    });
    const base = await startApp(client);
    const response = await fetch(base + '/api/public-share/key-folder/asset/assets/site.css');
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/css; charset=utf-8');
    expect(await response.text()).toBe('body{background:#fff}');
    expect(client.fetchPublicShareItemContent).toHaveBeenCalledWith('key-folder', 21, undefined);
  });

  it('answers 410 with the NexTore fallback when the key is gone', async () => {
    const base = await startApp(clientStub({
      describePublicShare: async () => {
        throw new NextoreClientError('nextore_http_error', 'gone', 410, 'share_expired');
      },
    }));
    const response = await fetch(base + '/api/public-share/key-2');
    expect(response.status).toBe(410);
    expect(await response.json()).toEqual({
      error: 'share_expired',
      fallbackUrl: 'https://v4.nexify.hk/PublicShare?key=key-2',
    });
  });

  it('lists and streams entries inside a shared Release ZIP', async () => {
    const zip = new JSZip();
    zip.file('index.html', '<html><head></head><body>Zip<form action="/submit.html"></form></body><script src="assets/app.js"></script></html>');
    zip.file('assets/app.js', 'fetch("/data.json"); const img = new Image(); img.src = "/assets/hero.png";');
    zip.file('assets/app.css', 'body{color:red}');
    zip.file('assets/hero.png', 'png');
    zip.file('data.json', '{"ok":true}');
    zip.file('docs/index.html', '<base href="/app/"><link rel="stylesheet" href="styles/app.css"><style>body{background:url(images/bg.png)}</style><a href="pricing.html">Pricing</a>');
    zip.file('docs/manifest.json', '{"user":"kept"}');
    zip.file('app/styles/app.css', 'body{color:blue}');
    zip.file('app/images/bg.png', 'png');
    zip.file('app/pricing.html', '<h1>Pricing</h1>');
    zip.file('README.md', '# readme');
    zip.file('manifest.json', '{}');
    zip.file('index.html.artifact.json', '{}');
    const bytes = await zip.generateAsync({ type: 'uint8array' });
    const base = await startApp(clientStub({
      describePublicShare: async () => ({
        fileName: 'release-v3.zip',
        previewOnly: true,
        expiresAt: null,
      }),
      fetchPublicShareContent: async () => new Response(bytes, {
        status: 200,
        headers: { 'content-type': 'application/zip' },
      }),
    }));

    const descriptor = await (await fetch(base + '/api/public-share/key-zip')).json() as {
      archiveUrl?: string;
    };
    expect(descriptor.archiveUrl).toBe('/api/public-share/key-zip/archive');

    const listingResponse = await fetch(base + '/api/public-share/key-zip/archive');
    expect(listingResponse.status).toBe(200);
    expect(listingResponse.headers.get('cache-control')).toBe('no-store');
    const listing = await listingResponse.json() as {
      entryUrl: string;
      entries: Array<{ path: string; mimeType: string; url: string }>;
      truncated: boolean;
    };
    expect(listing.entryUrl).toBe('/api/public-share/key-zip/archive/index.html');
    expect(listing.entries.map((entry) => entry.path)).toEqual([
      'README.md',
      'app/images/bg.png',
      'app/pricing.html',
      'app/styles/app.css',
      'assets/app.css',
      'assets/app.js',
      'assets/hero.png',
      'data.json',
      'docs/index.html',
      'docs/manifest.json',
      'index.html',
    ]);
    expect(listing.entries.map((entry) => entry.path)).not.toContain('manifest.json');
    expect(listing.entries.map((entry) => entry.path)).not.toContain('index.html.artifact.json');
    expect(listing.truncated).toBe(false);

    const inline = await fetch(base + '/api/public-share/key-zip/content');
    expect(inline.headers.get('content-disposition')).toBe('inline');
    const download = await fetch(base + '/api/public-share/key-zip/content?download=1');
    expect(download.headers.get('content-disposition')).toBe('attachment');

    const html = await fetch(base + listing.entryUrl);
    expect(html.status).toBe(200);
    expect(html.headers.get('referrer-policy')).toBe('no-referrer');
    const htmlBody = await html.text();
    expect(htmlBody).toContain('data-od-sandbox-shim');
    expect(htmlBody).toContain('var allowNativeForms = true');
    expect(htmlBody).toContain('href="/api/public-share/key-zip/archive/"');
    expect(html.headers.get('content-security-policy')).toContain(
      'connect-src ' + base + '/api/public-share/key-zip/ data: blob:',
    );

    const asset = await fetch(base + '/api/public-share/key-zip/archive/assets/app.js');
    expect(asset.status).toBe(200);
    expect(asset.headers.get('content-type')).toBe('text/javascript');
    const assetBody = await asset.text();
    expect(assetBody).toContain('/api/public-share/key-zip/archive/data.json');
    expect(assetBody).toContain('/api/public-share/key-zip/archive/assets/hero.png');

    const docs = await fetch(base + '/api/public-share/key-zip/archive/docs/index.html');
    expect(docs.status).toBe(200);
    const docsBody = await docs.text();
    expect(docsBody).toContain('href="/api/public-share/key-zip/archive/app/"');
    expect(docsBody).toContain('href="pricing.html"');
    expect(docsBody).toContain('url(images/bg.png)');
  });

  it('expands a nested Release ZIP so its entry document can be previewed', async () => {
    const inner = new JSZip();
    inner.file('index.html', '<html><head></head><body>Nested</body><script src="assets/app.js"></script></html>');
    inner.file('assets/app.js', 'fetch("/data.json");');
    inner.file('assets/style.css', 'body{color:red}');
    inner.file('data.json', '{"ok":true}');
    const innerBytes = await inner.generateAsync({ type: 'uint8array' });
    const zip = new JSZip();
    zip.file('README.md', '# release');
    zip.file('bundle.zip', innerBytes);
    const bytes = await zip.generateAsync({ type: 'uint8array' });
    const base = await startApp(clientStub({
      describePublicShare: async () => ({
        fileName: 'release-nested.zip',
        previewOnly: true,
        expiresAt: null,
      }),
      fetchPublicShareContent: async () => new Response(bytes, {
        status: 200,
        headers: { 'content-type': 'application/zip' },
      }),
    }));

    const listing = await (await fetch(base + '/api/public-share/key-nested/archive')).json() as {
      entryUrl: string;
      entries: Array<{ path: string }>;
    };
    expect(listing.entryUrl).toBe('/api/public-share/key-nested/archive/bundle/index.html');
    expect(listing.entries.map((entry) => entry.path)).toEqual([
      'README.md',
      'bundle.zip',
      'bundle/assets/app.js',
      'bundle/assets/style.css',
      'bundle/data.json',
      'bundle/index.html',
    ]);

    const html = await fetch(base + listing.entryUrl);
    expect(html.status).toBe(200);
    const htmlBody = await html.text();
    expect(htmlBody).toContain('<base href="/api/public-share/key-nested/archive/bundle/">');
    expect(htmlBody).toContain('src="assets/app.js"');

    const asset = await fetch(base + '/api/public-share/key-nested/archive/bundle/assets/app.js');
    expect(asset.status).toBe(200);
    expect(await asset.text()).toContain('/api/public-share/key-nested/archive/bundle/data.json');

    // The container itself stays addressable as an opaque download.
    const container = await fetch(base + '/api/public-share/key-nested/archive/bundle.zip');
    expect(container.status).toBe(200);
    expect(container.headers.get('content-type')).toBe('application/zip');
  });

  it('keeps an unreadable nested ZIP as an opaque file', async () => {
    const zip = new JSZip();
    zip.file('index.html', '<html><head></head><body>Root</body></html>');
    zip.file('assets/not-a.zip', 'plain text, not a zip');
    const bytes = await zip.generateAsync({ type: 'uint8array' });
    const base = await startApp(clientStub({
      describePublicShare: async () => ({
        fileName: 'release-opaque.zip',
        previewOnly: true,
        expiresAt: null,
      }),
      fetchPublicShareContent: async () => new Response(bytes, {
        status: 200,
        headers: { 'content-type': 'application/zip' },
      }),
    }));

    const listing = await (await fetch(base + '/api/public-share/key-opaque/archive')).json() as {
      entryUrl: string;
      entries: Array<{ path: string }>;
    };
    expect(listing.entryUrl).toBe('/api/public-share/key-opaque/archive/index.html');
    expect(listing.entries.map((entry) => entry.path)).toEqual([
      'assets/not-a.zip',
      'index.html',
    ]);
    const opaque = await fetch(base + '/api/public-share/key-opaque/archive/assets/not-a.zip');
    expect(opaque.status).toBe(200);
    expect(await opaque.text()).toBe('plain text, not a zip');
  });

  it('stops expanding nested ZIPs past the configured archive budget', async () => {
    const zip = new JSZip();
    for (let index = 0; index < 33; index += 1) {
      const inner = new JSZip();
      inner.file('index.html', '<html><body>' + index + '</body></html>');
      zip.file('part-' + String(index).padStart(2, '0') + '.zip', await inner.generateAsync({ type: 'uint8array' }));
    }
    const bytes = await zip.generateAsync({ type: 'uint8array' });
    const base = await startApp(clientStub({
      describePublicShare: async () => ({
        fileName: 'release-many.zip',
        previewOnly: true,
        expiresAt: null,
      }),
      fetchPublicShareContent: async () => new Response(bytes, {
        status: 200,
        headers: { 'content-type': 'application/zip' },
      }),
    }));

    const listing = await (await fetch(base + '/api/public-share/key-many/archive')).json() as {
      entryUrl: string;
      entries: Array<{ path: string }>;
    };
    const paths = listing.entries.map((entry) => entry.path);
    expect(paths).toContain('part-00.zip');
    expect(paths).toContain('part-00/index.html');
    expect(paths).toContain('part-31/index.html');
    expect(paths).not.toContain('part-32/index.html');
    expect(paths).toContain('part-32.zip');
    expect(listing.entryUrl).toBe('/api/public-share/key-many/archive/part-00/index.html');
  });

  it('serves a multi-file page whose assets load in parallel', async () => {
    const zip = new JSZip();
    zip.file('index.html', '<html><head></head><body>Parallel</body></html>');
    for (let index = 0; index < 8; index += 1) {
      zip.file('assets/file-' + index + '.js', 'console.log(' + index + ');');
    }
    const bytes = await zip.generateAsync({ type: 'uint8array' });
    const fetchContent = vi.fn(async () => {
      // Keep the load in flight so the parallel requests actually overlap.
      await new Promise((resolve) => setTimeout(resolve, 20));
      return new Response(bytes, {
        status: 200,
        headers: { 'content-type': 'application/zip' },
      });
    });
    const describe = vi.fn(async () => {
      // Real share validation is a network round-trip; keep it in flight so
      // the parallel entry requests actually overlap.
      await new Promise((resolve) => setTimeout(resolve, 20));
      return {
        fileName: 'release-parallel.zip',
        previewOnly: true,
        expiresAt: null,
        size: bytes.length,
        modifiedAt: '2026-12-07T00:00:00.000Z',
      };
    });
    const base = await startApp(clientStub({
      describePublicShare: describe,
      fetchPublicShareContent: fetchContent,
    }));

    const responses = await Promise.all(Array.from({ length: 8 }, (_value, index) => (
      fetch(base + '/api/public-share/key-parallel/archive/assets/file-' + index + '.js')
    )));
    expect(responses.map((response) => response.status)).toEqual(Array.from({ length: 8 }, () => 200));
    for (const response of responses) {
      expect(await response.text()).toContain('console.log(');
    }
    // Cold parallel reads share one upstream download, one index build, and
    // one share-validation call.
    expect(fetchContent).toHaveBeenCalledTimes(1);
    expect(describe).toHaveBeenCalledTimes(1);
  });

  it('revalidates an unchanged archive entry with a 304', async () => {
    const zip = new JSZip();
    zip.file('index.html', '<html><body>ETag</body></html>');
    zip.file('assets/app.js', 'console.log("etag");');
    const bytes = await zip.generateAsync({ type: 'uint8array' });
    const base = await startApp(clientStub({
      describePublicShare: async () => ({
        fileName: 'release-etag.zip',
        previewOnly: true,
        expiresAt: null,
        size: bytes.length,
        modifiedAt: '2026-12-07T00:00:00.000Z',
      }),
      fetchPublicShareContent: async () => new Response(bytes, {
        status: 200,
        headers: { 'content-type': 'application/zip' },
      }),
    }));

    const first = await fetch(base + '/api/public-share/key-etag/archive/assets/app.js');
    expect(first.status).toBe(200);
    const etag = first.headers.get('etag');
    expect(etag).toBeTruthy();
    expect(first.headers.get('cache-control')).toBe('private, no-cache');
    expect(first.headers.get('access-control-allow-origin')).toBe('*');
    expect(await first.text()).toContain('console.log("etag")');

    const conditional = await fetch(base + '/api/public-share/key-etag/archive/assets/app.js', {
      headers: { 'if-none-match': etag as string },
    });
    expect(conditional.status).toBe(304);
    expect(await conditional.text()).toBe('');
  });

  it('serves the nearest index.html for a navigation to a client-side route', async () => {
    const zip = new JSZip();
    zip.file('app/index.html', '<html><head><link rel="stylesheet" href="styles.css"></head><body>SPA</body></html>');
    zip.file('app/styles.css', 'body{color:red}');
    const bytes = await zip.generateAsync({ type: 'uint8array' });
    const base = await startApp(clientStub({
      describePublicShare: async () => ({
        fileName: 'release-spa.zip',
        previewOnly: true,
        expiresAt: null,
        size: bytes.length,
        modifiedAt: '2026-12-07T00:00:00.000Z',
      }),
      fetchPublicShareContent: async () => new Response(bytes, {
        status: 200,
        headers: { 'content-type': 'application/zip' },
      }),
    }));

    const navigation = await fetch(base + '/api/public-share/key-spa/archive/app/users/42', {
      headers: { accept: 'text/html,application/xhtml+xml' },
    });
    expect(navigation.status).toBe(200);
    const html = await navigation.text();
    expect(html).toContain('SPA');
    // The document keeps the SPA's own directory as its base, not the virtual
    // route, so styles.css still resolves.
    expect(html).toContain('<base href="/api/public-share/key-spa/archive/app/">');

    const asset = await fetch(base + '/api/public-share/key-spa/archive/app/users/42', {
      headers: { accept: '*/*' },
    });
    expect(asset.status).toBe(404);
  });

  it('does not reuse an ETag when the descriptor cannot prove byte identity', async () => {
    const zip = new JSZip();
    zip.file('index.html', '<html><body>Volatile</body></html>');
    const bytes = await zip.generateAsync({ type: 'uint8array' });
    const base = await startApp(clientStub({
      describePublicShare: async () => ({
        fileName: 'release-volatile.zip',
        previewOnly: true,
        expiresAt: null,
      }),
      fetchPublicShareContent: async () => new Response(bytes, {
        status: 200,
        headers: { 'content-type': 'application/zip' },
      }),
    }));

    const first = await fetch(base + '/api/public-share/key-volatile/archive/index.html');
    expect(first.status).toBe(200);
    const firstEtag = first.headers.get('etag');
    expect(firstEtag).toBeTruthy();

    const second = await fetch(base + '/api/public-share/key-volatile/archive/index.html');
    expect(second.status).toBe(200);
    expect(second.headers.get('etag')).not.toBe(firstEtag);

    const conditional = await fetch(base + '/api/public-share/key-volatile/archive/index.html', {
      headers: { 'if-none-match': firstEtag as string },
    });
    expect(conditional.status).toBe(200);
  });

  it('refuses ZIP entries that escape the archive root', async () => {
    const zip = new JSZip();
    zip.file('index.html', '<html></html>');
    const bytes = await zip.generateAsync({ type: 'uint8array' });
    const base = await startApp(clientStub({
      describePublicShare: async () => ({
        fileName: 'release.zip',
        previewOnly: true,
        expiresAt: null,
      }),
      fetchPublicShareContent: async () => new Response(bytes, {
        status: 200,
        headers: { 'content-type': 'application/zip' },
      }),
    }));
    const response = await fetch(base + '/api/public-share/key-zip/archive/..%2Fsecret.txt');
    expect(response.status).toBe(400);
  });

  it('never reinterprets a shared folder as an archive', async () => {
    const base = await startApp(clientStub({
      describePublicShare: async () => ({
        kind: 'folder',
        fileName: 'Project One',
        previewOnly: true,
        expiresAt: null,
        items: [],
      }),
    }));
    const response = await fetch(base + '/api/public-share/key-folder/archive');
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ error: 'archive_invalid' });
  });

  it('requires the unlock token before listing a protected Release ZIP', async () => {
    const zip = new JSZip();
    zip.file('index.html', '<html><head></head><body>Protected</body></html>');
    const bytes = await zip.generateAsync({ type: 'uint8array' });
    const base = await startApp(clientStub({
      describePublicShare: async (_key, password) => {
        if (password !== 'secret') throw new NextoreClientError('nextore_http_error', 'password required', 401, 'unauthorized');
        return {
          kind: 'file',
          fileName: 'protected.zip',
          previewOnly: true,
          expiresAt: null,
        };
      },
      fetchPublicShareContent: async (_key, password) => {
        if (password !== 'secret') throw new NextoreClientError('nextore_http_error', 'password required', 401, 'unauthorized');
        return new Response(bytes, {
          status: 200,
          headers: { 'content-type': 'application/zip' },
        });
      },
    }));

    const denied = await fetch(base + '/api/public-share/key-protected/archive');
    expect(denied.status).toBe(401);

    const unlock = await fetch(base + '/api/public-share/key-protected/unlock', {
      method: 'POST',
      headers: { 'x-share-password': 'secret' },
    });
    expect(unlock.status).toBe(200);
    const { token } = await unlock.json() as { token: string };
    const listing = await fetch(
      base + '/api/public-share/key-protected/archive?t=' + encodeURIComponent(token),
    );
    expect(listing.status).toBe(200);
    const payload = await listing.json() as { entryUrl: string };
    expect(payload.entryUrl).toContain('/archive/t/' + encodeURIComponent(token) + '/index.html');
  });

  it('streams the content bytes with the upstream content type', async () => {
    const base = await startApp(clientStub({}));
    const response = await fetch(base + '/api/public-share/key-3/content');
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/pdf');
    expect(response.headers.get('content-security-policy')).toContain("frame-ancestors 'self'");
    expect(response.headers.get('x-frame-options')).toBeNull();
    expect(await response.text()).toBe('pdf-bytes');
  });
});

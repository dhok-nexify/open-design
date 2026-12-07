import { describe, expect, it } from 'vitest';

import {
  buildPreviewReferenceReport,
  normalizePreviewCss,
  normalizePreviewHtml,
  normalizePreviewJavaScript,
} from '../../src/artifacts/preview-document.js';

describe('preview document normalization', () => {
  it('rewrites root refs and base relative to scope while preserving relative links', () => {
    const result = normalizePreviewHtml({
      html: '<!doctype html><html><head><base href="/app/"><link rel="stylesheet" href="/assets/app.css"></head>'
        + '<body><a href="pricing.html">Pricing</a><script>fetch("/data.json")</script></body></html>',
      ownerFile: 'docs/index.html',
      scopeRoot: '/api/projects/p1/preview/scope1/',
    });

    expect(result.preservedExternalBase).toBe(false);
    expect(result.baseHref).toBe('/api/projects/p1/preview/scope1/app/');
    expect(result.html).toContain('href="../assets/app.css"');
    expect(result.html).toContain('href="pricing.html"');
    expect(result.html).toContain('/api/projects/p1/preview/scope1/data.json');
  });

  it('preserves an external authored base', () => {
    const html = '<html><head><base href="https://cdn.example/app/"></head><body><img src="/x.png"></body></html>';
    const result = normalizePreviewHtml({
      html,
      ownerFile: 'index.html',
      scopeRoot: '/api/projects/p1/preview/scope1/',
    });
    expect(result.preservedExternalBase).toBe(true);
    expect(result.html).toBe(html);
  });

  it('normalizes CSS and JavaScript root refs', () => {
    expect(normalizePreviewCss('body{background:url(/assets/bg.png)}', 'assets/app.css'))
      .toContain('url(bg.png)');
    expect(normalizePreviewJavaScript('fetch("/data.json")', 'app.js', '/api/projects/p1/preview/s1/'))
      .toContain('/api/projects/p1/preview/s1/data.json');
  });
});

describe('preview reference report', () => {
  it('recommends powered transport for worker and WASM artifacts', async () => {
    const report = await buildPreviewReferenceReport({
      entryFile: 'index.html',
      html: '<script>new Worker("/worker.js"); WebAssembly.instantiateStreaming(fetch("/app.wasm"));</script>',
      resolveProjectPath: async (path) => path === 'worker.js' || path === 'app.wasm',
    });
    expect(report.requiresPoweredPreview).toBe(true);
    expect(report.recommendedTransport).toBe('powered');
  });

  it('detects powered requirements inside referenced scripts', async () => {
    const report = await buildPreviewReferenceReport({
      entryFile: 'index.html',
      html: '<script src="app.js"></script>',
      resolveProjectPath: async (path) => path === 'app.js' || path === 'worker.js',
      readProjectText: async (path) => (
        path === 'app.js' ? 'const worker = new Worker("worker.js");' : null
      ),
    });
    expect(report.requiresPoweredPreview).toBe(true);
    expect(report.recommendedTransport).toBe('powered');
  });

  it('classifies local, missing, external, dynamic, and multi-page refs', async () => {
    const html = '<!doctype html><html><head><base href="/app/">'
      + '<link rel="stylesheet" href="styles/app.css">'
      + '<style>body{background:url(/assets/bg.png)}</style></head><body>'
      + '<img src="/assets/hero.png"><img src="/assets/missing.png">'
      + '<a href="pricing.html">Pricing</a>'
      + '<a href="https://example.com/x">External</a>'
      + '<script>fetch("/data.json"); fetch(`/data/${name}.json`);</script>'
      + '</body></html>';
    const known = new Set([
      'app/styles/app.css',
      'assets/bg.png',
      'assets/hero.png',
      'app/pricing.html',
      'data.json',
    ]);
    const report = await buildPreviewReferenceReport({
      entryFile: 'docs/index.html',
      html,
      resolveProjectPath: async (path) => known.has(path),
      readProjectText: async (path) => (
        path === 'app/styles/app.css' ? 'body{background:url(/assets/bg.png)}' : null
      ),
    });

    expect(report.references.some((ref) => ref.kind === 'local' && ref.projectPath === 'assets/hero.png')).toBe(true);
    expect(report.missing.some((ref) => ref.projectPath === 'assets/missing.png')).toBe(true);
    expect(report.external).toContain('https://example.com/x');
    expect(report.dynamic.some((ref) => ref.includes('${name}'))).toBe(true);
    expect(report.multiPage).toBe(true);
    expect(report.recommendedTransport).toBe('snapshot');
  });
});
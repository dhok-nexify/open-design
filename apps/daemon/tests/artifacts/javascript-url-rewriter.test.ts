import { describe, expect, it } from 'vitest';

import {
  collectJavaScriptUrlReferences,
  rewriteInlineJavaScriptUrls,
  rewriteJavaScriptUrls,
} from '../../src/artifacts/javascript-url-rewriter.js';

describe('javascript url rewriter', () => {
  const known = new Set([
    'data.json',
    'assets/hero.png',
    'assets/bg.png',
    'worker.js',
    'page.html',
    'index.html',
  ]);
  const prefix = '/offline-snapshots/token';

  it('collects imports, workers, fetches, and DOM image literals', () => {
    const references = collectJavaScriptUrlReferences(`
      import './lib.js';
      new Worker('./worker.js');
      new URL('./icon.png', import.meta.url);
      fetch('/data.json');
      const img = new Image();
      img.src = '/assets/hero.png';
      el.style.backgroundImage = 'url(assets/bg.png)';
    `);

    expect(references.map((item) => item.ref)).toEqual(expect.arrayContaining([
      './lib.js',
      './worker.js',
      './icon.png',
      '/data.json',
      '/assets/hero.png',
      'assets/bg.png',
    ]));
    expect(references.find((item) => item.ref === './icon.png')?.relativeTo).toBe('script');
  });

  it('rewrites known root URLs in URL contexts only', () => {
    const source = `
      fetch('/data.json');
      const img = new Image();
      img.src = '/assets/hero.png';
      new Worker('/worker.js');
      new URL('/page.html', document.baseURI);
      el.style.backgroundImage = 'url(/assets/bg.png)';
      const section = '/index.html';
      const lookup = { '/index.html': true };
    `;
    const warnings: Array<{ code: string; message: string; file?: string; rawRef?: string }> = [];

    const rewritten = rewriteJavaScriptUrls(source, 'app.js', known, prefix, warnings);

    expect(rewritten).toContain(prefix + '/data.json');
    expect(rewritten).toContain(prefix + '/assets/hero.png');
    expect(rewritten).toContain(prefix + '/worker.js');
    expect(rewritten).toContain(prefix + '/page.html');
    expect(rewritten).toContain(prefix + '/assets/bg.png');
    expect(rewritten).toContain('url(');
    // Non-URL constants and object keys keep their original text.
    expect(rewritten).toContain("const section = '/index.html';");
    expect(rewritten).toContain("'/index.html': true");
  });

  it('rewrites inline script blocks and leaves external scripts untouched', () => {
    const html = '<html><head></head><body>'
      + '<script>fetch("/data.json")</script>'
      + '<script src="app.js"></script>'
      + '</body></html>';
    const rewritten = rewriteInlineJavaScriptUrls(
      html,
      'index.html',
      known,
      prefix,
      [],
    );

    expect(rewritten).toContain('fetch("' + prefix + '/data.json")');
    expect(rewritten).toContain('<script src="app.js"></script>');
  });
});
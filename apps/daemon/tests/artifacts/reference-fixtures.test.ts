import { describe, expect, it } from 'vitest';

import { buildPreviewReferenceReport } from '../../src/artifacts/preview-document.js';

async function report(
  html: string,
  known: string[],
  entryFile = 'index.html',
  texts: Record<string, string> = {},
) {
  const paths = new Set(known);
  return buildPreviewReferenceReport({
    entryFile,
    html,
    resolveProjectPath: async (path) => paths.has(path),
    readProjectText: async (path) => texts[path] ?? null,
  });
}

describe('artifact reference fixtures', () => {
  it('single-file inline artifact', async () => {
    const result = await report('<style>body{color:red}</style><script>console.log(1)</script>', []);
    expect(result.references).toHaveLength(0);
    expect(result.recommendedTransport).toBe('url-load');
  });

  it('relative multi-file artifact', async () => {
    const result = await report(
      '<link rel="stylesheet" href="assets/app.css"><script src="app.js"></script>',
      ['assets/app.css', 'app.js'],
    );
    expect(result.references.every((ref) => ref.kind === 'local')).toBe(true);
    expect(result.recommendedTransport).toBe('url-load');
  });

  it('root-relative visual clone artifact', async () => {
    const result = await report(
      '<link rel="stylesheet" href="/assets/app.css"><img src="/images/hero.png">',
      ['assets/app.css', 'images/hero.png'],
    );
    expect(result.references.every((ref) => ref.kind === 'local')).toBe(true);
    expect(result.missing).toHaveLength(0);
  });

  it('template parent-relative refs are invalid until localized', async () => {
    const result = await report('<link rel="stylesheet" href="../../../assets/app.css">', []);
    expect(result.invalid).toHaveLength(1);
    expect(result.invalid[0]?.raw).toContain('../../../assets/app.css');
    expect(result.recommendedTransport).toBe('inline');
  });

  it('authored base subdir resolves relative refs against app/', async () => {
    const result = await report(
      '<base href="/app/"><link rel="stylesheet" href="styles/app.css">',
      ['app/styles/app.css'],
    );
    expect(result.references.find((ref) => ref.raw === 'styles/app.css')?.projectPath).toBe('app/styles/app.css');
  });

  it('worker artifact requires powered transport', async () => {
    const result = await report('<script>new Worker("/worker.js")</script>', ['worker.js']);
    expect(result.requiresPoweredPreview).toBe(true);
    expect(result.recommendedTransport).toBe('powered');
  });

  it('data-fetch artifact keeps fetch target local', async () => {
    const result = await report('<script>fetch("/data.json")</script>', ['data.json']);
    expect(result.references.some((ref) => ref.projectPath === 'data.json' && ref.kind === 'local')).toBe(true);
  });

  it('multi-page artifact recommends snapshot', async () => {
    const result = await report('<a href="pricing.html">Pricing</a>', ['pricing.html']);
    expect(result.multiPage).toBe(true);
    expect(result.recommendedTransport).toBe('snapshot');
  });

  it('linked module using new URL(..., import.meta.url) keeps the asset script-relative', async () => {
    const result = await report(
      '<script type="module" src="app/main.js"></script>',
      ['app/main.js', 'app/assets/logo.png'],
      'index.html',
      { 'app/main.js': 'const logo = new URL("./assets/logo.png", import.meta.url);' },
    );
    const ref = result.references.find((item) => item.raw === './assets/logo.png');
    expect(ref?.kind).toBe('local');
    expect(ref?.projectPath).toBe('app/assets/logo.png');
  });

  it('CSS @import chain is followed through the graph', async () => {
    const result = await report(
      '<link rel="stylesheet" href="styles/main.css">',
      ['styles/main.css', 'styles/theme.css', 'styles/fonts/ui.woff2'],
      'index.html',
      {
        'styles/main.css': '@import "theme.css";',
        'styles/theme.css': '@font-face{src:url("fonts/ui.woff2")}',
      },
    );
    expect(result.references.some((ref) => ref.projectPath === 'styles/theme.css')).toBe(true);
    expect(result.references.some((ref) => ref.projectPath === 'styles/fonts/ui.woff2')).toBe(true);
  });

  it('srcset candidates are all registered as local references', async () => {
    const result = await report(
      '<img src="hero.png" srcset="hero.png 1x, hero@2x.png 2x">',
      ['hero.png', 'hero@2x.png'],
    );
    const srcset = result.references.filter((ref) => ref.raw.includes('hero'));
    expect(srcset.some((ref) => ref.projectPath === 'hero.png')).toBe(true);
    expect(srcset.some((ref) => ref.projectPath === 'hero@2x.png')).toBe(true);
  });

  it('external CDN stays external and does not fail closed', async () => {
    const result = await report('<script src="https://cdn.example/app.js"></script>', []);
    expect(result.external).toContain('https://cdn.example/app.js');
    expect(result.missing).toHaveLength(0);
  });

  it('dynamic JS path is reported as dynamic, not missing', async () => {
    const result = await report('<script>fetch(`/data/${name}.json`)</script>', []);
    expect(result.dynamic.some((value) => value.includes('${name}'))).toBe(true);
    expect(result.missing).toHaveLength(0);
  });
});
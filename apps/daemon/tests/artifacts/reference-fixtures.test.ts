import { describe, expect, it } from 'vitest';

import { buildPreviewReferenceReport } from '../../src/artifacts/preview-document.js';

async function report(html: string, known: string[], entryFile = 'index.html') {
  const paths = new Set(known);
  return buildPreviewReferenceReport({
    entryFile,
    html,
    resolveProjectPath: async (path) => paths.has(path),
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
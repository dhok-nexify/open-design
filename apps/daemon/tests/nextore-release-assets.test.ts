import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { collectReleaseStaticAssets } from '../src/nextore/artifacts/release-assets.js';

const roots: string[] = [];

async function makeProject(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'od-release-assets-'));
  roots.push(root);
  for (const directory of ['assets/css', 'assets/js/chunks', 'assets/images', 'images', 'notes', 'pages/images', 'lib', 'data']) {
    await mkdir(path.join(root, directory), { recursive: true });
  }
  await writeFile(
    path.join(root, 'index.html'),
    '<!doctype html><link rel="stylesheet" href="assets/css/site.css">'
      + '<style>.hero{background:url(images/inline-style.png)}</style>'
      + '<div style="background:url(images/inline-attr.png)"></div>'
      + '<script>const hero = "images/inline.png"; fetch("/data.json");</script>'
      + '<img src="images/hero.png">',
    'utf8',
  );
  // A page in a subfolder: its document base is `pages/`, not the project root.
  await writeFile(
    path.join(root, 'pages/index.html'),
    '<!doctype html><script src="../assets/js/page.js"></script>'
      + '<script>const backdrop = "images/page-inline.png";</script>',
    'utf8',
  );
  await writeFile(
    path.join(root, 'assets/js/page.js'),
    'const img = new Image();\nimg.src = "images/page.png";\n',
    'utf8',
  );
  await writeFile(
    path.join(root, 'assets/css/site.css'),
    'body{background:url(/assets/images/bg.png)}',
    'utf8',
  );
  await writeFile(
    path.join(root, 'assets/js/app.js'),
    'import "./chunks/mod.js";\nimport "../../lib/outside.js";\n'
      + 'const img = new Image();\nimg.src = "images/js-only.png";\n'
      + 'new Worker("./worker.js");\n'
      + 'document.querySelector(".card").style.backgroundImage = "url(images/css-js.png)";\n',
    'utf8',
  );
  await writeFile(path.join(root, 'assets/js/chunks/mod.js'), 'export const ok = true;\n', 'utf8');
  for (const file of [
    'assets/images/bg.png',
    'images/hero.png',
    'images/inline.png',
    'images/js-only.png',
    'images/css-js.png',
    'pages/images/page.png',
    'pages/images/page-inline.png',
    'notes/private.png',
    'images/inline-style.png',
    'images/inline-attr.png',
    'assets/js/worker.js',
    'lib/outside.js',
    'data.json',
  ]) {
    await writeFile(path.join(root, file), 'image', 'utf8');
  }
  return root;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe('collectReleaseStaticAssets', () => {
  it('freezes markup, CSS, and JavaScript image references into the Release', async () => {
    const projectRoot = await makeProject();

    const assets = collectReleaseStaticAssets(projectRoot, ['index.html', 'pages/index.html']);
    const paths = assets.map((asset) => asset.relativePath);

    expect(paths).toContain('assets/css/site.css');
    expect(paths).toContain('assets/images/bg.png');
    expect(paths).toContain('images/hero.png');
    expect(paths).toContain('images/inline.png');
    expect(paths).toContain('images/js-only.png');
    expect(paths).toContain('images/css-js.png');
    expect(paths).toContain('assets/js/app.js');
    expect(paths).toContain('assets/js/chunks/mod.js');
    expect(paths).toContain('assets/js/worker.js');
    expect(paths).toContain('lib/outside.js');
    expect(paths).toContain('data.json');
    expect(paths).toContain('images/inline-style.png');
    expect(paths).toContain('images/inline-attr.png');
    // A page in a subfolder resolves script-selected images against its own URL.
    expect(paths).toContain('pages/images/page.png');
    expect(paths).toContain('pages/images/page-inline.png');
    // Unreferenced files never enter the Release, even when they are images.
    expect(paths).not.toContain('notes/private.png');
    expect(assets.find((asset) => asset.relativePath === 'images/js-only.png')?.mimeType)
      .toBe('image/png');
  });
});

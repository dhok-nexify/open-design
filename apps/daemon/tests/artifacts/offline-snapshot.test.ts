import { mkdtemp, mkdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import {
  OfflineSnapshotError,
  createOfflineSnapshotStore,
} from '../../src/artifacts/offline-snapshot.js';

const tempRoots: string[] = [];

async function makeTempRoot(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'od-offline-snapshot-'));
  tempRoots.push(root);
  return root;
}

function mimeFor(file: string): string {
  if (/\.html?$/iu.test(file)) return 'text/html';
  if (/\.css$/iu.test(file)) return 'text/css';
  if (/\.js$/iu.test(file)) return 'text/javascript';
  if (/\.json$/iu.test(file)) return 'application/json';
  if (/\.png$/iu.test(file)) return 'image/png';
  return 'application/octet-stream';
}

async function fileEntries(
  root: string,
  files: string[],
): Promise<Array<{ path: string; size: number; mtime: number }>> {
  const entries: Array<{ path: string; size: number; mtime: number }> = [];
  for (const file of files) {
    const info = await stat(path.join(root, file));
    entries.push({ path: file, size: info.size, mtime: info.mtimeMs });
  }
  return entries;
}

afterEach(async () => {
  await Promise.all(tempRoots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe('createOfflineSnapshotStore', () => {
  it('copies the project tree, rewrites root-relative HTML/CSS references, and serves token paths', async () => {
    const root = await makeTempRoot();
    const dataDir = path.join(root, 'data');
    const projectRoot = path.join(root, 'project');
    await mkdir(path.join(projectRoot, 'styles'), { recursive: true });
    await mkdir(path.join(projectRoot, 'assets'), { recursive: true });
    await writeFile(path.join(projectRoot, 'index.html'), `
      <link rel="stylesheet" href="/styles/app.css">
      <a href="pricing.html">Pricing</a>
      <img src="/assets/hero.png">
      <script type="module" src="app.js"></script>
    `, 'utf8');
    await writeFile(path.join(projectRoot, 'pricing.html'), '<h1>Pricing</h1>', 'utf8');
    await writeFile(path.join(projectRoot, 'styles', 'app.css'), 'body{background:url(/assets/hero.png)}', 'utf8');
    await writeFile(path.join(projectRoot, 'assets', 'hero.png'), 'png', 'utf8');
    await writeFile(path.join(projectRoot, 'app.js'), "fetch('/data.json'); fetch('data.json'); location.href = '/dashboard';", 'utf8');
    await writeFile(path.join(projectRoot, 'data.json'), '{"ok":true}', 'utf8');
    const fileList = ['index.html', 'pricing.html', 'styles/app.css', 'assets/hero.png', 'app.js', 'data.json'];
    const store = createOfflineSnapshotStore({ dataDir, mimeFor });

    const snapshot = await store.create({
      projectId: 'project-1',
      projectRoot,
      entryPath: 'index.html',
      files: await fileEntries(projectRoot, fileList),
    });

    expect(snapshot.entryUrl).toMatch(new RegExp('^/offline-snapshots/[^/]+/index\\.html$', 'u'));
    const token = snapshot.token;
    const html = await readFile(path.join(dataDir, 'offline-snapshots', 'sites', token, 'index.html'), 'utf8');
    expect(html).toContain('/offline-snapshots/' + token + '/styles/app.css');
    expect(html).toContain('/offline-snapshots/' + token + '/assets/hero.png');
    expect(html).toContain('href="pricing.html"');
    const css = await readFile(path.join(dataDir, 'offline-snapshots', 'sites', token, 'styles', 'app.css'), 'utf8');
    expect(css).toContain('/offline-snapshots/' + token + '/assets/hero.png');
    const app = await readFile(path.join(dataDir, 'offline-snapshots', 'sites', token, 'app.js'), 'utf8');
    expect(app).toContain('fetch("/offline-snapshots/' + token + '/data.json")');
    expect(app).toContain("fetch('data.json')");
    expect(app).toContain("'/dashboard'");
    expect(snapshot.warnings.some((warning) => (
      warning.code === 'DYNAMIC_REFERENCE_UNVERIFIED' && warning.rawRef === '/dashboard'
    ))).toBe(true);

    const pricing = await store.resolve(token, 'pricing.html');
    expect(pricing.mime).toBe('text/html');
    expect(pricing.absolutePath.endsWith('pricing.html')).toBe(true);
    const data = await store.resolve(token, 'data.json');
    expect(data.mime).toBe('application/json');
  });

  it('rebases root-relative strings in scripts and inline script blocks', async () => {
    const root = await makeTempRoot();
    const dataDir = path.join(root, 'data');
    const projectRoot = path.join(root, 'project');
    await mkdir(path.join(projectRoot, 'assets'), { recursive: true });
    await writeFile(path.join(projectRoot, 'index.html'), `
      <img id="hero">
      <svg><use href="icons.svg#star"></use><use xlink:href="/icons.svg#bell"></use></svg>
      <script>document.querySelector('#hero').src = '/assets/hero.png?rev=2&dpr=2';</script>
      <script type="application/ld+json">{"image":"/assets/hero.png"}</script>
      <script type="module" src="app.js"></script>
    `, 'utf8');
    await writeFile(
      path.join(projectRoot, 'app.js'),
      'const bg = `/assets/bg.png`;\n'
        + "const versioned = '/assets/' + name + '.png';\n"
        + "const sizes = { '/assets/hero.png': [1, 2] };\n",
      'utf8',
    );
    await writeFile(path.join(projectRoot, 'assets', 'hero.png'), 'png', 'utf8');
    await writeFile(path.join(projectRoot, 'assets', 'bg.png'), 'png', 'utf8');
    await writeFile(path.join(projectRoot, 'icons.svg'), '<svg id="star"/>', 'utf8');
    const store = createOfflineSnapshotStore({ dataDir, mimeFor });

    const snapshot = await store.create({
      projectId: 'project-1',
      projectRoot,
      entryPath: 'index.html',
      files: await fileEntries(projectRoot, [
        'index.html',
        'app.js',
        'assets/hero.png',
        'assets/bg.png',
        'icons.svg',
      ]),
    });

    const token = snapshot.token;
    const siteDir = path.join(dataDir, 'offline-snapshots', 'sites', token);
    const html = await readFile(path.join(siteDir, 'index.html'), 'utf8');
    expect(html).toContain('src = "/offline-snapshots/' + token + '/assets/hero.png?rev=2&dpr=2"');
    // Relative sprite references keep working unchanged; the legacy namespaced
    // spelling is rebased like `href`.
    expect(html).toContain('<use href="icons.svg#star">');
    expect(html).toContain('<use xlink:href="/offline-snapshots/' + token + '/icons.svg#bell">');
    // Structured data is not JavaScript and keeps its authored path.
    expect(html).toContain('"image":"/assets/hero.png"');

    const app = await readFile(path.join(siteDir, 'app.js'), 'utf8');
    expect(app).toContain('const bg = "/offline-snapshots/' + token + '/assets/bg.png";');
    // Concatenated fragments and object keys are code structure, not values.
    expect(app).toContain("const versioned = '/assets/' + name + '.png';");
    expect(app).toContain("const sizes = { '/assets/hero.png': [1, 2] };");
    expect(snapshot.warnings).toEqual([]);
  });

  it('does not rewrite non-URL strings that happen to match a snapshot file', async () => {
    const root = await makeTempRoot();
    const projectRoot = path.join(root, 'project');
    await mkdir(projectRoot, { recursive: true });
    await writeFile(path.join(projectRoot, 'index.html'), '<h1>Home</h1>', 'utf8');
    await writeFile(path.join(projectRoot, 'data.json'), '{"ok":true}', 'utf8');
    await writeFile(
      path.join(projectRoot, 'app.js'),
      'const section = "/index.html"; fetch("/data.json");',
      'utf8',
    );
    const store = createOfflineSnapshotStore({ dataDir: path.join(root, 'data'), mimeFor });

    const snapshot = await store.create({
      projectId: 'project-1',
      projectRoot,
      entryPath: 'index.html',
      files: await fileEntries(projectRoot, ['index.html', 'data.json', 'app.js']),
    });

    const script = await readFile(
      path.join(root, 'data', 'offline-snapshots', 'sites', snapshot.token, 'app.js'),
      'utf8',
    );
    expect(script).toContain("const section = \"/index.html\";");
    expect(script).toContain('/offline-snapshots/' + snapshot.token + '/data.json');
  });

  it('reuses an unexpired snapshot for the same project revision', async () => {
    const root = await makeTempRoot();
    const projectRoot = path.join(root, 'project');
    await mkdir(projectRoot, { recursive: true });
    await writeFile(path.join(projectRoot, 'index.html'), '<h1>Home</h1>', 'utf8');
    const store = createOfflineSnapshotStore({ dataDir: path.join(root, 'data'), mimeFor });
    const input = {
      projectId: 'project-1',
      projectRoot,
      entryPath: 'index.html',
      files: await fileEntries(projectRoot, ['index.html']),
    };

    const first = await store.create(input);
    const second = await store.create(input);

    expect(second.token).toBe(first.token);
    expect(second.entryUrl).toBe(first.entryUrl);
  });

  it('fails closed when a referenced local dependency is missing', async () => {
    const root = await makeTempRoot();
    const projectRoot = path.join(root, 'project');
    await mkdir(projectRoot, { recursive: true });
    await writeFile(path.join(projectRoot, 'index.html'), '<link rel="stylesheet" href="missing.css">', 'utf8');
    const store = createOfflineSnapshotStore({ dataDir: path.join(root, 'data'), mimeFor });

    await expect(store.create({
      projectId: 'project-1',
      projectRoot,
      entryPath: 'index.html',
      files: await fileEntries(projectRoot, ['index.html']),
    })).rejects.toMatchObject({
      status: 422,
      code: 'MISSING_LOCAL_DEPENDENCY',
    });
  });

  it('rewrites a local document base URL into the snapshot prefix', async () => {
    const root = await makeTempRoot();
    const projectRoot = path.join(root, 'project');
    await mkdir(path.join(projectRoot, 'app', 'styles'), { recursive: true });
    await writeFile(path.join(projectRoot, 'index.html'), '<base href="/app/"><link rel="stylesheet" href="styles/app.css"><a href="pricing.html">Pricing</a>', 'utf8');
    await writeFile(path.join(projectRoot, 'app', 'styles', 'app.css'), 'body{color:red}', 'utf8');
    await writeFile(path.join(projectRoot, 'app', 'pricing.html'), '<h1>Pricing</h1>', 'utf8');
    const store = createOfflineSnapshotStore({ dataDir: path.join(root, 'data'), mimeFor });

    const snapshot = await store.create({
      projectId: 'project-1',
      projectRoot,
      entryPath: 'index.html',
      files: await fileEntries(projectRoot, ['index.html', 'app/styles/app.css', 'app/pricing.html']),
    });

    const html = await readFile(path.join(root, 'data', 'offline-snapshots', 'sites', snapshot.token, 'index.html'), 'utf8');
    expect(html).toContain('<base href="/offline-snapshots/' + snapshot.token + '/app/">');
  });

  it('rewrites inline style blocks and @import from a root-anchored document', async () => {
    const root = await makeTempRoot();
    const projectRoot = path.join(root, 'project');
    await mkdir(path.join(projectRoot, 'styles'), { recursive: true });
    await mkdir(path.join(projectRoot, 'assets'), { recursive: true });
    await writeFile(
      path.join(projectRoot, 'index.html'),
      '<base href="/"><style>.hero{background:url(/assets/hero.png)}'
        + '@import "/styles/app.css";@import url("/styles/theme.css");</style><h1>Home</h1>',
      'utf8',
    );
    await writeFile(path.join(projectRoot, 'assets', 'hero.png'), 'png', 'utf8');
    await writeFile(path.join(projectRoot, 'styles', 'app.css'), 'body{color:red}', 'utf8');
    await writeFile(path.join(projectRoot, 'styles', 'theme.css'), 'body{margin:0}', 'utf8');
    const store = createOfflineSnapshotStore({ dataDir: path.join(root, 'data'), mimeFor });

    const snapshot = await store.create({
      projectId: 'project-1',
      projectRoot,
      entryPath: 'index.html',
      files: await fileEntries(projectRoot, [
        'index.html',
        'assets/hero.png',
        'styles/app.css',
        'styles/theme.css',
      ]),
    });

    const html = await readFile(
      path.join(root, 'data', 'offline-snapshots', 'sites', snapshot.token, 'index.html'),
      'utf8',
    );
    expect(html).toContain('<base href="/offline-snapshots/' + snapshot.token + '/">');
    expect(html).not.toContain('/offline-snapshots/' + snapshot.token + '//');
    expect(html).toContain('url("/offline-snapshots/' + snapshot.token + '/assets/hero.png")');
    expect(html).toContain('@import "/offline-snapshots/' + snapshot.token + '/styles/app.css"');
    expect(html).toContain('@import url("/offline-snapshots/' + snapshot.token + '/styles/theme.css")');
    // The `url()` form must not be rewritten twice into a bogus root reference.
    expect(snapshot.warnings.filter((warning) => warning.code === 'ROOT_REFERENCE_UNRESOLVED')).toEqual([]);
  });

  it('fails closed when an inline style block references a missing asset', async () => {
    const root = await makeTempRoot();
    const projectRoot = path.join(root, 'project');
    await mkdir(projectRoot, { recursive: true });
    await writeFile(
      path.join(projectRoot, 'index.html'),
      '<style>.hero{background:url(/assets/missing.png)}</style>',
      'utf8',
    );
    const store = createOfflineSnapshotStore({ dataDir: path.join(root, 'data'), mimeFor });

    await expect(store.create({
      projectId: 'project-1',
      projectRoot,
      entryPath: 'index.html',
      files: await fileEntries(projectRoot, ['index.html']),
    })).rejects.toMatchObject({
      status: 422,
      code: 'MISSING_LOCAL_DEPENDENCY',
      details: { dependency: 'assets/missing.png' },
    });
  });

  it('validates inline styles against an authored base and rewrites root refs', async () => {
    const root = await makeTempRoot();
    const dataDir = path.join(root, 'data');
    const projectRoot = path.join(root, 'project');
    await mkdir(path.join(projectRoot, 'app', 'images'), { recursive: true });
    await mkdir(path.join(projectRoot, 'app', 'styles'), { recursive: true });
    await mkdir(path.join(projectRoot, 'shared'), { recursive: true });
    await mkdir(path.join(projectRoot, 'docs'), { recursive: true });
    await writeFile(
      path.join(projectRoot, 'docs', 'index.html'),
      '<base href="/app/"><link rel="stylesheet" href="styles/app.css">'
        + '<style>body{background:url(images/bg.png)}.hero{background:url(/shared/hero.png)}</style>',
      'utf8',
    );
    await writeFile(path.join(projectRoot, 'app', 'styles', 'app.css'), 'body{color:red}', 'utf8');
    await writeFile(path.join(projectRoot, 'app', 'images', 'bg.png'), 'png', 'utf8');
    await writeFile(path.join(projectRoot, 'shared', 'hero.png'), 'png', 'utf8');
    const store = createOfflineSnapshotStore({ dataDir, mimeFor });

    const snapshot = await store.create({
      projectId: 'project-1',
      projectRoot,
      entryPath: 'docs/index.html',
      files: await fileEntries(projectRoot, [
        'docs/index.html',
        'app/styles/app.css',
        'app/images/bg.png',
        'shared/hero.png',
      ]),
    });

    const html = await readFile(
      path.join(dataDir, 'offline-snapshots', 'sites', snapshot.token, 'docs', 'index.html'),
      'utf8',
    );
    expect(html).toContain('<base href="/offline-snapshots/' + snapshot.token + '/app/">');
    expect(html).toContain('url(images/bg.png)');
    expect(html).toContain('/offline-snapshots/' + snapshot.token + '/shared/hero.png');
  });

  it('rejects path traversal and expired tokens', async () => {
    const root = await makeTempRoot();
    const dataDir = path.join(root, 'data');
    const projectRoot = path.join(root, 'project');
    await mkdir(projectRoot, { recursive: true });
    await writeFile(path.join(projectRoot, 'index.html'), '<h1>Home</h1>', 'utf8');
    let current = 1_000;
    const store = createOfflineSnapshotStore({
      dataDir,
      mimeFor,
      ttlMs: 100,
      now: () => current,
    });
    const snapshot = await store.create({
      projectId: 'project-1',
      projectRoot,
      entryPath: 'index.html',
      files: await fileEntries(projectRoot, ['index.html']),
    });

    await expect(store.resolve(snapshot.token, '../index.html')).rejects.toMatchObject({ status: 400 });
    current = 1_101;
    await expect(store.resolve(snapshot.token, 'index.html')).rejects.toMatchObject({ status: 410 });
  });

  it('rejects symbolic links instead of following them', async () => {
    const root = await makeTempRoot();
    const dataDir = path.join(root, 'data');
    const projectRoot = path.join(root, 'project');
    const outside = path.join(root, 'outside.txt');
    await mkdir(projectRoot, { recursive: true });
    await writeFile(path.join(projectRoot, 'index.html'), '<h1>Home</h1>', 'utf8');
    await writeFile(outside, 'secret', 'utf8');
    try {
      await symlink(outside, path.join(projectRoot, 'link.txt'));
    } catch (error) {
      // Creating symlinks on Windows requires Developer Mode or elevation.
      if ((error as NodeJS.ErrnoException).code === 'EPERM') return;
      throw error;
    }
    const store = createOfflineSnapshotStore({ dataDir, mimeFor });

    await expect(store.create({
      projectId: 'project-1',
      projectRoot,
      entryPath: 'index.html',
      files: await fileEntries(projectRoot, ['index.html', 'link.txt']),
    })).rejects.toBeInstanceOf(OfflineSnapshotError);
  });

  it('enforces file-count limits before copying', async () => {
    const root = await makeTempRoot();
    const projectRoot = path.join(root, 'project');
    await mkdir(projectRoot, { recursive: true });
    await writeFile(path.join(projectRoot, 'index.html'), '<h1>Home</h1>', 'utf8');
    await writeFile(path.join(projectRoot, 'extra.txt'), 'x', 'utf8');
    const store = createOfflineSnapshotStore({
      dataDir: path.join(root, 'data'),
      mimeFor,
      maxFiles: 1,
    });

    await expect(store.create({
      projectId: 'project-1',
      projectRoot,
      entryPath: 'index.html',
      files: await fileEntries(projectRoot, ['index.html', 'extra.txt']),
    })).rejects.toMatchObject({ status: 413 });
  });
});
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { localizeEscapingTemplateAssets } from '../../src/artifacts/template-assets.js';

const roots: string[] = [];

async function makeTempRoot(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'od-template-assets-'));
  roots.push(root);
  return root;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe('localizeEscapingTemplateAssets', () => {
  it('copies template assets that escaped the project root and rewrites refs', async () => {
    const root = await makeTempRoot();
    const projectRoot = path.join(root, 'project');
    const skillRoot = path.join(root, 'templates', 'html-ppt', 'templates', 'full-decks', 'pitch');
    const templateAssets = path.join(root, 'templates', 'html-ppt', 'assets');
    await mkdir(projectRoot, { recursive: true });
    await mkdir(skillRoot, { recursive: true });
    await mkdir(templateAssets, { recursive: true });
    await writeFile(path.join(templateAssets, 'theme.css'), 'body{color:red}', 'utf8');
    await writeFile(path.join(templateAssets, 'runtime.js'), 'console.log("runtime")', 'utf8');
    await writeFile(path.join(templateAssets, 'bg.png'), 'png', 'utf8');
    await writeFile(
      path.join(projectRoot, 'index.html'),
      '<!doctype html><html><body>'
        + '<link rel="stylesheet" href="../../../assets/theme.css">'
        + '<script src="../../../assets/runtime.js"></script>'
        + '<div style="background:url(../../../assets/bg.png)"></div>'
        + '<img src="../../../assets/missing.png">'
        + '</body></html>',
      'utf8',
    );

    const result = await localizeEscapingTemplateAssets({
      projectRoot,
      files: ['index.html'],
      searchRoots: [skillRoot],
    });

    const html = await readFile(path.join(projectRoot, 'index.html'), 'utf8');
    expect(html).not.toContain('../../../assets/theme.css');
    expect(html).not.toContain('../../../assets/runtime.js');
    expect(html).not.toContain('../../../assets/bg.png');
    expect(html).toContain('assets/_od/');
    expect(html).toContain('../../../assets/missing.png');
    expect(result.writtenPaths).toHaveLength(3);
    expect(result.warnings).toEqual(expect.arrayContaining([
      expect.objectContaining({ rawRef: '../../../assets/missing.png', reason: 'not_found' }),
    ]));
    for (const written of result.writtenPaths) {
      expect(await readFile(path.join(projectRoot, written), 'utf8')).toBeTruthy();
    }
  });

  it('rewrites escaping refs inside project CSS', async () => {
    const root = await makeTempRoot();
    const projectRoot = path.join(root, 'project');
    const skillRoot = path.join(root, 'template');
    await mkdir(path.join(projectRoot, 'styles'), { recursive: true });
    await mkdir(path.join(skillRoot, 'assets'), { recursive: true });
    await writeFile(path.join(skillRoot, 'assets', 'bg.png'), 'png', 'utf8');
    await writeFile(
      path.join(projectRoot, 'styles', 'app.css'),
      'body{background:url(../../../assets/bg.png)}',
      'utf8',
    );

    const result = await localizeEscapingTemplateAssets({
      projectRoot,
      files: ['styles/app.css'],
      searchRoots: [skillRoot],
    });

    const css = await readFile(path.join(projectRoot, 'styles', 'app.css'), 'utf8');
    expect(css).toContain('../assets/_od/');
    expect(css).not.toContain('../../../assets/bg.png');
    expect(result.writtenPaths).toHaveLength(1);
  });

  it('does not follow symlinked template assets', async () => {
    const root = await makeTempRoot();
    const projectRoot = path.join(root, 'project');
    const skillRoot = path.join(root, 'template');
    const outside = path.join(root, 'outside.js');
    await mkdir(projectRoot, { recursive: true });
    await mkdir(path.join(skillRoot, 'assets'), { recursive: true });
    await writeFile(outside, 'outside', 'utf8');
    await writeFile(
      path.join(projectRoot, 'index.html'),
      '<script src="../../../assets/link.js"></script>',
      'utf8',
    );
    try {
      await symlink(outside, path.join(skillRoot, 'assets', 'link.js'));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EPERM') return;
      throw error;
    }

    const result = await localizeEscapingTemplateAssets({
      projectRoot,
      files: ['index.html'],
      searchRoots: [skillRoot],
    });

    expect(result.writtenPaths).toEqual([]);
    expect(result.warnings.some((warning) => warning.reason === 'not_found')).toBe(true);
  });
});
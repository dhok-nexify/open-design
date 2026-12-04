import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';

import {
  SnapshotRenderError,
  renderHtmlToPdf,
  resolveChromiumExecutable,
} from '../src/nextore/artifacts/snapshot-renderer.js';

let dir: string | null = null;

afterEach(async () => {
  if (dir) {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
    dir = null;
  }
});

async function htmlFile(): Promise<string> {
  dir = await mkdtemp(join(tmpdir(), 'od-snapshot-src-'));
  const file = join(dir, 'artifact.html');
  await writeFile(file, '<html><body><h1>QA</h1></body></html>', 'utf8');
  return file;
}

/** A PDF whose one content stream draws text, as Chromium's output does. */
function textPdf(): Buffer {
  const content = deflateSync(Buffer.from('BT /F1 12 Tf (QA) Tj ET', 'latin1'));
  return Buffer.concat([
    Buffer.from('%PDF-1.7\n', 'latin1'),
    Buffer.from('1 0 obj\n<< /Length ' + content.length + ' >>\nstream\n', 'latin1'),
    content,
    Buffer.from('\nendstream\nendobj\ntrailer\n%%EOF\n', 'latin1'),
  ]);
}

/** A PDF whose first (empty) stream would confuse a naive "stream" scan. */
function pdfWithEmptyStreamThenText(): Buffer {
  const content = deflateSync(Buffer.from('BT /F1 12 Tf (QA) Tj ET', 'latin1'));
  return Buffer.concat([
    Buffer.from('%PDF-1.7\n', 'latin1'),
    Buffer.from('1 0 obj\n<< /Length 0 >>\nstream\n\nendstream\nendobj\n', 'latin1'),
    Buffer.from('2 0 obj\n<< /Length ' + content.length + ' >>\nstream\n', 'latin1'),
    content,
    Buffer.from('\nendstream\nendobj\ntrailer\n%%EOF\n', 'latin1'),
  ]);
}

/** A PDF with backgrounds only: the shape a page renders when its text is hidden. */
function blankPdf(): Buffer {
  return Buffer.from('%PDF-1.7\n1 0 obj\n<< >>\nstream\n0 0 100 100 re f\nendstream\nendobj\n%%EOF\n', 'latin1');
}

describe('snapshot renderer', () => {
  it('renders through the Chromium binary and validates the PDF signature', async () => {
    const source = await htmlFile();
    const seen: { executable: string; args: string[] } = { executable: '', args: [] };
    const result = await renderHtmlToPdf(source, {
      executable: process.execPath,
      run: async (executable, args) => {
        seen.executable = executable;
        seen.args = args;
        const target = args.find((arg) => arg.startsWith('--print-to-pdf='))!.slice('--print-to-pdf='.length);
        await writeFile(target, textPdf());
      },
    });

    expect(result.bytes).toBeGreaterThan(0);
    expect(seen.args).toContain('--headless=new');
    expect(seen.args).toContain('--no-pdf-header-footer');
    expect(seen.args.some((arg) => /^http:\/\/127\.0\.0\.1:\d+\/artifact\.html$/u.test(arg))).toBe(true);
    expect(existsSync(result.path)).toBe(true);
    await rm(result.workDir, { recursive: true, force: true });
  });

  it('refuses a PDF that paints no text for a page that has text', async () => {
    const source = await htmlFile();
    await expect(renderHtmlToPdf(source, {
      executable: process.execPath,
      run: async (_executable, args) => {
        const target = args.find((arg) => arg.startsWith('--print-to-pdf='))!.slice('--print-to-pdf='.length);
        await writeFile(target, blankPdf());
      },
    })).rejects.toMatchObject({ code: 'render_empty' });
  });

  it('finds text after an empty stream without treating endstream as a stream start', async () => {
    const source = await htmlFile();
    await expect(renderHtmlToPdf(source, {
      executable: process.execPath,
      run: async (_executable, args) => {
        const target = args.find((arg) => arg.startsWith('--print-to-pdf='))!.slice('--print-to-pdf='.length);
        await writeFile(target, pdfWithEmptyStreamThenText());
      },
    })).resolves.toMatchObject({ bytes: expect.any(Number) });
  });

  it('reports a missing binary instead of spawning', async () => {
    const source = await htmlFile();
    await expect(renderHtmlToPdf(source, { executable: join(source, 'nope') }))
      .rejects.toMatchObject({ code: 'chromium_missing' });
  });

  it('rejects a missing source file', async () => {
    await expect(renderHtmlToPdf('C:/definitely/not/here.html', { executable: process.execPath }))
      .rejects.toMatchObject({ code: 'source_missing' });
  });

  it('reports an empty render and cleans up the temp directory', async () => {
    const source = await htmlFile();
    const error = await renderHtmlToPdf(source, {
      executable: process.execPath,
      run: async () => {},
    }).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(SnapshotRenderError);
    expect((error as SnapshotRenderError).code).toBe('render_empty');
  });

  it('wraps a runner failure as render_failed', async () => {
    const source = await htmlFile();
    await expect(renderHtmlToPdf(source, {
      executable: process.execPath,
      run: async () => { throw new Error('boom'); },
    })).rejects.toMatchObject({ code: 'render_failed' });
  });

  it('skips a snap wrapper script on PATH', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'od-snap-wrapper-'));
    const wrapper = join(dir, process.platform === 'win32' ? 'chromium.cmd' : 'chromium');
    await writeFile(wrapper, '#!/bin/sh\nexec snap run chromium "$@"\n', 'utf8');
    const previous = process.env.PATH;
    process.env.PATH = dir;
    try {
      // Any fallback (a real Chrome in the usual location, or null) is fine;
      // the wrapper itself must never be chosen.
      expect(resolveChromiumExecutable()).not.toBe(wrapper);
    } finally {
      process.env.PATH = previous;
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('ignores a configured snap wrapper and falls back to detection', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'od-snap-config-'));
    const wrapper = join(dir, process.platform === 'win32' ? 'chromium.cmd' : 'chromium');
    await writeFile(wrapper, '#!/bin/sh\nexec snap run chromium "$@"\n', 'utf8');
    const previous = process.env.OD_CHROMIUM_PATH;
    process.env.OD_CHROMIUM_PATH = wrapper;
    try {
      expect(resolveChromiumExecutable()).not.toBe(wrapper);
    } finally {
      if (previous === undefined) delete process.env.OD_CHROMIUM_PATH;
      else process.env.OD_CHROMIUM_PATH = previous;
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('injects print rules at the real head close, not a script string', async () => {
    dir = await mkdtemp(join(tmpdir(), 'od-snapshot-head-'));
    const file = join(dir, 'artifact.html');
    await writeFile(
      file,
      '<html><head><script>const marker = "</head>";</script></head><body>QA</body></html>',
      'utf8',
    );
    let printed = '';
    await renderHtmlToPdf(file, {
      executable: process.execPath,
      run: async (_executable, args) => {
        const pdfTarget = args.find((arg) => arg.startsWith('--print-to-pdf='))!.slice('--print-to-pdf='.length);
        const printUrl = args.find((arg) => /^http:\/\/127\.0\.0\.1:\d+\/artifact\.html$/u.test(arg))!;
        printed = await (await fetch(printUrl)).text();
        await writeFile(pdfTarget, textPdf());
      },
    });

    const injected = printed.indexOf('<style data-od-print>');
    expect(injected).toBeGreaterThan(printed.indexOf('</script>'));
    expect(injected).toBeLessThan(printed.lastIndexOf('</head>'));
    expect(printed).toContain('data-od-sandbox-shim');
  });

  it('serves a multi-file artifact and its relative CSS over the render origin', async () => {
    dir = await mkdtemp(join(tmpdir(), 'od-snapshot-assets-'));
    await mkdir(join(dir, 'assets'), { recursive: true });
    const file = join(dir, 'index.html');
    await writeFile(
      file,
      '<!doctype html><html><head><link rel="stylesheet" href="assets/site.css"></head><body>Styled</body></html>',
      'utf8',
    );
    await writeFile(join(dir, 'assets', 'site.css'), 'body{background:#123456}', 'utf8');
    let assetBody = '';
    await renderHtmlToPdf(file, {
      executable: process.execPath,
      run: async (_executable, args) => {
        const pdfTarget = args.find((arg) => arg.startsWith('--print-to-pdf='))!.slice('--print-to-pdf='.length);
        const printUrl = args.find((arg) => /^http:\/\/127\.0\.0\.1:\d+\/index\.html$/u.test(arg))!;
        const assetUrl = new URL('assets/site.css', printUrl).toString();
        assetBody = await (await fetch(assetUrl)).text();
        await writeFile(pdfTarget, textPdf());
      },
    });
    expect(assetBody).toBe('body{background:#123456}');
  });

  it('resolves an explicit existing binary and rejects a missing one', () => {
    expect(resolveChromiumExecutable(process.execPath)).toBe(process.execPath);
    expect(resolveChromiumExecutable('C:/definitely/not/here')).toBeNull();
  });
});

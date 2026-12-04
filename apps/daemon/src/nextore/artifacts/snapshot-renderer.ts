import { spawn } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { inflateSync } from 'node:zlib';
import { createReadStream, existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { mkdir, mkdtemp, open, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';

import { findRealTagOffset, HTML_TAG_PATTERNS, endOfTag } from '@open-design/contracts/runtime/html-injection-points';
import { buildPreviewSandboxShim } from '@open-design/contracts/runtime/preview-guards';

/**
 * Headless HTML → PDF for the artifact snapshot representation (P04-S).
 *
 * The daemon has no renderer of its own: `/export/pdf-image` funnels into the
 * desktop Electron renderer and answers 501 in a bare daemon, and the platform
 * converter returns an empty stream for HTML (measured 2026-11-20). Chromium's
 * own `--print-to-pdf` is the same engine the desktop path uses, is BSD-3
 * licensed, and needs no npm dependency - only a Chromium binary on the host.
 */

export type SnapshotRenderErrorCode =
  | 'chromium_missing'
  | 'source_missing'
  | 'render_timeout'
  | 'render_failed'
  | 'render_empty';

export class SnapshotRenderError extends Error {
  constructor(readonly code: SnapshotRenderErrorCode, message: string) {
    super(message);
    this.name = 'SnapshotRenderError';
  }
}

/**
 * Whether any content stream draws glyphs.
 *
 * Chromium writes text as `Tj`/`TJ` operators. Inflating the streams is cheap
 * on a PDF of this size and needs no dependency; a failure to inflate a stream
 * is treated as "no evidence of text", never as evidence of text.
 */
function pdfHasTextOperators(pdf: Buffer): boolean {
  const raw = pdf.toString('latin1');
  // Do not match the "stream" suffix of "endstream". The previous marker did,
  // which could desynchronise the scan and report a styled PDF as empty.
  const marker = /(?<![A-Za-z])stream(?:\r\n|\n|\r)/g;
  let match: RegExpExecArray | null;
  while ((match = marker.exec(raw)) !== null) {
    if (raw.slice(match.index - 3, match.index) === 'end') continue;
    const start = match.index + match[0].length;
    const end = raw.indexOf('endstream', start);
    if (end < 0) break;
    try {
      const inflated = inflateSync(pdf.subarray(start, end)).toString('latin1');
      if (/(^|[^A-Za-z])T[jJ](\s|$)/.test(inflated)) return true;
    } catch {
      // Not a Flate stream (an image, a font); it cannot carry page text.
    }
    marker.lastIndex = end;
  }
  return false;
}

/** Whether the source page has text a reader would expect to see. */
function htmlHasVisibleText(html: string): boolean {
  const withoutCode = html
    .replace(/<script\b[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[\s\S]*?<\/style>/gi, ' ')
    .replace(/<svg\b[\s\S]*?<\/svg>/gi, ' ');
  return /[\p{L}\p{N}]/u.test(withoutCode.replace(/<[^>]*>/g, ' '));
}

export interface ChromiumRenderOptions {
  /** Explicit binary; otherwise OD_CHROMIUM_PATH, then a PATH/common-location lookup. */
  executable?: string | null;
  timeoutMs?: number;
  /** Print page size in CSS pixels; defaults to 1200 x 1600 (desktop width). */
  pageWidth?: number;
  pageHeight?: number;
  /**
   * Root that every relative asset URL is allowed to read. The snapshot route
   * passes the project root; a direct caller defaults to the HTML's directory.
   */
  projectRoot?: string;
  /** Containers without a user namespace need this; off unless asked for. */
  noSandbox?: boolean;
  log?: (message: string) => void;
  /** Test seam: replaces the child process with a stub. */
  run?: (executable: string, args: string[], timeoutMs: number, env?: NodeJS.ProcessEnv) => Promise<void>;
}

export interface RenderedPdf {
  path: string;
  bytes: number;
  /** Temp directory that owns `path`; the caller removes it when done. */
  workDir: string;
}

const SNAPSHOT_MIME_TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.cjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.pdf': 'application/pdf',
};

function snapshotMimeType(filePath: string): string {
  return SNAPSHOT_MIME_TYPES[extname(filePath).toLowerCase()] ?? 'application/octet-stream';
}

/** Names tried on PATH and in the usual install locations, in order. */
const BINARY_NAMES = [
  'chromium',
  'chromium-browser',
  'google-chrome',
  'google-chrome-stable',
  'chrome',
  'msedge',
];

/** Paths tried on Linux when nothing usable is on PATH (snap builds excluded). */
const LINUX_LOCATIONS = [
  '/usr/bin/google-chrome-stable',
  '/usr/bin/google-chrome',
  '/opt/google/chrome/chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
];

/**
 * The Ubuntu snap build cannot start under systemd ("cannot create
 * XDG_RUNTIME_DIR folder /run/user/<uid>/snap.chromium"), so it is never
 * chosen automatically - only through OD_CHROMIUM_PATH when an operator
 * insists.
 */
function isSnapBinary(candidate: string): boolean {
  try {
    if (realpathSync(candidate).startsWith('/snap/')) return true;
    // Ubuntu's /usr/bin/chromium-browser is a small wrapper script that execs
    // the snap, so its realpath is not under /snap/. Real browsers are large
    // binaries; anything script-sized that mentions snap is the wrapper.
    if (statSync(candidate).size < 64 * 1024) {
      return /snap/i.test(readFileSync(candidate, 'latin1').slice(0, 4096));
    }
    return false;
  } catch {
    return candidate.startsWith('/snap/');
  }
}

const WINDOWS_LOCATIONS = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
];

function fromPath(name: string): string | null {
  const pathValue = process.env.PATH ?? '';
  for (const dir of pathValue.split(delimiter)) {
    if (!dir) continue;
    const candidate = join(dir, name);
    if (existsSync(candidate) && !isSnapBinary(candidate)) return candidate;
  }
  return null;
}

/** Resolve a Chromium-family binary, or null when the host has none. */
export function resolveChromiumExecutable(explicit?: string | null): string | null {
  // An explicit caller-supplied path is strict: an unusable value is an error,
  // never a silent switch to something else.
  if (explicit !== undefined && explicit !== null) {
    const value = explicit.trim();
    if (!value) return null;
    return existsSync(value) && !isSnapBinary(value) ? value : null;
  }
  // The environment value is best-effort: earlier installs wrote the snap path
  // into designer.env, and a deb Chrome installed later must still take over
  // without editing the environment.
  const configured = (process.env.OD_CHROMIUM_PATH ?? '').trim();
  if (configured && existsSync(configured) && !isSnapBinary(configured)) return configured;
  // A real deb Chrome wins over PATH, because PATH on Ubuntu may only hold the
  // snap wrapper.
  if (process.platform === 'linux') {
    for (const candidate of LINUX_LOCATIONS) {
      if (existsSync(candidate) && !isSnapBinary(candidate)) return candidate;
    }
  }
  for (const name of BINARY_NAMES) {
    const found = fromPath(name);
    if (found) return found;
  }
  if (process.platform === 'win32') {
    for (const candidate of WINDOWS_LOCATIONS) {
      if (existsSync(candidate)) return candidate;
    }
  }
  return null;
}

function runChromium(
  executable: string,
  args: string[],
  timeoutMs: number,
  env?: NodeJS.ProcessEnv,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, {
      stdio: ['ignore', 'ignore', 'pipe'],
      ...(env ? { env } : {}),
    });
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new SnapshotRenderError('render_timeout',
        'Chromium did not finish the PDF within ' + timeoutMs + ' ms.'));
    }, timeoutMs);
    timer.unref?.();
    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderr.length < 4000) stderr += chunk.toString('utf8');
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(new SnapshotRenderError('render_failed', error.message));
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) { resolve(); return; }
      reject(new SnapshotRenderError('render_failed',
        'Chromium exited with code ' + code + ': ' + stderr.trim().slice(0, 400)));
    });
  });
}

/**
 * Render one HTML file to a PDF in a private temp directory.
 *
 * The caller owns `workDir` and must remove it (the daemon streams the file
 * then deletes it). Every failure is a SnapshotRenderError with a stable code,
 * so the API can answer 409/501 instead of a generic 500.
 */
export async function renderHtmlToPdf(
  htmlPath: string,
  options: ChromiumRenderOptions = {},
): Promise<RenderedPdf> {
  if (!existsSync(htmlPath)) {
    throw new SnapshotRenderError('source_missing', 'The artifact file does not exist.');
  }
  const executable = resolveChromiumExecutable(options.executable);
  if (!executable) {
    throw new SnapshotRenderError('chromium_missing',
      'No Chromium binary was found. Set OD_CHROMIUM_PATH to a headless Chrome/Chromium build.');
  }

  const workDir = await mkdtemp(join(tmpdir(), 'od-snapshot-'));
  const pdfPath = join(workDir, 'snapshot.pdf');
  const profileDir = join(workDir, 'profile');
  // The Ubuntu snap build refuses to start without a private XDG runtime dir
  // owned by the service user: "cannot create XDG_RUNTIME_DIR folder
  // /run/user/998/snap.chromium". Giving each render its own 0700 directory
  // keeps snap-confined Chromium working under systemd.
  const xdgDir = join(workDir, 'xdg');
  await mkdir(xdgDir, { recursive: true, mode: 0o700 }).catch(() => {});
  // Serve the project over loopback instead of opening a file:// URL. Chromium
  // restricts relative stylesheets, module scripts and fetches from file
  // documents even with --allow-file-access-from-files; an HTTP origin gives
  // the print copy the same asset resolution a reader gets, so a multi-file
  // prototype's PDF is styled rather than a bare shell.
  const projectRoot = resolve(options.projectRoot ?? dirname(htmlPath));
  const relativeHtmlPath = relative(projectRoot, htmlPath);
  if (!relativeHtmlPath || relativeHtmlPath.startsWith('..') || isAbsolute(relativeHtmlPath)) {
    throw new SnapshotRenderError('source_missing', 'The artifact file is outside its project root.');
  }
  const printUrlPath = '/' + relativeHtmlPath.split(sep).map(encodeURIComponent).join('/');

  // A page the width of the design (nothing clipped or scaled), no browser
  // header/footer, and exact colours (artifacts use gradients and dark
  // surfaces). Relative URLs now resolve against the loopback URL, so no
  // <base> override is needed.
  const pageWidth = options.pageWidth ?? 1200;
  const pageHeight = options.pageHeight ?? 1600;
  const printCss = '<style data-od-print>@page{size:' + pageWidth + 'px ' + pageHeight
    + 'px;margin:0}html,body{margin:0!important;padding:0!important;background:#fff!important}'
    + '*{-webkit-print-color-adjust:exact!important;print-color-adjust:exact!important}</style>';
  let sourceHtml = await readFile(htmlPath, 'utf8');
  const headClose = findRealTagOffset(sourceHtml, HTML_TAG_PATTERNS.headClose);
  sourceHtml = headClose >= 0
    ? sourceHtml.slice(0, headClose) + printCss + sourceHtml.slice(headClose)
    : printCss + sourceHtml;

  // The print page is a fresh origin. Some client-rendered prototypes access
  // localStorage at module scope; headless Chromium can make that throw and the
  // app then never paints. Install the same inert storage/history shim the
  // sandboxed preview uses before any authored script runs.
  const sandboxShim = buildPreviewSandboxShim();
  const headOpen = findRealTagOffset(sourceHtml, HTML_TAG_PATTERNS.headOpen);
  if (headOpen >= 0) {
    const headEnd = endOfTag(sourceHtml, headOpen);
    if (headEnd >= 0) {
      sourceHtml = sourceHtml.slice(0, headEnd + 1) + sandboxShim + sourceHtml.slice(headEnd + 1);
    }
  } else {
    const doctype = /^\s*<!doctype[^>]*>/iu.exec(sourceHtml);
    const offset = doctype ? doctype[0].length : 0;
    sourceHtml = sourceHtml.slice(0, offset) + sandboxShim + sourceHtml.slice(offset);
  }

  let snapshotServer: Server | null = createServer(async (request, response) => {
    try {
      const requestPath = decodeURIComponent(
        new URL(request.url ?? '/', 'http://127.0.0.1').pathname,
      );
      if (requestPath === printUrlPath) {
        options.log?.('snapshot document ' + requestPath);
        const body = Buffer.from(sourceHtml, 'utf8');
        response.writeHead(200, {
          'content-type': 'text/html; charset=utf-8',
          'content-length': String(body.length),
        });
        response.end(request.method === 'HEAD' ? undefined : body);
        return;
      }
      const requested = requestPath.replace(/^\/+/, '');
      const absolute = resolve(projectRoot, requested);
      if (absolute !== projectRoot && !absolute.startsWith(projectRoot + sep)) {
        response.writeHead(404).end();
        return;
      }
      const info = await stat(absolute);
      if (!info.isFile()) {
        options.log?.('snapshot missing ' + requestPath);
        response.writeHead(404).end();
        return;
      }
      options.log?.('snapshot asset ' + requestPath);
      response.writeHead(200, {
        'content-type': snapshotMimeType(absolute),
        'content-length': String(info.size),
      });
      if (request.method === 'HEAD') {
        response.end();
        return;
      }
      createReadStream(absolute).pipe(response);
    } catch {
      if (!response.headersSent) response.writeHead(404);
      response.end();
    }
  });
  await new Promise<void>((resolveListen, rejectListen) => {
    snapshotServer!.once('error', rejectListen);
    snapshotServer!.listen(0, '127.0.0.1', () => resolveListen());
  });
  const serverAddress = snapshotServer.address();
  if (!serverAddress || typeof serverAddress === 'string') {
    snapshotServer.close();
    await rm(workDir, { recursive: true, force: true }).catch(() => {});
    throw new SnapshotRenderError('render_failed', 'The snapshot asset server did not bind a port.');
  }
  const targetUrl = 'http://127.0.0.1:' + serverAddress.port + printUrlPath;
  const closeServer = async (): Promise<void> => {
    const active = snapshotServer;
    snapshotServer = null;
    if (!active) return;
    active.closeAllConnections?.();
    await new Promise<void>((resolveClose) => active.close(() => resolveClose()));
  };

  const args = [
    '--headless=new',
    '--disable-gpu',
    '--hide-scrollbars',
    '--no-pdf-header-footer',
    '--print-to-pdf-no-header',
    '--disable-extensions',
    '--user-data-dir=' + profileDir,
    // Client-rendered prototypes need more than the raw document load before
    // their first view exists. Give scripts/fonts a real window to settle.
    '--virtual-time-budget=15000',
    '--run-all-compositor-stages-before-draw',
    '--print-to-pdf=' + pdfPath,
    ...((options.noSandbox ?? process.env.OD_CHROMIUM_NO_SANDBOX === '1') ? ['--no-sandbox'] : []),
    targetUrl,
  ];

  try {
    const run = options.run ?? runChromium;
    const childEnv: NodeJS.ProcessEnv = { ...process.env, XDG_RUNTIME_DIR: xdgDir };
    await run(executable, args, options.timeoutMs ?? 60_000, childEnv);
    const info = await stat(pdfPath).catch(() => null);
    if (!info || info.size === 0) {
      throw new SnapshotRenderError('render_empty', 'Chromium produced an empty PDF.');
    }
    const handle = await open(pdfPath, 'r');
    try {
      const head = Buffer.alloc(5);
      await handle.read(head, 0, 5, 0);
      if (head.toString('latin1') !== '%PDF-') {
        throw new SnapshotRenderError('render_empty', 'Chromium produced a non-PDF file.');
      }
    } finally {
      await handle.close();
    }
    // A PDF header proves Chromium wrote a file, not that the page painted. A
    // page whose text is hidden at print time (client-side rendering that never
    // ran, reveal animations still at opacity 0, a gate screen) yields a valid
    // but blank document that looks like a broken share to the recipient.
    if (!pdfHasTextOperators(await readFile(pdfPath)) && htmlHasVisibleText(sourceHtml)) {
      throw new SnapshotRenderError(
        'render_empty',
        'The rendered page contains no text. The artifact likely relies on client-side rendering or animations that did not finish; publish the source again and retry.',
      );
    }
    await closeServer();
    return { path: pdfPath, bytes: info.size, workDir };
  } catch (error) {
    await closeServer().catch(() => {});
    await rm(workDir, { recursive: true, force: true }).catch(() => {});
    if (error instanceof SnapshotRenderError) throw error;
    throw new SnapshotRenderError('render_failed',
      error instanceof Error ? error.message : 'Snapshot rendering failed.');
  }
}

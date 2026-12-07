import path from 'node:path';

import { load } from 'cheerio';
import {
  HTML_TAG_PATTERNS,
  endOfTag,
  findRealTagOffset,
} from '@open-design/contracts/runtime/html-injection-points';

import { rewriteCssReferences, rewriteEntryHtmlReferences } from '../deploy.js';
import {
  collectJavaScriptUrlReferences,
  rewriteInlineJavaScriptUrls,
  rewriteJavaScriptUrls,
} from './javascript-url-rewriter.js';

export type PreviewReferenceKind =
  | 'local'
  | 'external'
  | 'data'
  | 'dynamic'
  | 'invalid'
  | 'missing';

export type PreviewReferenceContext =
  | 'html'
  | 'css'
  | 'js'
  | 'svg'
  | 'base'
  | 'navigation';

export interface PreviewReference {
  raw: string;
  ownerFile: string;
  context: PreviewReferenceContext;
  kind: PreviewReferenceKind;
  projectPath?: string;
  suffix?: string;
  line?: number;
}

export interface PreviewReferenceReport {
  entryFile: string;
  references: PreviewReference[];
  external: string[];
  dynamic: string[];
  missing: PreviewReference[];
  invalid: PreviewReference[];
  warnings: string[];
  recommendedTransport: 'url-load' | 'inline' | 'snapshot' | 'powered';
  multiPage: boolean;
  requiresPoweredPreview: boolean;
}

export interface NormalizePreviewOptions {
  html: string;
  ownerFile: string;
  /** Absolute preview root ending in `/`, e.g. `/api/projects/p/preview/s/`. */
  scopeRoot: string;
  injectBase?: boolean;
}

export interface NormalizePreviewResult {
  html: string;
  baseHref: string | null;
  preservedExternalBase: boolean;
}

const HTML_REFERENCE_SELECTOR = '[src], [href], [xlink\\:href], [poster], [data], [action], [formaction], [srcset], [style]';
const HTML_REFERENCE_ATTRIBUTES = ['src', 'href', 'xlink:href', 'poster', 'data', 'action', 'formaction'] as const;
const CSS_URL_RE = /url\(\s*(['"]?)([^'")]+)\1\s*\)/giu;
const CSS_IMPORT_RE = /@import\s+(?:url\(\s*)?(['"]?)([^'")\s;]+)\1/giu;
const TEXT_EXTENSIONS = new Set(['.html', '.htm', '.css', '.js', '.mjs', '.cjs', '.svg']);
const MAX_REPORT_FILES = 200;
const MAX_REPORT_DEPTH = 4;

function encodeUrlPath(value: string): string {
  return value.split('/').map((segment) => encodeURIComponent(segment)).join('/');
}

function splitSuffix(raw: string): { pathname: string; suffix: string } {
  const match = /^([^?#]*)([?#].*)?$/u.exec(raw);
  return {
    pathname: match?.[1] ?? raw,
    suffix: match?.[2] ?? '',
  };
}

function safeDecode(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

function isExternalReference(raw: string): boolean {
  return /^(?:[a-z][a-z0-9+.-]*:|\/\/)/iu.test(raw);
}

function isNonFileReference(raw: string): boolean {
  return /^(?:data|blob|about|mailto|tel|javascript):/iu.test(raw) || raw.startsWith('#') || raw.startsWith('?');
}

function isDynamicReference(raw: string): boolean {
  return /\$\{|\{\{|\}\}/u.test(raw);
}

function ownerDirectory(file: string): string {
  const dir = path.posix.dirname(file);
  return dir === '.' ? '' : dir;
}

function readAuthoredBase(html: string): string | null {
  const offset = findRealTagOffset(html, /<base(?=[\t\n\f\r />])/iu);
  if (offset < 0) return null;
  const end = endOfTag(html, offset);
  if (end <= offset) return null;
  const tag = html.slice(offset, end + 1);
  const match = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/iu.exec(tag);
  return (match?.[1] ?? match?.[2] ?? match?.[3] ?? '').trim() || null;
}

function resolveBaseDirectory(ownerFile: string, baseHref: string | null): string | null {
  if (!baseHref || isExternalReference(baseHref)) return null;
  const { pathname } = splitSuffix(baseHref);
  const decoded = safeDecode(pathname);
  if (decoded === null) return null;
  const isDirectory = decoded.endsWith('/');
  const basePath = isDirectory ? decoded : path.posix.dirname(decoded) + '/';
  const resolved = basePath.startsWith('/')
    ? basePath.replace(/^\/+/u, '')
    : path.posix.normalize(path.posix.join(ownerDirectory(ownerFile), basePath));
  if (resolved.startsWith('..')) return null;
  return resolved.replace(/\/+$/u, '');
}

function injectOrReplaceBase(html: string, baseHref: string): string {
  const safe = baseHref.replace(/"/g, '&quot;');
  const tag = '<base href="' + safe + '">';
  const baseOffset = findRealTagOffset(html, /<base(?=[\t\n\f\r />])/iu);
  if (baseOffset >= 0) {
    const baseEnd = endOfTag(html, baseOffset);
    if (baseEnd > baseOffset) return html.slice(0, baseOffset) + tag + html.slice(baseEnd + 1);
  }
  const headOpen = findRealTagOffset(html, HTML_TAG_PATTERNS.headOpen);
  if (headOpen >= 0) {
    const headEnd = endOfTag(html, headOpen);
    if (headEnd >= 0) return html.slice(0, headEnd + 1) + tag + html.slice(headEnd + 1);
  }
  const doctype = /^\s*<!doctype[^>]*>/iu.exec(html);
  const offset = doctype ? doctype[0].length : 0;
  return html.slice(0, offset) + tag + html.slice(offset);
}

/**
 * Normalize one HTML document for an opaque-origin preview scope.
 *
 * The authored base (or the owner directory when none exists) is the single
 * authority for relative URLs. Root-relative URLs are rebased relative to that
 * base so the injected scope base resolves them correctly. Inline JavaScript
 * URL literals are rewritten through the shared URL-context rewriter.
 */
export function normalizePreviewHtml(options: NormalizePreviewOptions): NormalizePreviewResult {
  const authoredBase = readAuthoredBase(options.html);
  if (authoredBase && isExternalReference(authoredBase)) {
    return { html: options.html, baseHref: authoredBase, preservedExternalBase: true };
  }
  const baseDir = resolveBaseDirectory(options.ownerFile, authoredBase) ?? ownerDirectory(options.ownerFile);
  const outputBase = baseDir;
  let html = rewriteEntryHtmlReferences(options.html, baseDir, {
    outputBase,
    rewriteNavigation: true,
  });
  const scopePrefix = options.scopeRoot.replace(/\/+$/u, '');
  html = rewriteInlineJavaScriptUrls(
    html,
    options.ownerFile,
    new Set(),
    scopePrefix,
    [],
    { allowUnknownRoot: true },
  );
  const baseHref = options.scopeRoot + encodeUrlPath(baseDir ? baseDir + '/' : '');
  if (options.injectBase !== false) html = injectOrReplaceBase(html, baseHref);
  return { html, baseHref, preservedExternalBase: false };
}

export function normalizePreviewCss(css: string, ownerFile: string): string {
  const dir = ownerDirectory(ownerFile);
  return rewriteCssReferences(css, dir, { outputBase: dir });
}

export function normalizePreviewJavaScript(source: string, ownerFile: string, scopeRoot: string): string {
  return rewriteJavaScriptUrls(
    source,
    ownerFile,
    new Set(),
    scopeRoot.replace(/\/+$/u, ''),
    [],
    { allowUnknownRoot: true },
  );
}

function collectDynamicJavaScriptReferences(source: string): string[] {
  const refs: string[] = [];
  for (const match of source.matchAll(/[\u0060'"]([^\u0060'"]*\$\{[^\u0060'"]*)[\u0060'"]/gu)) {
    const raw = (match[1] ?? '').trim();
    if (raw.startsWith('/') || raw.startsWith('./') || raw.startsWith('../')) refs.push(raw);
  }
  return refs;
}

function collectCssReferences(css: string): string[] {
  const refs: string[] = [];
  for (const match of css.matchAll(CSS_URL_RE)) {
    if (match[2]) refs.push(match[2]);
  }
  for (const match of css.matchAll(CSS_IMPORT_RE)) {
    if (match[2]) refs.push(match[2]);
  }
  return refs;
}

function classifyReference(
  raw: string,
  ownerFile: string,
  baseDir: string,
  context: PreviewReferenceContext,
): PreviewReference {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('?')) {
    return { raw: trimmed, ownerFile, context, kind: 'data' };
  }
  if (isDynamicReference(trimmed)) {
    return { raw: trimmed, ownerFile, context, kind: 'dynamic' };
  }
  if (isExternalReference(trimmed)) {
    return { raw: trimmed, ownerFile, context, kind: 'external' };
  }
  if (isNonFileReference(trimmed)) {
    return { raw: trimmed, ownerFile, context, kind: 'data' };
  }
  const { pathname, suffix } = splitSuffix(trimmed);
  const decoded = safeDecode(pathname);
  if (decoded === null) {
    return { raw: trimmed, ownerFile, context, kind: 'invalid' };
  }
  const projectPath = decoded.startsWith('/')
    ? path.posix.normalize(decoded).replace(/^\/+/u, '')
    : path.posix.normalize(path.posix.join(baseDir, decoded));
  if (!projectPath || projectPath === '..' || projectPath.startsWith('../') || path.posix.isAbsolute(projectPath)) {
    return { raw: trimmed, ownerFile, context, kind: 'invalid' };
  }
  return { raw: trimmed, ownerFile, context, kind: 'local', projectPath, suffix };
}

function htmlNeedsPoweredPreview(source: string): boolean {
  return /\bSharedArrayBuffer\b/u.test(source)
    || /\bnew\s+(?:Worker|SharedWorker)\s*\(/u.test(source)
    || /\bimportScripts\s*\(/u.test(source)
    || /\bWebAssembly\s*\.\s*(?:instantiateStreaming|compileStreaming)\b/u.test(source)
    || /\.wasm\b/u.test(source)
    || /getContext\s*\(\s*["'`]webgl2["'`]/u.test(source)
    || /\bOffscreenCanvas\b/u.test(source)
    || /\bnavigator\s*\.\s*gpu\b/u.test(source);
}

export interface BuildPreviewReferenceReportOptions {
  entryFile: string;
  html: string;
  resolveProjectPath: (projectPath: string) => Promise<boolean>;
  readProjectText?: (projectPath: string) => Promise<string | null>;
  /** Extra document roots for script strings that run against a page URL. */
  documentDirs?: string[];
}

/**
 * Build the reference report behind the preview summary header and the
 * `/preview-report` endpoint. The walk is bounded; dynamic/computed references
 * are recorded as `dynamic` rather than being guessed as missing files.
 */
export async function buildPreviewReferenceReport(
  options: BuildPreviewReferenceReportOptions,
): Promise<PreviewReferenceReport> {
  const references: PreviewReference[] = [];
  const warnings: string[] = [];
  // Powered-preview markers can live in external scripts (a Worker created by
  // app.js is invisible in the entry HTML). Aggregate every script the graph
  // reads so the transport decision matches the real document.
  let linkedScriptNeedsPoweredPreview = false;
  const visited = new Set<string>();
  const authoredBase = readAuthoredBase(options.html);
  const entryBase = resolveBaseDirectory(options.entryFile, authoredBase) ?? ownerDirectory(options.entryFile);
  const documentDirs = new Set<string>(['', ownerDirectory(options.entryFile), ...(options.documentDirs ?? [])]);

  const add = async (
    raw: string,
    ownerFile: string,
    baseDir: string,
    context: PreviewReferenceContext,
  ): Promise<void> => {
    const ref = classifyReference(raw, ownerFile, baseDir, context);
    if (ref.kind === 'local' && ref.projectPath) {
      if (await options.resolveProjectPath(ref.projectPath)) ref.kind = 'local';
      else ref.kind = 'missing';
    }
    references.push(ref);
  };

  const $ = load(options.html);
  for (const node of $(HTML_REFERENCE_SELECTOR).toArray()) {
    const attrs = node.attribs ?? {};
    for (const name of HTML_REFERENCE_ATTRIBUTES) {
      const value = attrs[name];
      if (value) await add(value, options.entryFile, entryBase, name === 'href' || name === 'xlink:href' ? 'html' : 'html');
    }
    const srcset = attrs.srcset;
    if (srcset) {
      for (const candidate of srcset.split(',')) {
        const ref = candidate.trim().split(/\s+/u)[0];
        if (ref) await add(ref, options.entryFile, entryBase, 'html');
      }
    }
    const style = attrs.style;
    if (style) {
      for (const ref of collectCssReferences(style)) await add(ref, options.entryFile, entryBase, 'css');
    }
  }
  for (const node of $('style').toArray()) {
    for (const ref of collectCssReferences($(node).text())) {
      await add(ref, options.entryFile, entryBase, 'css');
    }
  }
  for (const node of $('script').toArray()) {
    const element = $(node);
    if (element.attr('src')) continue;
    const body = element.text();
    if (!body || Buffer.byteLength(body, 'utf8') > 2 * 1024 * 1024) continue;
    if (htmlNeedsPoweredPreview(body)) linkedScriptNeedsPoweredPreview = true;
    for (const ref of collectJavaScriptUrlReferences(body)) {
      await add(
        ref.ref,
        options.entryFile,
        ref.relativeTo === 'script' ? ownerDirectory(options.entryFile) : entryBase,
        'js',
      );
    }
    for (const ref of collectDynamicJavaScriptReferences(body)) {
      await add(ref, options.entryFile, entryBase, 'js');
    }
  }

  // Follow local CSS/JS references so the report sees the same graph the
  // preview serves, not just the entry document's own tags.
  const queue: string[] = [];
  const enqueue = (ref: PreviewReference) => {
    if (ref.kind !== 'local' || !ref.projectPath) return;
    if (!TEXT_EXTENSIONS.has(path.posix.extname(ref.projectPath).toLowerCase())) return;
    if (visited.has(ref.projectPath) || visited.size >= MAX_REPORT_FILES) return;
    visited.add(ref.projectPath);
    queue.push(ref.projectPath);
  };
  references.forEach(enqueue);
  let depth = 0;
  while (queue.length > 0 && depth < MAX_REPORT_DEPTH) {
    const next = queue.splice(0, queue.length);
    for (const projectPath of next) {
      if (!options.readProjectText) continue;
      const ext = path.posix.extname(projectPath).toLowerCase();
      let text: string | null = null;
      try {
        text = await options.readProjectText(projectPath);
      } catch {
        text = null;
      }
      if (text === null) continue;
      if (ext === '.css') {
        for (const raw of collectCssReferences(text)) {
          const before = references.length;
          await add(raw, projectPath, ownerDirectory(projectPath), 'css');
          for (const ref of references.slice(before)) enqueue(ref);
        }
      } else if (ext === '.js' || ext === '.mjs' || ext === '.cjs') {
        if (htmlNeedsPoweredPreview(text)) linkedScriptNeedsPoweredPreview = true;
        for (const ref of collectJavaScriptUrlReferences(text)) {
          const before = references.length;
          await add(
            ref.ref,
            projectPath,
            ref.relativeTo === 'script' ? ownerDirectory(projectPath) : ownerDirectory(projectPath),
            'js',
          );
          for (const item of references.slice(before)) enqueue(item);
        }
        for (const documentDir of documentDirs) {
          const before = references.length;
          for (const ref of collectJavaScriptUrlReferences(text)) {
            if (ref.relativeTo !== 'document') continue;
            await add(ref.ref, projectPath, documentDir, 'js');
          }
          for (const item of references.slice(before)) enqueue(item);
        }
        for (const ref of collectDynamicJavaScriptReferences(text)) {
          await add(ref, projectPath, ownerDirectory(projectPath), 'js');
        }
      }
    }
    depth += 1;
  }

  const external = [...new Set(references.filter((ref) => ref.kind === 'external').map((ref) => ref.raw))];
  const dynamic = [...new Set(references.filter((ref) => ref.kind === 'dynamic').map((ref) => ref.raw))];
  const missing = references.filter((ref) => ref.kind === 'missing');
  const invalid = references.filter((ref) => ref.kind === 'invalid');
  const multiPage = references.some((ref) => (
    (ref.context === 'html' || ref.context === 'navigation')
    && ref.kind === 'local'
    && /\.html?$/iu.test(ref.raw.split(/[?#]/u, 1)[0] ?? '')
  ));
  const hasWorker = references.some((ref) => ref.context === 'js' && /\bworker\b/iu.test(ref.raw));
  const requiresPoweredPreview = htmlNeedsPoweredPreview(options.html)
    || linkedScriptNeedsPoweredPreview
    || hasWorker
    || references.some((ref) => /\.wasm(?:[?#]|$)/iu.test(ref.raw));
  const recommendedTransport = requiresPoweredPreview
    ? 'powered'
    : multiPage
      ? 'snapshot'
      : references.some((ref) => ref.kind === 'missing' || ref.kind === 'invalid')
        ? 'inline'
        : 'url-load';
  return {
    entryFile: options.entryFile,
    references,
    external,
    dynamic,
    missing,
    invalid,
    warnings,
    recommendedTransport,
    multiPage,
    requiresPoweredPreview,
  };
}

export function previewReportSummary(report: PreviewReferenceReport): string {
  return [
    'missing=' + report.missing.length,
    'invalid=' + report.invalid.length,
    'external=' + report.external.length,
    'dynamic=' + report.dynamic.length,
    'transport=' + report.recommendedTransport,
    'powered=' + (report.requiresPoweredPreview ? '1' : '0'),
  ].join(';');
}
import { createHash, randomBytes } from 'node:crypto';
import {
  copyFile,
  lstat,
  mkdir,
  readFile,
  readdir,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import path from 'node:path';
import { parse } from '@babel/parser';
import { load } from 'cheerio';
import postcss, { type AtRule, type Declaration, type Root } from 'postcss';

/**
 * URL prefix for immutable, token-scoped project snapshots served by the
 * daemon. The prefix deliberately lives outside `/api` so sandboxed artifact
 * iframes (`Origin: null`) can load CSS/JS/fonts without the API origin guard
 * rejecting their requests.
 */
export const OFFLINE_SNAPSHOT_URL_PREFIX = '/offline-snapshots';

const META_DIR = 'meta';
const SITES_DIR = 'sites';
const DEFAULT_TTL_MS = 30 * 60 * 1000;
const DEFAULT_MAX_FILES = 10_000;
const DEFAULT_MAX_TOTAL_BYTES = 500 * 1024 * 1024;
const TOKEN_RE = /^[A-Za-z0-9_-]{24,80}$/u;
const REWRITABLE_HTML_FILE_RE = /\.html?$/iu;
const REWRITABLE_CSS_FILE_RE = /\.css$/iu;
const REWRITABLE_JS_FILE_RE = /\.[cm]?[jt]sx?$/iu;
// `xlink:href` is the legacy spelling of an SVG asset reference; DOM attribute
// names keep the colon, so it has to be listed separately.
const HTML_REFERENCE_SELECTOR = '[src], [href], [xlink\\:href], [poster], [data], [action], [srcset], [style]';
const HTML_REFERENCE_ATTRIBUTES = ['src', 'href', 'xlink:href', 'poster', 'data', 'action'] as const;

// A snapshot document runs in an opaque-origin iframe. Storage APIs and
// history.pushState can throw there before the artifact's own scripts run.
// This shim is intentionally narrower than the srcDoc guard: it must not block
// native form submission, because multi-page snapshots allow forms to navigate.
const SNAPSHOT_SUPPORT_SCRIPT = `<script data-od-snapshot-shim>(function(){
  function makeStore(){
    var data = {};
    var api = {
      getItem: function(k){ return Object.prototype.hasOwnProperty.call(data, k) ? data[k] : null; },
      setItem: function(k, v){ data[k] = String(v); },
      removeItem: function(k){ delete data[k]; },
      clear: function(){ data = {}; },
      key: function(i){ return Object.keys(data)[i] || null; }
    };
    Object.defineProperty(api, 'length', { get: function(){ return Object.keys(data).length; } });
    return api;
  }
  function tryShim(name){
    var works = false;
    try { works = !!window[name] && typeof window[name].getItem === 'function'; void window[name].length; }
    catch (_) { works = false; }
    if (works) return;
    try { Object.defineProperty(window, name, { configurable: true, value: makeStore() }); }
    catch (_) { try { window[name] = makeStore(); } catch (__) {} }
  }
  tryShim('localStorage');
  tryShim('sessionStorage');
  function shimHistory(name){
    try {
      var h = window.history;
      var original = h && h[name];
      if (typeof original !== 'function') return;
      h[name] = function(state, title, url){
        try { return original.call(h, state, title, url); }
        catch (_) { return undefined; }
      };
    } catch (_) {}
  }
  shimHistory('pushState');
  shimHistory('replaceState');
})();</script>`;

export type OfflineSnapshotWarningCode =
  | 'DYNAMIC_REFERENCE_UNVERIFIED'
  | 'EXTERNAL_DEPENDENCY_DETECTED'
  | 'ROOT_REFERENCE_UNRESOLVED';

export interface OfflineSnapshotWarning {
  code: OfflineSnapshotWarningCode;
  message: string;
  file?: string;
  rawRef?: string;
}

export interface OfflineSnapshotMeta {
  token: string;
  signature: string;
  projectId: string;
  entryPath: string;
  files: string[];
  warnings: OfflineSnapshotWarning[];
  createdAt: number;
  expiresAt: number;
  totalBytes: number;
}

export interface OfflineSnapshotFile {
  path: string;
  size: number;
  mtime?: number;
}

export interface OfflineSnapshotCreateInput {
  projectId: string;
  projectRoot: string;
  entryPath: string;
  files: OfflineSnapshotFile[];
}

export interface OfflineSnapshotCreateResult {
  token: string;
  entryUrl: string;
  expiresAt: string;
  files: string[];
  warnings: OfflineSnapshotWarning[];
}

export interface OfflineSnapshotResolvedFile {
  absolutePath: string;
  mime: string;
  size: number;
}

export class OfflineSnapshotError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code: string,
    public readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'OfflineSnapshotError';
  }
}

export interface OfflineSnapshotStore {
  create(input: OfflineSnapshotCreateInput): Promise<OfflineSnapshotCreateResult>;
  resolve(token: string, requestPath: string): Promise<OfflineSnapshotResolvedFile>;
  cleanupExpired(): Promise<void>;
}

export interface OfflineSnapshotStoreOptions {
  dataDir: string;
  mimeFor: (relativePath: string) => string;
  ttlMs?: number;
  maxFiles?: number;
  maxTotalBytes?: number;
  now?: () => number;
}

function isInside(root: string, candidate: string): boolean {
  const normalizedRoot = path.resolve(root);
  const normalizedCandidate = path.resolve(candidate);
  return normalizedCandidate === normalizedRoot
    || normalizedCandidate.startsWith(normalizedRoot + path.sep);
}

function safeDecode(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

function encodeUrlPath(value: string): string {
  return value.split('/').map((segment) => encodeURIComponent(segment)).join('/');
}

function splitQueryHash(value: string): { pathname: string; suffix: string } {
  const match = /^([^?#]*)([?#].*)?$/u.exec(value);
  return {
    pathname: match?.[1] ?? value,
    suffix: match?.[2] ?? '',
  };
}

function isExternalReference(value: string): boolean {
  return /^(?:[a-z][a-z0-9+.-]*:|\/\/)/iu.test(value);
}

function isSnapshotExcludedReference(value: string): boolean {
  return /^\/(?:api|artifacts|frames|vendor)(?:\/|$)/u.test(value);
}

function pushWarning(
  warnings: OfflineSnapshotWarning[],
  warning: OfflineSnapshotWarning,
): void {
  const key = warning.code + '\u0000' + (warning.file ?? '') + '\u0000' + (warning.rawRef ?? '');
  if (warnings.some((existing) => (
    existing.code + '\u0000' + (existing.file ?? '') + '\u0000' + (existing.rawRef ?? '')
  ) === key)) return;
  warnings.push(warning);
}

async function rewriteRootReference(
  value: string,
  filePath: string,
  siteDir: string,
  urlPrefix: string,
  warnings: OfflineSnapshotWarning[],
): Promise<string> {
  const trimmed = value.trim();
  if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('?')) return value;
  if (isExternalReference(trimmed)) return value;
  if (!trimmed.startsWith('/')) return value;
  if (isSnapshotExcludedReference(trimmed)) {
    pushWarning(warnings, {
      code: 'EXTERNAL_DEPENDENCY_DETECTED',
      message: 'Root-relative runtime URL is not part of the static snapshot.',
      file: filePath,
      rawRef: trimmed,
    });
    return value;
  }

  const { pathname, suffix } = splitQueryHash(trimmed);
  const decoded = safeDecode(pathname);
  if (decoded === null) {
    pushWarning(warnings, {
      code: 'ROOT_REFERENCE_UNRESOLVED',
      message: 'Root-relative reference has invalid URL encoding.',
      file: filePath,
      rawRef: trimmed,
    });
    return value;
  }
  const relative = path.posix.normalize(decoded).replace(/^\/+/u, '');
  if (!relative || relative.startsWith('..')) {
    pushWarning(warnings, {
      code: 'ROOT_REFERENCE_UNRESOLVED',
      message: 'Root-relative reference escapes the snapshot root.',
      file: filePath,
      rawRef: trimmed,
    });
    return value;
  }
  const target = path.resolve(siteDir, relative);
  if (!isInside(siteDir, target)) {
    pushWarning(warnings, {
      code: 'ROOT_REFERENCE_UNRESOLVED',
      message: 'Root-relative reference escapes the snapshot root.',
      file: filePath,
      rawRef: trimmed,
    });
    return value;
  }
  try {
    const info = await stat(target);
    if (!info.isFile()) throw new Error('not a file');
  } catch {
    pushWarning(warnings, {
      code: 'ROOT_REFERENCE_UNRESOLVED',
      message: 'Root-relative reference does not exist in the project snapshot.',
      file: filePath,
      rawRef: trimmed,
    });
    return value;
  }
  return urlPrefix + '/' + encodeUrlPath(relative) + suffix;
}

async function rewriteSrcsetValue(
  value: string,
  filePath: string,
  siteDir: string,
  urlPrefix: string,
  warnings: OfflineSnapshotWarning[],
): Promise<string> {
  const rewritten: string[] = [];
  for (const candidate of value.split(',')) {
    const trimmed = candidate.trim();
    if (!trimmed) continue;
    const parts = trimmed.split(/\s+/u);
    const url = parts.shift() ?? '';
    const nextUrl = await rewriteRootReference(url, filePath, siteDir, urlPrefix, warnings);
    rewritten.push([nextUrl, ...parts].join(' '));
  }
  return rewritten.join(', ');
}

async function rewriteCssValue(
  value: string,
  filePath: string,
  siteDir: string,
  urlPrefix: string,
  warnings: OfflineSnapshotWarning[],
): Promise<string> {
  const matches = [...value.matchAll(/url\(\s*(['"]?)([^'")]+)\1\s*\)/giu)];
  let result = value;
  for (const match of matches) {
    const rawRef = match[2];
    if (!rawRef?.startsWith('/')) continue;
    const nextRef = await rewriteRootReference(rawRef, filePath, siteDir, urlPrefix, warnings);
    if (nextRef === rawRef) continue;
    result = result.replace(match[0], 'url("' + nextRef + '")');
  }
  return result;
}

async function rewriteInlineStyle(
  css: string,
  filePath: string,
  siteDir: string,
  urlPrefix: string,
  warnings: OfflineSnapshotWarning[],
): Promise<string> {
  let result = await rewriteCssValue(css, filePath, siteDir, urlPrefix, warnings);
  const importRe = /(@import\s+(?:url\(\s*)?)(['"]?)([^'")\s;]+)\2/giu;
  for (const match of [...result.matchAll(importRe)]) {
    const rawRef = match[3];
    // `rewriteCssValue` already handled the `@import url(...)` form; only bare
    // string imports still carry the project root.
    if (!rawRef?.startsWith('/') || rawRef.startsWith(urlPrefix + '/')) continue;
    const nextRef = await rewriteRootReference(rawRef, filePath, siteDir, urlPrefix, warnings);
    if (nextRef === rawRef) continue;
    const quote = match[2] ?? '';
    result = result.replace(match[0], (match[1] ?? '') + quote + nextRef + quote);
  }
  return result;
}

async function rewriteBaseHref(
  value: string,
  relativePath: string,
  urlPrefix: string,
  warnings: OfflineSnapshotWarning[],
): Promise<string> {
  const trimmed = value.trim();
  if (!trimmed || isExternalReference(trimmed)) return value;
  const { pathname, suffix } = splitQueryHash(trimmed);
  const decoded = safeDecode(pathname);
  if (decoded === null) return value;
  const isDirectory = decoded.endsWith('/');
  const baseDir = isDirectory ? decoded : path.posix.dirname(decoded) + '/';
  const relative = baseDir.startsWith('/')
    ? baseDir.replace(/^\/+/, '')
    : path.posix.normalize(path.posix.join(path.posix.dirname(relativePath), baseDir));
  if (relative.startsWith('..')) {
    pushWarning(warnings, {
      code: 'DYNAMIC_REFERENCE_UNVERIFIED',
      message: 'Document base URL could not be mapped into the snapshot.',
      file: relativePath,
      rawRef: trimmed,
    });
    return value;
  }
  const normalized = relative && !relative.endsWith('/') ? relative + '/' : relative;
  // A document rooted at the project root ("/") maps to the token directory
  // itself; appending the normalized empty name would produce a double slash.
  return normalized ? urlPrefix + '/' + encodeUrlPath(normalized) + suffix : urlPrefix + '/' + suffix;
}

async function rewriteHtmlFile(
  absolutePath: string,
  relativePath: string,
  siteDir: string,
  urlPrefix: string,
  known: ReadonlySet<string>,
  warnings: OfflineSnapshotWarning[],
): Promise<void> {
  const html = await readFile(absolutePath, 'utf8');
  const $ = load(html);
  let changed = false;
  if ($('script[data-od-snapshot-shim]').length === 0) {
    const head = $('head');
    if (head.length > 0) {
      head.prepend(SNAPSHOT_SUPPORT_SCRIPT);
      changed = true;
    }
  }
  for (const node of $('base[href]').toArray()) {
    const value = node.attribs?.href;
    if (!value) continue;
    const nextValue = await rewriteBaseHref(value, relativePath, urlPrefix, warnings);
    if (nextValue !== value) {
      $(node).attr('href', nextValue);
      changed = true;
    }
  }
  const nodes = $(HTML_REFERENCE_SELECTOR).toArray();
  for (const node of nodes) {
    // `<base>` was mapped by `rewriteBaseHref` above; re-resolving its new
    // value as a project path would report a bogus unresolved reference.
    if (String((node as { name?: string }).name ?? '').toLowerCase() === 'base') continue;
    const attributes = node.attribs ?? {};
    for (const name of HTML_REFERENCE_ATTRIBUTES) {
      const value = attributes[name];
      if (!value) continue;
      const nextValue = await rewriteRootReference(value, relativePath, siteDir, urlPrefix, warnings);
      if (nextValue !== value) {
        $(node).attr(name, nextValue);
        changed = true;
      }
    }
    const srcset = attributes.srcset;
    if (srcset) {
      const nextSrcset = await rewriteSrcsetValue(srcset, relativePath, siteDir, urlPrefix, warnings);
      if (nextSrcset !== srcset) {
        $(node).attr('srcset', nextSrcset);
        changed = true;
      }
    }
    const style = attributes.style;
    if (style) {
      const nextStyle = await rewriteCssValue(style, relativePath, siteDir, urlPrefix, warnings);
      if (nextStyle !== style) {
        $(node).attr('style', nextStyle);
        changed = true;
      }
    }
  }
  for (const node of $('style').toArray()) {
    const css = $(node).text();
    if (!css) continue;
    const nextCss = await rewriteInlineStyle(css, relativePath, siteDir, urlPrefix, warnings);
    if (nextCss !== css) {
      $(node).text(nextCss);
      changed = true;
    }
  }
  // Inline scripts run with the document URL as their base, so a root-relative
  // string inside them resolves against the daemon root unless it is rebased.
  for (const node of $('script').toArray()) {
    const element = $(node);
    if (element.attr('src')) continue;
    if (!JS_SUPPORTED_SCRIPT_TYPE_RE.test(String(element.attr('type') ?? '').trim())) continue;
    const body = element.text();
    if (!body || Buffer.byteLength(body, 'utf8') > JS_SCAN_BYTES) continue;
    const nextBody = rewriteJavaScriptSource(body, relativePath, known, urlPrefix, warnings);
    if (nextBody !== body) {
      element.text(nextBody);
      changed = true;
    }
  }
  if (changed) await writeFile(absolutePath, $.html(), 'utf8');
}

async function rewriteCssFile(
  absolutePath: string,
  relativePath: string,
  siteDir: string,
  urlPrefix: string,
  warnings: OfflineSnapshotWarning[],
): Promise<void> {
  const css = await readFile(absolutePath, 'utf8');
  let root: Root;
  try {
    root = postcss.parse(css, { from: relativePath });
  } catch {
    return;
  }
  let changed = false;
  const declarations: Declaration[] = [];
  root.walkDecls((decl) => { declarations.push(decl); });
  for (const decl of declarations) {
    const nextValue = await rewriteCssValue(decl.value, relativePath, siteDir, urlPrefix, warnings);
    if (nextValue !== decl.value) {
      decl.value = nextValue;
      changed = true;
    }
  }
  const imports: AtRule[] = [];
  root.walkAtRules('import', (rule) => { imports.push(rule); });
  for (const rule of imports) {
    const match = /^(\s*)(?:url\(\s*)?(['"]?)([^'")\s]+)\2\s*\)?([\s\S]*)$/u.exec(rule.params);
    if (!match) continue;
    const rawRef = match[3];
    if (!rawRef?.startsWith('/')) continue;
    const nextRef = await rewriteRootReference(rawRef, relativePath, siteDir, urlPrefix, warnings);
    if (nextRef === rawRef) continue;
    rule.params = rule.params.replace(rawRef, nextRef);
    changed = true;
  }
  if (changed) await writeFile(absolutePath, root.toString(), 'utf8');
}

const JS_SCAN_BYTES = 2 * 1024 * 1024;
const JS_SUPPORTED_SCRIPT_TYPE_RE = /^(?:|module|text\/javascript|application\/javascript|text\/ecmascript)$/iu;
const JS_ROOT_REFERENCE_RE = /['"`](\/(?!\/|api\/|artifacts\/|frames\/|vendor\/)[^'"`\s]+)['"`]/gu;

/**
 * Map a root-relative JavaScript string onto a file of the frozen snapshot.
 * Unlike markup validation this accepts any snapshot file, not just the known
 * asset roots: scripts commonly `fetch('/data.json')` from the project root.
 */
function resolveSnapshotRootReference(raw: string): { projectPath: string; suffix: string } | null {
  if (typeof raw !== 'string' || raw !== raw.trim()) return null;
  if (!raw.startsWith('/') || raw.startsWith('//')) return null;
  if (/^\/(?:api|artifacts|frames|vendor)(?:\/|$)/u.test(raw)) return null;
  const { pathname, suffix } = splitQueryHash(raw);
  if (!pathname || pathname.endsWith('/')) return null;
  const decoded = safeDecode(pathname);
  if (decoded === null) return null;
  const relative = path.posix.normalize(decoded).replace(/^\/+/u, '');
  if (!relative || relative.startsWith('..')) return null;
  return { projectPath: relative, suffix };
}

type JavaScriptRewrite = { start: number; end: number; value: string };

/**
 * A literal in a position that reads as a value, not as code structure:
 * object keys, concatenated fragments and tagged templates keep their text.
 */
function isRewritableRootLiteral(node: any, parent: any): boolean {
  if (!parent) return true;
  if (parent.type === 'BinaryExpression' || parent.type === 'TaggedTemplateExpression') return false;
  if (parent.type === 'ObjectProperty' && parent.key === node && !parent.computed) return false;
  return true;
}

/**
 * Rewrite root-relative strings in JavaScript to the snapshot prefix.
 *
 * A snapshot preserves the project tree, so relative URLs keep working, but an
 * authored `/assets/app.css` resolves against the daemon root and 404s. Only
 * strings that name a file the snapshot actually carries are rewritten; every
 * other root-looking string stays untouched and keeps the diagnostic warning,
 * because a route or a runtime URL cannot be resolved statically.
 */
function rewriteJavaScriptSource(
  source: string,
  ownerPath: string,
  known: ReadonlySet<string>,
  urlPrefix: string,
  warnings: OfflineSnapshotWarning[],
): string {
  let ast: any;
  try {
    ast = parse(source, {
      sourceType: 'unambiguous',
      allowReturnOutsideFunction: true,
      allowAwaitOutsideFunction: true,
      createImportExpressions: true,
    });
  } catch {
    // Minified or non-standard sources keep the previous warning-only behavior;
    // rewriting code the parser cannot see would risk corrupting it.
    for (const match of source.matchAll(JS_ROOT_REFERENCE_RE)) {
      const rawRef = match[1];
      if (!rawRef) continue;
      pushWarning(warnings, {
        code: 'DYNAMIC_REFERENCE_UNVERIFIED',
        message: 'JavaScript root-relative reference was not rewritten; prefer a relative URL for offline bundles.',
        file: ownerPath,
        rawRef,
      });
    }
    return source;
  }

  const replacements: JavaScriptRewrite[] = [];
  const visit = (node: any, parent: any = null): void => {
    if (!node || typeof node !== 'object' || typeof node.type !== 'string') return;
    const literalValue = node.type === 'StringLiteral'
      ? node.value
      : node.type === 'TemplateLiteral' && node.expressions?.length === 0
        ? node.quasis?.[0]?.value?.cooked
        : null;
    if (typeof literalValue === 'string'
      && Number.isInteger(node.start)
      && Number.isInteger(node.end)
      && isRewritableRootLiteral(node, parent)) {
      const resolved = resolveSnapshotRootReference(literalValue);
      if (resolved !== null) {
        if (known.has(resolved.projectPath)) {
          replacements.push({
            start: node.start,
            end: node.end,
            value: JSON.stringify(urlPrefix + '/' + encodeUrlPath(resolved.projectPath) + resolved.suffix),
          });
        } else {
          pushWarning(warnings, {
            code: 'DYNAMIC_REFERENCE_UNVERIFIED',
            message: 'JavaScript root-relative reference was not rewritten; prefer a relative URL for offline bundles.',
            file: ownerPath,
            rawRef: literalValue,
          });
        }
      }
    }
    for (const [key, child] of Object.entries(node)) {
      if (key === 'loc' || key === 'start' || key === 'end' || key === 'extra') continue;
      if (Array.isArray(child)) {
        for (const item of child) visit(item, node);
      } else if (child && typeof child === 'object') {
        visit(child, node);
      }
    }
  };
  visit(ast.program);
  if (replacements.length === 0) return source;
  let result = source;
  for (const replacement of replacements.sort((a, b) => b.start - a.start)) {
    result = result.slice(0, replacement.start) + replacement.value + result.slice(replacement.end);
  }
  return result;
}

async function rewriteJavaScriptFile(
  absolutePath: string,
  relativePath: string,
  known: ReadonlySet<string>,
  urlPrefix: string,
  warnings: OfflineSnapshotWarning[],
): Promise<void> {
  const info = await stat(absolutePath);
  if (info.size > JS_SCAN_BYTES) return;
  const source = await readFile(absolutePath, 'utf8');
  const next = rewriteJavaScriptSource(source, relativePath, known, urlPrefix, warnings);
  if (next !== source) await writeFile(absolutePath, next, 'utf8');
}

const VALIDATABLE_EXTENSION_RE = /\.(?:html?|css|js|mjs|cjs|jsx|tsx|json|png|jpe?g|gif|webp|avif|svg|ico|woff2?|ttf|otf|eot|mp4|webm|mov|mp3|wav|m4a|pdf)$/iu;
const VALIDATABLE_ROOT_PREFIX_RE = /^\/(?:assets|images|img|fonts|font|styles|css|scripts|js|media|data|static)\//iu;
const OPTIONAL_ROOT_FILES_RE = /^\/(?:favicon\.ico|favicon\.svg|robots\.txt|sitemap\.xml|manifest\.json|site\.webmanifest|apple-touch-icon\.png)$/iu;

function resolveLocalReference(ownerPath: string, rawRef: string): { projectPath: string; pathname: string } | null {
  const trimmed = rawRef.trim();
  if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('?')) return null;
  if (isExternalReference(trimmed)) return null;
  if (isSnapshotExcludedReference(trimmed)) return null;
  const { pathname } = splitQueryHash(trimmed);
  if (!pathname || !VALIDATABLE_EXTENSION_RE.test(pathname)) return null;
  if (pathname.startsWith('/')) {
    if (OPTIONAL_ROOT_FILES_RE.test(pathname)) return null;
    if (!VALIDATABLE_ROOT_PREFIX_RE.test(pathname) && !/\.html?$/iu.test(pathname)) return null;
  }
  const decoded = safeDecode(pathname);
  if (decoded === null) return null;
  const resolved = decoded.startsWith('/')
    ? path.posix.normalize(decoded).replace(/^\/+/, '')
    : path.posix.normalize(path.posix.join(path.posix.dirname(ownerPath), decoded));
  if (!resolved || resolved.startsWith('..')) return null;
  return { projectPath: resolved, pathname };
}

function collectCssReferenceValues(css: string): string[] {
  const references: string[] = [];
  for (const match of css.matchAll(/url\(\s*(['"]?)([^'")]+)\1\s*\)/giu)) {
    if (match[2]) references.push(match[2]);
  }
  for (const match of css.matchAll(/@import\s+(?:url\(\s*)?(['"]?)([^'")\s]+)\1/giu)) {
    if (match[2]) references.push(match[2]);
  }
  return references;
}

async function validateLocalReferences(input: OfflineSnapshotCreateInput): Promise<OfflineSnapshotWarning[]> {
  const known = new Set(input.files.map((file) => file.path));
  const missing: Array<{ owner: string; dependency: string }> = [];
  const warnings: OfflineSnapshotWarning[] = [];
  for (const file of input.files) {
    const absolutePath = path.join(input.projectRoot, file.path);
    try {
      if (REWRITABLE_HTML_FILE_RE.test(file.path)) {
        const $ = load(await readFile(absolutePath, 'utf8'));
        const baseHref = $('base[href]').first().attr('href');
        const hasLocalBase = Boolean(baseHref && !isExternalReference(baseHref));
        if (hasLocalBase) {
          pushWarning(warnings, {
            code: 'DYNAMIC_REFERENCE_UNVERIFIED',
            message: 'Document base URL is present; dependency validation is best-effort.',
            file: file.path,
            rawRef: baseHref ?? '',
          });
        }
        if (!hasLocalBase) {
          for (const node of $(HTML_REFERENCE_SELECTOR).toArray()) {
            const attributes = node.attribs ?? {};
            for (const name of HTML_REFERENCE_ATTRIBUTES) {
              const ref = attributes[name];
              if (!ref) continue;
              const resolved = resolveLocalReference(file.path, ref);
              if (resolved && !known.has(resolved.projectPath)) {
                missing.push({ owner: file.path, dependency: resolved.projectPath });
              }
            }
            const srcset = attributes.srcset;
            if (srcset) {
              for (const candidate of srcset.split(',')) {
                const ref = candidate.trim().split(/\s+/u)[0];
                const resolved = ref ? resolveLocalReference(file.path, ref) : null;
                if (resolved && !known.has(resolved.projectPath)) {
                  missing.push({ owner: file.path, dependency: resolved.projectPath });
                }
              }
            }
            const style = attributes.style;
            if (style) {
              for (const ref of collectCssReferenceValues(style)) {
                const resolved = resolveLocalReference(file.path, ref);
                if (resolved && !known.has(resolved.projectPath)) {
                  missing.push({ owner: file.path, dependency: resolved.projectPath });
                }
              }
            }
          }
          // Inline <style> blocks are rewritten the same way as a stylesheet;
          // validate them too so a missing font/background fails at create time
          // instead of rendering a half-styled snapshot.
          for (const node of $('style').toArray()) {
            for (const ref of collectCssReferenceValues($(node).text())) {
              const resolved = resolveLocalReference(file.path, ref);
              if (resolved && !known.has(resolved.projectPath)) {
                missing.push({ owner: file.path, dependency: resolved.projectPath });
              }
            }
          }
        }
      } else if (REWRITABLE_CSS_FILE_RE.test(file.path)) {
        const css = await readFile(absolutePath, 'utf8');
        for (const ref of collectCssReferenceValues(css)) {
          const resolved = resolveLocalReference(file.path, ref);
          if (resolved && !known.has(resolved.projectPath)) {
            missing.push({ owner: file.path, dependency: resolved.projectPath });
          }
        }
      }
    } catch {
      // Unreadable files are handled by the copy step with a structured error.
    }
    if (missing.length > 0) {
      const first = missing[0]!;
      throw new OfflineSnapshotError(
        'Missing local dependency: ' + first.dependency,
        422,
        'MISSING_LOCAL_DEPENDENCY',
        { dependency: first.dependency, chain: [first.owner, first.dependency] },
      );
    }
  }
  return warnings;
}

async function rewriteSnapshotFiles(
  siteDir: string,
  token: string,
  files: OfflineSnapshotFile[],
): Promise<OfflineSnapshotWarning[]> {
  const warnings: OfflineSnapshotWarning[] = [];
  const urlPrefix = OFFLINE_SNAPSHOT_URL_PREFIX + '/' + token;
  const known = new Set(files.map((file) => file.path));
  for (const file of files) {
    const absolutePath = path.join(siteDir, file.path);
    try {
      if (REWRITABLE_HTML_FILE_RE.test(file.path)) {
        await rewriteHtmlFile(absolutePath, file.path, siteDir, urlPrefix, known, warnings);
      } else if (REWRITABLE_CSS_FILE_RE.test(file.path)) {
        await rewriteCssFile(absolutePath, file.path, siteDir, urlPrefix, warnings);
      } else if (REWRITABLE_JS_FILE_RE.test(file.path)) {
        await rewriteJavaScriptFile(absolutePath, file.path, known, urlPrefix, warnings);
      }
    } catch {
      // A single unparseable file must not abort the snapshot; the original
      // bytes remain served as-is and the file is still available.
    }
  }
  return warnings;
}

function snapshotSignature(input: OfflineSnapshotCreateInput): string {
  const hash = createHash('sha256');
  hash.update(input.projectId);
  hash.update('\u0000');
  hash.update(input.entryPath);
  for (const file of [...input.files].sort((a, b) => a.path.localeCompare(b.path))) {
    hash.update('\u0000');
    hash.update(file.path);
    hash.update('\u0000');
    hash.update(String(file.size));
    hash.update('\u0000');
    hash.update(String(file.mtime ?? ''));
  }
  return hash.digest('hex');
}

function resultFromMeta(meta: OfflineSnapshotMeta): OfflineSnapshotCreateResult {
  return {
    token: meta.token,
    entryUrl: OFFLINE_SNAPSHOT_URL_PREFIX + '/' + meta.token + '/' + encodeUrlPath(meta.entryPath),
    expiresAt: new Date(meta.expiresAt).toISOString(),
    files: meta.files,
    warnings: meta.warnings,
  };
}

export function createOfflineSnapshotStore(options: OfflineSnapshotStoreOptions): OfflineSnapshotStore {
  const root = path.join(options.dataDir, 'offline-snapshots');
  const sitesRoot = path.join(root, SITES_DIR);
  const metaRoot = path.join(root, META_DIR);
  const ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
  const maxFiles = options.maxFiles ?? DEFAULT_MAX_FILES;
  const maxTotalBytes = options.maxTotalBytes ?? DEFAULT_MAX_TOTAL_BYTES;
  const now = options.now ?? (() => Date.now());
  const reusable = new Map<string, OfflineSnapshotMeta>();
  const inFlight = new Map<string, Promise<OfflineSnapshotCreateResult>>();

  async function readMeta(token: string): Promise<OfflineSnapshotMeta | null> {
    if (!TOKEN_RE.test(token)) return null;
    try {
      const raw = await readFile(path.join(metaRoot, token + '.json'), 'utf8');
      return JSON.parse(raw) as OfflineSnapshotMeta;
    } catch {
      return null;
    }
  }

  async function cleanupExpired(): Promise<void> {
    let entries: string[];
    try {
      entries = await readdir(metaRoot);
    } catch {
      return;
    }
    const current = now();
    for (const [signature, meta] of reusable) {
      if (meta.expiresAt <= current) reusable.delete(signature);
    }
    for (const entry of entries) {
      if (!entry.endsWith('.json')) continue;
      const token = entry.slice(0, -'.json'.length);
      if (!TOKEN_RE.test(token)) continue;
      const meta = await readMeta(token);
      if (!meta || meta.expiresAt <= current) {
        await rm(path.join(sitesRoot, token), { recursive: true, force: true }).catch(() => {});
        await rm(path.join(metaRoot, entry), { force: true }).catch(() => {});
      }
    }
  }

  async function create(input: OfflineSnapshotCreateInput): Promise<OfflineSnapshotCreateResult> {
    const signature = snapshotSignature(input);
    const cached = reusable.get(signature);
    if (cached && cached.expiresAt > now()) {
      try {
        await stat(path.join(sitesRoot, cached.token));
        return resultFromMeta(cached);
      } catch {
        reusable.delete(signature);
      }
    }
    const pending = inFlight.get(signature);
    if (pending) return pending;
    const task = createInternal(input, signature).finally(() => inFlight.delete(signature));
    inFlight.set(signature, task);
    return task;
  }

  async function createInternal(
    input: OfflineSnapshotCreateInput,
    signature: string,
  ): Promise<OfflineSnapshotCreateResult> {
    if (input.files.length > maxFiles) {
      throw new OfflineSnapshotError(
        'Project has too many files to snapshot: ' + input.files.length + ' > ' + maxFiles,
        413,
        'SNAPSHOT_TOO_LARGE',
        { limit: 'files', maxFiles },
      );
    }
    const totalBytes = input.files.reduce((sum, file) => sum + Math.max(0, file.size), 0);
    if (totalBytes > maxTotalBytes) {
      throw new OfflineSnapshotError(
        'Project is too large to snapshot: ' + totalBytes + ' > ' + maxTotalBytes,
        413,
        'SNAPSHOT_TOO_LARGE',
        { limit: 'bytes', maxTotalBytes },
      );
    }
    const entry = input.files.find((file) => file.path === input.entryPath);
    if (!entry) {
      throw new OfflineSnapshotError(
        'Snapshot entry not found: ' + input.entryPath,
        404,
        'SNAPSHOT_ENTRY_NOT_FOUND',
      );
    }

    const validationWarnings = await validateLocalReferences(input);
    const token = randomBytes(24).toString('base64url');
    const siteDir = path.join(sitesRoot, token);
    const metaPath = path.join(metaRoot, token + '.json');
    await mkdir(siteDir, { recursive: true });
    await mkdir(metaRoot, { recursive: true });

    try {
      for (const file of input.files) {
        const source = path.resolve(input.projectRoot, file.path);
        if (!isInside(input.projectRoot, source)) {
          throw new OfflineSnapshotError(
            'Snapshot source escapes the project root: ' + file.path,
            400,
            'SNAPSHOT_PATH_UNSAFE',
          );
        }
        const sourceInfo = await lstat(source);
        if (sourceInfo.isSymbolicLink()) {
          throw new OfflineSnapshotError(
            'Snapshot does not support symbolic links: ' + file.path,
            422,
            'SNAPSHOT_SYMLINK_UNSUPPORTED',
          );
        }
        const destination = path.resolve(siteDir, file.path);
        if (!isInside(siteDir, destination)) {
          throw new OfflineSnapshotError(
            'Snapshot destination escapes the snapshot root: ' + file.path,
            400,
            'SNAPSHOT_PATH_UNSAFE',
          );
        }
        await mkdir(path.dirname(destination), { recursive: true });
        await copyFile(source, destination);
      }

      const rewriteWarnings = await rewriteSnapshotFiles(siteDir, token, input.files);
      const warnings = [...validationWarnings];
      for (const warning of rewriteWarnings) pushWarning(warnings, warning);
      const createdAt = now();
      const meta: OfflineSnapshotMeta = {
        token,
        signature,
        projectId: input.projectId,
        entryPath: input.entryPath,
        files: input.files.map((file) => file.path),
        warnings,
        createdAt,
        expiresAt: createdAt + ttlMs,
        totalBytes,
      };
      await writeFile(metaPath, JSON.stringify(meta), 'utf8');
      reusable.set(signature, meta);
      void cleanupExpired();
      return resultFromMeta(meta);
    } catch (error) {
      await rm(siteDir, { recursive: true, force: true }).catch(() => {});
      await rm(metaPath, { force: true }).catch(() => {});
      throw error;
    }
  }

  async function resolve(token: string, requestPath: string): Promise<OfflineSnapshotResolvedFile> {
    const meta = await readMeta(token);
    if (!meta) {
      throw new OfflineSnapshotError('Snapshot not found.', 404, 'SNAPSHOT_NOT_FOUND');
    }
    if (meta.expiresAt <= now()) {
      throw new OfflineSnapshotError('Snapshot has expired.', 410, 'SNAPSHOT_EXPIRED');
    }
    const decoded = safeDecode(requestPath);
    if (decoded === null) {
      throw new OfflineSnapshotError('Invalid snapshot path encoding.', 400, 'SNAPSHOT_PATH_INVALID');
    }
    const normalized = decoded.replace(/\\/gu, '/').replace(/^\/+/u, '');
    if (!normalized || normalized.includes('\u0000') || normalized.split('/').includes('..')) {
      throw new OfflineSnapshotError('Invalid snapshot path.', 400, 'SNAPSHOT_PATH_INVALID');
    }
    const siteDir = path.join(sitesRoot, token);
    const absolutePath = path.resolve(siteDir, normalized);
    if (!isInside(siteDir, absolutePath)) {
      throw new OfflineSnapshotError('Snapshot path escapes the snapshot root.', 400, 'SNAPSHOT_PATH_INVALID');
    }
    let info;
    try {
      info = await lstat(absolutePath);
    } catch {
      throw new OfflineSnapshotError('Snapshot file not found.', 404, 'SNAPSHOT_FILE_NOT_FOUND');
    }
    if (!info.isFile() || info.isSymbolicLink()) {
      throw new OfflineSnapshotError('Snapshot file not found.', 404, 'SNAPSHOT_FILE_NOT_FOUND');
    }
    return {
      absolutePath,
      mime: options.mimeFor(normalized) || 'application/octet-stream',
      size: info.size,
    };
  }

  return { create, resolve, cleanupExpired };
}
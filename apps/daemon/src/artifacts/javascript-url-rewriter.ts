import { parse } from '@babel/parser';
import { load } from 'cheerio';
import path from 'node:path';

import { imageReferenceFromLiteral } from './javascript-image-references.js';

export type JavaScriptUrlWarning = {
  code: 'DYNAMIC_REFERENCE_UNVERIFIED';
  message: string;
  file?: string;
  rawRef?: string;
};

export type JavaScriptUrlWarningSink = Array<{
  code: string;
  message: string;
  file?: string;
  rawRef?: string;
}>;

export type JavaScriptUrlReference = {
  ref: string;
  /** Imports/workers resolve against the script; DOM/fetch use the document. */
  relativeTo: 'script' | 'document';
};

export const MAX_JAVASCRIPT_SCAN_BYTES = 2 * 1024 * 1024;
export const SUPPORTED_INLINE_SCRIPT_TYPE_RE =
  /^(?:|module|text\/javascript|application\/javascript|text\/ecmascript)$/iu;
const ROOT_REFERENCE_SCAN_RE = /['"`](\/(?!\/|api\/|artifacts\/|frames\/|vendor\/)[^'"`\s]+)['"`]/gu;

function safeDecode(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

function splitQueryHash(value: string): { pathname: string; suffix: string } {
  const match = /^([^?#]*)([?#].*)?$/u.exec(value);
  return {
    pathname: match?.[1] ?? value,
    suffix: match?.[2] ?? '',
  };
}

function encodeUrlPath(value: string): string {
  return value.split('/').map((segment) => encodeURIComponent(segment)).join('/');
}

function literalValue(node: any): string | null {
  return node?.type === 'StringLiteral'
    ? node.value
    : node?.type === 'TemplateLiteral' && node.expressions?.length === 0
      ? node.quasis?.[0]?.value?.cooked
      : null;
}

function memberProperty(member: any): string | null {
  if (!member || member.type !== 'MemberExpression') return null;
  if (!member.computed && member.property?.type === 'Identifier') return member.property.name;
  if (member.computed && member.property?.type === 'StringLiteral') return member.property.value;
  return null;
}

function isImportMetaUrl(node: any): boolean {
  return node?.type === 'MemberExpression' && !node.computed
    && node.object?.type === 'MetaProperty'
    && node.object.meta?.name === 'import'
    && node.object.property?.name === 'meta'
    && node.property?.type === 'Identifier'
    && node.property.name === 'url';
}

function isLocationObject(node: any): boolean {
  if (!node) return false;
  if (node.type === 'Identifier' && node.name === 'location') return true;
  return node.type === 'MemberExpression' && memberProperty(node) === 'location';
}

function isUrlContext(value: string, node: any, parent: any): boolean {
  if (parent?.type === 'ObjectProperty' && parent.key === node && !parent.computed) return false;
  if (parent?.type === 'BinaryExpression' || parent?.type === 'TaggedTemplateExpression') return false;
  // Image-shaped literals (including CSS `url(...)`) are almost certainly
  // asset references even inside arrays or custom helper arguments.
  if (imageReferenceFromLiteral(value) !== null) return true;
  if (!parent) return false;

  const argumentAt = (call: any, index: number) => call?.arguments?.[index] === node;
  const callee = parent.callee;

  if (parent.type === 'CallExpression') {
    if (callee?.type === 'Identifier') {
      if (callee.name === 'fetch' && argumentAt(parent, 0)) return true;
      if (callee.name === 'require' && argumentAt(parent, 0)) return true;
      if (callee.name === 'importScripts' && parent.arguments?.includes(node)) return true;
      if (callee.name === 'open' && argumentAt(parent, 0)) return true;
      if ((callee.name === 'getJSON' || callee.name === 'ajax') && argumentAt(parent, 0)) return true;
    }
    const property = memberProperty(callee);
    if (property) {
      if ((property === 'assign' || property === 'replace') && isLocationObject(callee.object) && argumentAt(parent, 0)) return true;
      if ((property === 'pushState' || property === 'replaceState') && argumentAt(parent, 2)) return true;
      const objectName = callee.object?.type === 'Identifier' ? callee.object.name : null;
      if (property === 'open' && (objectName === 'window' || objectName === 'globalThis') && argumentAt(parent, 0)) return true;
      if (objectName && /^(?:axios|http|api|client|request)$/iu.test(objectName)
        && (property === 'get' || property === 'post' || property === 'put' || property === 'delete') && argumentAt(parent, 0)) {
        return true;
      }
      if (property === 'setAttribute' && argumentAt(parent, 1)) {
        const attribute = literalValue(parent.arguments?.[0]);
        return attribute === 'src' || attribute === 'href' || attribute === 'poster' || attribute === 'data';
      }
    }
  }

  if (parent.type === 'NewExpression') {
    if (callee?.type === 'Identifier' && (callee.name === 'Worker' || callee.name === 'SharedWorker') && argumentAt(parent, 0)) {
      return true;
    }
    if (callee?.type === 'Identifier' && callee.name === 'URL' && argumentAt(parent, 0)) {
      const base = parent.arguments?.[1];
      if (base?.type === 'MemberExpression' && !base.computed
        && base.object?.type === 'Identifier' && base.object.name === 'document'
        && base.property?.type === 'Identifier' && base.property.name === 'baseURI') {
        return true;
      }
      return isImportMetaUrl(base) || isLocationObject(base);
    }
  }

  if (parent.type === 'ImportExpression' && parent.source === node) return true;
  if ((parent.type === 'ImportDeclaration'
    || parent.type === 'ExportNamedDeclaration'
    || parent.type === 'ExportAllDeclaration') && parent.source === node) {
    return true;
  }

  if (parent.type === 'AssignmentExpression' && parent.right === node) {
    const property = memberProperty(parent.left);
    if (property === 'src' || property === 'href' || property === 'poster' || property === 'data') return true;
  }

  if (parent.type === 'ObjectProperty' && parent.value === node && !parent.computed) {
    const key = parent.key?.type === 'Identifier'
      ? parent.key.name
      : parent.key?.type === 'StringLiteral'
        ? parent.key.value
        : null;
    if (key === 'src' || key === 'href' || key === 'poster' || key === 'data') return true;
  }

  return false;
}

function resolveRootReference(
  raw: string,
  known: ReadonlySet<string>,
  urlPrefix: string,
  allowUnknownRoot: boolean,
): string | null {
  if (typeof raw !== 'string' || raw !== raw.trim()) return null;
  if (!raw.startsWith('/') || raw.startsWith('//')) return null;
  if (/^\/(?:api|artifacts|frames|vendor)(?:\/|$)/u.test(raw)) return null;
  const { pathname, suffix } = splitQueryHash(raw);
  if (!pathname || pathname.endsWith('/')) return null;
  const decoded = safeDecode(pathname);
  if (decoded === null) return null;
  const relative = path.posix.normalize(decoded).replace(/^\/+/u, '');
  if (!relative || relative.startsWith('..')) return null;
  if (!allowUnknownRoot && !known.has(relative)) return null;
  return urlPrefix + '/' + encodeUrlPath(relative) + suffix;
}

function isReferenceCandidate(raw: string): boolean {
  if (!raw.startsWith('/') || raw.startsWith('//')) return false;
  if (/^\/(?:api|artifacts|frames|vendor)(?:\/|$)/u.test(raw)) return false;
  const { pathname } = splitQueryHash(raw);
  return Boolean(pathname) && !pathname.endsWith('/');
}

function warning(
  warnings: JavaScriptUrlWarningSink,
  ownerPath: string,
  rawRef: string,
  message: string,
): void {
  warnings.push({
    code: 'DYNAMIC_REFERENCE_UNVERIFIED',
    message,
    file: ownerPath,
    rawRef,
  });
}

function walk(
  node: any,
  parent: any,
  visit: (node: any, parent: any) => void,
): void {
  if (!node || typeof node !== 'object' || typeof node.type !== 'string') return;
  visit(node, parent);
  for (const [key, child] of Object.entries(node)) {
    if (key === 'loc' || key === 'start' || key === 'end' || key === 'extra') continue;
    if (Array.isArray(child)) {
      for (const item of child) walk(item, node, visit);
    } else if (child && typeof child === 'object') {
      walk(child, node, visit);
    }
  }
}

/**
 * Collect every local URL literal in a JavaScript source file. Imports and
 * workers are script-relative; DOM strings, fetch targets, and CSS-in-JS
 * images are document-relative.
 */
export function collectJavaScriptUrlReferences(source: string): JavaScriptUrlReference[] {
  let ast: any;
  try {
    ast = parse(source, {
      sourceType: 'unambiguous',
      allowReturnOutsideFunction: true,
      allowAwaitOutsideFunction: true,
      createImportExpressions: true,
    });
  } catch {
    return [];
  }
  const references: JavaScriptUrlReference[] = [];
  walk(ast.program, null, (node, parent) => {
    const value = literalValue(node);
    if (value === null || !isUrlContext(value, node, parent)) return;
    const image = imageReferenceFromLiteral(value);
    const ref = image?.ref ?? value;
    if (ref.startsWith('/') && !ref.startsWith('//')) {
      const { pathname } = splitQueryHash(ref);
      if (!pathname || pathname.endsWith('/')) return;
      references.push({ ref, relativeTo: parent?.type === 'ImportExpression'
        || parent?.type === 'ImportDeclaration'
        || (parent?.type === 'NewExpression' && parent.callee?.type === 'Identifier'
          && (parent.callee.name === 'Worker' || parent.callee.name === 'SharedWorker'))
        || (parent?.type === 'CallExpression' && parent.callee?.type === 'Identifier'
          && parent.callee.name === 'require')
        || (parent?.type === 'NewExpression' && parent.callee?.type === 'Identifier'
          && parent.callee.name === 'URL' && isImportMetaUrl(parent.arguments?.[1]))
        ? 'script'
        : 'document' });
      return;
    }
    if (/^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/iu.test(ref)) return;
    references.push({
      ref,
      relativeTo: parent?.type === 'ImportExpression'
        || parent?.type === 'ImportDeclaration'
        || parent?.type === 'ExportNamedDeclaration'
        || parent?.type === 'ExportAllDeclaration'
        || (parent?.type === 'NewExpression' && parent.callee?.type === 'Identifier'
          && (parent.callee.name === 'Worker' || parent.callee.name === 'SharedWorker'))
        || (parent?.type === 'CallExpression' && parent.callee?.type === 'Identifier'
          && parent.callee.name === 'require')
        || (parent?.type === 'NewExpression' && parent.callee?.type === 'Identifier'
          && parent.callee.name === 'URL' && isImportMetaUrl(parent.arguments?.[1]))
        ? 'script'
        : 'document',
    });
  });
  return references;
}

/**
 * Rewrite root-relative strings that name a known project file. Relative
 * strings are left untouched because they already work under the snapshot or
 * archive prefix. Non-URL strings are never rewritten.
 */
export function rewriteJavaScriptUrls(
  source: string,
  ownerPath: string,
  known: ReadonlySet<string>,
  urlPrefix: string,
  warnings: JavaScriptUrlWarningSink,
  options?: { allowUnknownRoot?: boolean },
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
    for (const match of source.matchAll(ROOT_REFERENCE_SCAN_RE)) {
      const rawRef = match[1];
      if (!rawRef || !isReferenceCandidate(rawRef)) continue;
      warning(
        warnings,
        ownerPath,
        rawRef,
        'JavaScript root-relative reference was not rewritten; prefer a relative URL for offline bundles.',
      );
    }
    return source;
  }

  const replacements: Array<{ start: number; end: number; value: string }> = [];
  walk(ast.program, null, (node, parent) => {
    const value = literalValue(node);
    if (value === null || !isUrlContext(value, node, parent)) return;
    if (!Number.isInteger(node.start) || !Number.isInteger(node.end)) return;
    const image = imageReferenceFromLiteral(value);
    const ref = image?.ref ?? value;
    if (!isReferenceCandidate(ref)) return;
    const rewritten = resolveRootReference(ref, known, urlPrefix, options?.allowUnknownRoot === true);
    if (rewritten !== null) {
      const next = image?.wrapper === 'url' ? 'url("' + rewritten + '")' : rewritten;
      replacements.push({ start: node.start, end: node.end, value: JSON.stringify(next) });
    } else {
      warning(
        warnings,
        ownerPath,
        ref,
        'JavaScript root-relative reference was not rewritten; prefer a relative URL for offline bundles.',
      );
    }
  });

  if (replacements.length === 0) return source;
  let result = source;
  for (const replacement of replacements.sort((a, b) => b.start - a.start)) {
    result = result.slice(0, replacement.start) + replacement.value + result.slice(replacement.end);
  }
  return result;
}

/**
 * Rewrite inline classic/module script blocks in an HTML document. This is used
 * by snapshot and archive previews where inline scripts are common.
 */
export function rewriteInlineJavaScriptUrls(
  html: string,
  ownerPath: string,
  known: ReadonlySet<string>,
  urlPrefix: string,
  warnings: JavaScriptUrlWarningSink,
  options?: { allowUnknownRoot?: boolean },
): string {
  const $ = load(html);
  let changed = false;
  for (const node of $('script').toArray()) {
    const element = $(node);
    if (element.attr('src')) continue;
    if (!SUPPORTED_INLINE_SCRIPT_TYPE_RE.test(String(element.attr('type') ?? '').trim())) continue;
    const body = element.text();
    if (!body || Buffer.byteLength(body, 'utf8') > MAX_JAVASCRIPT_SCAN_BYTES) continue;
    const next = rewriteJavaScriptUrls(body, ownerPath, known, urlPrefix, warnings, options);
    if (next !== body) {
      element.text(next);
      changed = true;
    }
  }
  return changed ? $.html() : html;
}
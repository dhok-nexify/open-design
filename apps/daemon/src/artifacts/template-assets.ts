import { createHash } from 'node:crypto';
import { copyFile, lstat, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

export interface TemplateAssetFix {
  ownerFile: string;
  rawRef: string;
  sourceRoot: string;
  targetPath: string;
}

export interface TemplateAssetWarning {
  ownerFile: string;
  rawRef: string;
  reason: 'not_found' | 'unsafe_path' | 'symlink' | 'too_large';
}

export interface LocalizeTemplateAssetsOptions {
  projectRoot: string;
  files: readonly string[];
  searchRoots: readonly string[];
  maxSourceBytes?: number;
}

export interface LocalizeTemplateAssetsResult {
  fixes: TemplateAssetFix[];
  warnings: TemplateAssetWarning[];
  writtenPaths: string[];
}

const DEFAULT_MAX_SOURCE_BYTES = 50 * 1024 * 1024;
const MAX_SEARCH_DEPTH = 6;
const CSS_URL_RE = /url\(\s*(['"]?)([^'")]+)\1\s*\)/giu;
const CSS_IMPORT_RE = /@import\s+(?:url\(\s*)?(['"]?)([^'")\s;]+)\1/giu;

function isInside(root: string, candidate: string): boolean {
  const resolvedRoot = path.resolve(root);
  const resolvedCandidate = path.resolve(candidate);
  return resolvedCandidate === resolvedRoot
    || resolvedCandidate.startsWith(resolvedRoot + path.sep);
}

function splitSuffix(raw: string): { pathname: string; suffix: string } {
  const match = /^([^?#]*)([?#].*)?$/u.exec(raw);
  return {
    pathname: match?.[1] ?? raw,
    suffix: match?.[2] ?? '',
  };
}

function decodePath(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

function isNonFileReference(raw: string): boolean {
  return /^(?:[a-z][a-z0-9+.-]*:|\/\/|#|\?)/iu.test(raw);
}

function searchSuffixFor(ownerFile: string, rawRef: string): string | null {
  const trimmed = rawRef.trim();
  if (!trimmed || isNonFileReference(trimmed)) return null;
  const { pathname } = splitSuffix(trimmed);
  const decoded = decodePath(pathname);
  if (!decoded || decoded.startsWith('/')) return null;
  const resolved = path.posix.normalize(
    path.posix.join(path.posix.dirname(ownerFile), decoded),
  );
  if (!resolved.startsWith('../')) return null;
  const suffix = resolved.replace(/^(?:\.\.\/)+/u, '');
  if (!suffix || suffix.startsWith('..') || path.posix.isAbsolute(suffix)) return null;
  return suffix;
}

function candidateRoots(root: string): string[] {
  const roots: string[] = [];
  let current = path.resolve(root);
  for (let index = 0; index < MAX_SEARCH_DEPTH; index += 1) {
    roots.push(current);
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return roots;
}

async function findTemplateSource(
  searchRoots: readonly string[],
  suffix: string,
  maxBytes: number,
): Promise<{ sourcePath: string; sourceRoot: string; bytes: number } | null> {
  for (const root of searchRoots) {
    for (const candidateRoot of candidateRoots(root)) {
      const candidate = path.resolve(candidateRoot, suffix);
      if (!isInside(candidateRoot, candidate)) continue;
      try {
        const info = await lstat(candidate);
        if (!info.isFile() || info.isSymbolicLink()) continue;
        if (info.size > maxBytes) continue;
        return { sourcePath: candidate, sourceRoot: candidateRoot, bytes: info.size };
      } catch {
        // Keep searching parent roots.
      }
    }
  }
  return null;
}

function targetRelativePath(sourcePath: string, bytes: number): string {
  const hash = createHash('sha256')
    .update(sourcePath)
    .update('\u0000')
    .update(String(bytes))
    .digest('hex')
    .slice(0, 12);
  return 'assets/_od/' + hash + '/' + path.basename(sourcePath);
}

function ownerRelativeTarget(ownerFile: string, targetPath: string): string {
  const relative = path.posix.relative(path.posix.dirname(ownerFile), targetPath);
  return relative || path.posix.basename(targetPath);
}

interface Replacement {
  start: number;
  end: number;
  value: string;
}

class FixCollector {
  readonly fixes: TemplateAssetFix[] = [];
  readonly warnings: TemplateAssetWarning[] = [];
  readonly written = new Set<string>();

  constructor(
    private readonly projectRoot: string,
    private readonly searchRoots: readonly string[],
    private readonly maxSourceBytes: number,
  ) {}

  async rewrite(
    rawRef: string,
    ownerFile: string,
  ): Promise<string | null> {
    const suffix = searchSuffixFor(ownerFile, rawRef);
    if (!suffix) return null;
    const found = await findTemplateSource(this.searchRoots, suffix, this.maxSourceBytes);
    if (!found) {
      this.warnings.push({ ownerFile, rawRef, reason: 'not_found' });
      return null;
    }
    const targetPath = targetRelativePath(found.sourcePath, found.bytes);
    const destination = path.resolve(this.projectRoot, targetPath);
    if (!isInside(this.projectRoot, destination)) {
      this.warnings.push({ ownerFile, rawRef, reason: 'unsafe_path' });
      return null;
    }
    await mkdir(path.dirname(destination), { recursive: true });
    await copyFile(found.sourcePath, destination);
    this.written.add(targetPath);
    this.fixes.push({
      ownerFile,
      rawRef,
      sourceRoot: found.sourceRoot,
      targetPath,
    });
    const { suffix: rawSuffix } = splitSuffix(rawRef.trim());
    return ownerRelativeTarget(ownerFile, targetPath) + rawSuffix;
  }
}

function replacementFor(
  source: string,
  start: number,
  end: number,
  match: string,
  prefix: string,
  quote: string,
  value: string,
  nextValue: string,
): Replacement {
  return {
    start,
    end,
    value: prefix + quote + nextValue + quote,
  };
}

async function rewriteHtml(
  absolutePath: string,
  ownerFile: string,
  collector: FixCollector,
): Promise<boolean> {
  const html = await readFile(absolutePath, 'utf8');
  const replacements: Replacement[] = [];
  const attributeRe = /(\s(?:src|href|poster|data|action|formaction|xlink:href|style)\s*=\s*)(["'])([^"']*)\2/giu;
  for (const match of html.matchAll(attributeRe)) {
    const attributeName = (match[1] ?? '').split('=')[0]?.trim().toLowerCase() ?? '';
    const rawValue = match[3] ?? '';
    if (attributeName === 'style') {
      let next = rawValue;
      for (const cssMatch of rawValue.matchAll(CSS_URL_RE)) {
        const rawRef = cssMatch[2] ?? '';
        const rewritten = await collector.rewrite(rawRef, ownerFile);
        if (rewritten) next = next.replace(cssMatch[0], 'url("' + rewritten + '")');
      }
      if (next !== rawValue) {
        replacements.push(replacementFor(html, match.index!, match.index! + match[0].length, match[0], match[1]!, match[2]!, rawValue, next));
      }
      continue;
    }
    const rewritten = await collector.rewrite(rawValue, ownerFile);
    if (rewritten) {
      replacements.push(replacementFor(html, match.index!, match.index! + match[0].length, match[0], match[1]!, match[2]!, rawValue, rewritten));
    }
  }
  const srcsetRe = /(\ssrcset\s*=\s*)(["'])([^"']*)\2/giu;
  for (const match of html.matchAll(srcsetRe)) {
    const rawValue = match[3] ?? '';
    const parts: string[] = [];
    let changed = false;
    for (const candidate of rawValue.split(',')) {
      const body = candidate.trim();
      if (!body) continue;
      const [url = '', ...descriptors] = body.split(/\s+/u);
      const rewritten = await collector.rewrite(url, ownerFile);
      if (rewritten) changed = true;
      parts.push([rewritten ?? url, ...descriptors].join(' '));
    }
    if (changed) {
      replacements.push(replacementFor(html, match.index!, match.index! + match[0].length, match[0], match[1]!, match[2]!, rawValue, parts.join(', ')));
    }
  }
  const styleBlockRe = /(<style\b[^<>]*>)([\s\S]*?)(<\/style\s*>)/giu;
  for (const match of html.matchAll(styleBlockRe)) {
    const css = match[2] ?? '';
    let next = css;
    for (const cssMatch of css.matchAll(CSS_URL_RE)) {
      const rawRef = cssMatch[2] ?? '';
      const rewritten = await collector.rewrite(rawRef, ownerFile);
      if (rewritten) next = next.replace(cssMatch[0], 'url("' + rewritten + '")');
    }
    for (const cssMatch of css.matchAll(CSS_IMPORT_RE)) {
      const rawRef = cssMatch[2] ?? '';
      const rewritten = await collector.rewrite(rawRef, ownerFile);
      if (rewritten) next = next.replace(cssMatch[0], '@import "' + rewritten + '"');
    }
    if (next !== css) {
      replacements.push({
        start: match.index! + match[1]!.length,
        end: match.index! + match[1]!.length + css.length,
        value: next,
      });
    }
  }
  if (replacements.length === 0) return false;
  let result = html;
  for (const replacement of replacements.sort((a, b) => b.start - a.start)) {
    result = result.slice(0, replacement.start) + replacement.value + result.slice(replacement.end);
  }
  await writeFile(absolutePath, result, 'utf8');
  return true;
}

async function rewriteCss(
  absolutePath: string,
  ownerFile: string,
  collector: FixCollector,
): Promise<boolean> {
  const css = await readFile(absolutePath, 'utf8');
  let result = css;
  for (const match of css.matchAll(CSS_URL_RE)) {
    const rawRef = match[2] ?? '';
    const rewritten = await collector.rewrite(rawRef, ownerFile);
    if (rewritten) result = result.replace(match[0], 'url("' + rewritten + '")');
  }
  for (const match of css.matchAll(CSS_IMPORT_RE)) {
    const rawRef = match[2] ?? '';
    const rewritten = await collector.rewrite(rawRef, ownerFile);
    if (rewritten) result = result.replace(match[0], '@import "' + rewritten + '"');
  }
  if (result === css) return false;
  await writeFile(absolutePath, result, 'utf8');
  return true;
}

/**
 * Localize template-relative assets that escaped the project root.
 *
 * This is a conservative finalization pass: it only copies regular files found
 * under the active skill/template roots (including their ancestors), never
 * follows symlinks, and only rewrites the specific reference that was copied.
 * Missing sources stay untouched and are returned as warnings for the
 * reference report.
 */
export async function localizeEscapingTemplateAssets(
  options: LocalizeTemplateAssetsOptions,
): Promise<LocalizeTemplateAssetsResult> {
  const collector = new FixCollector(
    options.projectRoot,
    options.searchRoots,
    options.maxSourceBytes ?? DEFAULT_MAX_SOURCE_BYTES,
  );
  const files = [...new Set(options.files)]
    .filter((file) => /\.(?:html?|css)$/iu.test(file))
    .filter((file) => {
      const absolute = path.resolve(options.projectRoot, file);
      return isInside(options.projectRoot, absolute);
    });
  for (const file of files) {
    const absolute = path.resolve(options.projectRoot, file);
    try {
      if (/\.css$/iu.test(file)) await rewriteCss(absolute, file, collector);
      else await rewriteHtml(absolute, file, collector);
    } catch {
      // Best effort: leave the file untouched and let the reference report
      // surface any unresolved dependency.
    }
  }
  return {
    fixes: collector.fixes,
    warnings: collector.warnings,
    writtenPaths: [...collector.written].sort(),
  };
}
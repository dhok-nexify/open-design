import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { isPublishableNextorePath, mimeTypeFor } from './registry.js';

/**
 * A static file that a Release must carry beside its published HTML.
 *
 * Releases freeze the deliverables a run declared. Generated prototypes also
 * depend on ordinary sibling files (`assets/css/app.css`, fonts, images) that
 * the agent does not always list as exported files. Without those bytes the
 * downloaded ZIP and the public file view render an unstyled shell, so the
 * release assembly discovers the referenced tree before hashing the manifest.
 */
export interface ReleaseStaticAsset {
  relativePath: string;
  mimeType: string;
  contentHash: string;
}

const STATIC_ROOT_DIRECTORIES = ['assets'] as const;
const URL_SCHEME_RE = /^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/iu;
const HTML_REFERENCE_RE = /\b(?:src|href|poster|data-src)\s*=\s*(["'])([^"']+)\1/giu;
const HTML_SRCSET_RE = /\bsrcset\s*=\s*(["'])([^"']+)\1/giu;
const CSS_URL_RE = /url\(\s*(['"]?)([^'")]+)\1\s*\)/giu;
const CSS_IMPORT_RE = /@import\s+(?:url\(\s*)?(['"]?)([^'")\s;]+)\1/giu;

function normalizeRelative(value: string): string {
  return path.posix.normalize(value.replaceAll('\\', '/')).replace(/^\.\//u, '');
}

function isContained(projectRoot: string, relativePath: string): boolean {
  const root = path.resolve(projectRoot);
  const absolute = path.resolve(root, relativePath);
  return absolute === root || absolute.startsWith(root + path.sep);
}

function decodeReference(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed || URL_SCHEME_RE.test(trimmed)) return null;
  const withoutSuffix = trimmed.split(/[?#]/u)[0] ?? '';
  if (!withoutSuffix) return null;
  try {
    return decodeURIComponent(withoutSuffix);
  } catch {
    return withoutSuffix;
  }
}

function referencePath(ownerRelativePath: string, reference: string): string | null {
  const decoded = decodeReference(reference);
  if (decoded === null) return null;
  if (decoded.startsWith('/')) return normalizeRelative(decoded.slice(1));
  return normalizeRelative(path.posix.join(path.posix.dirname(ownerRelativePath), decoded));
}

function addCandidate(
  projectRoot: string,
  queue: string[],
  seen: Set<string>,
  absoluteSeen: Set<string>,
  relativePath: string,
): void {
  const normalized = normalizeRelative(relativePath);
  if (!normalized || normalized === '..' || normalized.startsWith('../') || path.posix.isAbsolute(normalized)) {
    return;
  }
  if (!isPublishableNextorePath(normalized) || !isContained(projectRoot, normalized)) return;
  const absolute = path.resolve(projectRoot, normalized);
  if (absoluteSeen.has(absolute)) return;
  try {
    const stat = lstatSync(absolute);
    if (!stat.isFile() || stat.isSymbolicLink()) return;
  } catch {
    return;
  }
  absoluteSeen.add(absolute);
  const key = normalized.toLowerCase();
  if (seen.has(key)) return;
  seen.add(key);
  queue.push(normalized);
}

function addReferences(
  projectRoot: string,
  ownerRelativePath: string,
  text: string,
  extension: string,
  queue: string[],
  seen: Set<string>,
  absoluteSeen: Set<string>,
): void {
  const references: string[] = [];
  if (extension === '.html' || extension === '.htm') {
    for (const match of text.matchAll(HTML_REFERENCE_RE)) references.push(match[2] ?? '');
    for (const match of text.matchAll(HTML_SRCSET_RE)) {
      for (const candidate of (match[2] ?? '').split(',')) {
        const url = candidate.trim().split(/\s+/u)[0];
        if (url) references.push(url);
      }
    }
  }
  if (extension === '.css') {
    for (const match of text.matchAll(CSS_URL_RE)) references.push(match[2] ?? '');
    for (const match of text.matchAll(CSS_IMPORT_RE)) references.push(match[2] ?? '');
  }
  for (const reference of references) {
    const relative = referencePath(ownerRelativePath, reference);
    if (relative) addCandidate(projectRoot, queue, seen, absoluteSeen, relative);
  }
}

function walkStaticRoot(
  projectRoot: string,
  relativeRoot: string,
  queue: string[],
  seen: Set<string>,
  absoluteSeen: Set<string>,
): void {
  const absoluteRoot = path.resolve(projectRoot, relativeRoot);
  if (!existsSync(absoluteRoot) || !isContained(projectRoot, relativeRoot)) return;
  const visit = (absoluteDir: string, relativeDir: string): void => {
    let entries;
    try {
      entries = readdirSync(absoluteDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const relative = normalizeRelative(path.posix.join(relativeDir, entry.name));
      if (entry.isDirectory()) {
        visit(path.join(absoluteDir, entry.name), relative);
        continue;
      }
      if (!entry.isFile()) continue;
      addCandidate(projectRoot, queue, seen, absoluteSeen, relative);
    }
  };
  visit(absoluteRoot, normalizeRelative(relativeRoot));
}

/**
 * Collect the project's static asset tree and every relative file referenced by
 * a published HTML/CSS document.
 *
 * The explicit static roots cover files JavaScript resolves at runtime (for
 * example `assets/images/`), while the reference walk covers fonts and images
 * stored outside those roots. Hidden files, caches and temporary files are
 * rejected by the same publishability whitelist the artifact publisher uses.
 */
export function collectReleaseStaticAssets(
  projectRoot: string,
  publishedPaths: readonly string[],
): ReleaseStaticAsset[] {
  const queue: string[] = [];
  const seen = new Set<string>();
  const absoluteSeen = new Set<string>();
  for (const directory of STATIC_ROOT_DIRECTORIES) {
    walkStaticRoot(projectRoot, directory, queue, seen, absoluteSeen);
  }
  for (const publishedPath of publishedPaths) {
    addCandidate(projectRoot, queue, seen, absoluteSeen, publishedPath);
  }

  const visited = new Set<string>();
  while (queue.length > 0) {
    const relativePath = queue.shift()!;
    const key = relativePath.toLowerCase();
    if (visited.has(key)) continue;
    visited.add(key);
    const extension = path.posix.extname(relativePath).toLowerCase();
    if (extension === '.html' || extension === '.htm' || extension === '.css') {
      try {
        addReferences(
          projectRoot,
          relativePath,
          readFileSync(path.resolve(projectRoot, relativePath), 'utf8'),
          extension,
          queue,
          seen,
          absoluteSeen,
        );
      } catch {
        // A file that disappears between discovery and reading is simply not
        // part of the frozen snapshot.
      }
    }
  }

  const assets: ReleaseStaticAsset[] = [];
  for (const relativePath of [...visited].sort((a, b) => a.localeCompare(b))) {
    try {
      assets.push({
        relativePath,
        mimeType: mimeTypeFor(relativePath),
        contentHash: createHash('sha256')
          .update(readFileSync(path.resolve(projectRoot, relativePath)))
          .digest('hex'),
      });
    } catch {
      // The file disappeared after discovery; omit it rather than failing the
      // whole release freeze.
    }
  }
  return assets;
}

/** Stable artifact id for an asset that belongs to a Release but is not a published representation. */
export function releaseAssetArtifactId(relativePath: string): string {
  return 'release-asset::' + relativePath.replaceAll('/', '__');
}

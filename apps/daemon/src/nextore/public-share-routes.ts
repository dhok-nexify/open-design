import { createHash, randomBytes } from 'node:crypto';
import path from 'node:path';

import type { Express, Request, Response } from 'express';
import JSZip from 'jszip';

import type {
  Edition,
  NextorePublicArchiveDescriptor,
  NextorePublicArchiveEntry,
  NextorePublicShareDescriptor,
  NextorePublicShareFailure,
  NextorePublicShareItem,
} from '@open-design/contracts';

import { buildPreviewSandboxShim } from '@open-design/contracts/runtime/preview-guards';
import {
  HTML_TAG_PATTERNS,
  endOfTag,
  findRealTagOffset,
} from '@open-design/contracts/runtime/html-injection-points';

import { rewriteCssReferences, rewriteEntryHtmlReferences } from '../deploy.js';
import { rewriteInlineJavaScriptUrls, rewriteJavaScriptUrls } from '../artifacts/javascript-url-rewriter.js';
import { applySameOriginPreviewFrameHeaders } from '../nextore-frame-guard.js';
import { mimeTypeFor } from './artifacts/registry.js';
import { NextoreClientError, type NextoreArtifactClient } from './client.js';

export interface RegisterNextorePublicShareRoutesDeps {
  client: NextoreArtifactClient;
  edition: Edition;
}

interface ModuleNode {
  kind?: unknown;
  fileName?: unknown;
  previewOnly?: unknown;
  expiresAt?: unknown;
  size?: unknown;
  modifiedAt?: unknown;
  contentHash?: unknown;
  version?: unknown;
  items?: unknown;
}

function shareConnectSource(req: Request, key: string): string | undefined {
  const host = req.get('host')?.trim();
  if (!host) return undefined;
  const protocol = req.protocol || 'http';
  return protocol + '://' + host + '/api/public-share/' + encodeURIComponent(key) + '/';
}

function failure(
  client: NextoreArtifactClient,
  key: string,
  error: unknown,
): NextorePublicShareFailure {
  const code = error instanceof NextoreClientError
    ? (error.upstreamCode ?? 'share_unavailable')
    : 'share_unavailable';
  return { error: code, fallbackUrl: client.publicShareFallbackUrl(key) };
}

/**
 * Unlock capability for a password-protected share.
 *
 * The password itself never leaves this process: the browser receives an
 * opaque token that it may put on <img>/<iframe> URLs, and the daemon swaps it
 * back for the password when it calls the module. That keeps the secret out of
 * URLs, Referer headers and access logs while still letting the document
 * preview load without a custom fetch.
 */
const UNLOCK_TTL_MS = 15 * 60 * 1000;
const UNLOCK_LIMIT = 10;
const UNLOCK_WINDOW_MS = 10 * 60 * 1000;
const MAX_UNLOCK_ENTRIES = 1000;

// Release ZIP preview limits. A shared prototype is small, so these caps keep a
// hostile archive from turning the daemon into a decompression engine.
const ARCHIVE_TTL_MS = 10 * 60 * 1000;
const ARCHIVE_MAX_BYTES = 64 * 1024 * 1024;
const ARCHIVE_MAX_UNCOMPRESSED_BYTES = 256 * 1024 * 1024;
const ARCHIVE_MAX_ENTRY_BYTES = 48 * 1024 * 1024;
const ARCHIVE_MAX_ENTRIES = 2000;
// Nested archives are expanded so a Release ZIP that wraps another ZIP still
// previews. Depth and per-nested-archive byte caps keep a zoo of archives from
// multiplying the decompression budget; all expanded entries share the same
// entry and uncompressed-byte limits as the outer archive.
const ARCHIVE_MAX_DEPTH = 3;
const ARCHIVE_MAX_NESTED_BYTES = 16 * 1024 * 1024;
const ARCHIVE_MAX_NESTED_ARCHIVES = 32;
const ARCHIVE_LIST_LIMIT = 500;
const ARCHIVE_CACHE_LIMIT = 4;
const ARCHIVE_READ_LIMIT = 600;
const ARCHIVE_READ_WINDOW_MS = 60 * 1000;
// A browser opens ~6 connections per document, so a multi-file preview issues
// its scripts and stylesheets in parallel. A cap of 2 rejected most of them
// with 429 JSON, which ORB then blocked as script responses and left the page
// half-rendered. Caps are per share (so several viewers do not starve each
// other) plus a global ceiling for total decompression; concurrent loads of
// one archive are shared through archiveLoads below.
const MAX_CONCURRENT_ARCHIVE_READS_PER_KEY = 16;
const MAX_CONCURRENT_ARCHIVE_READS_TOTAL = 64;
const activeArchiveReads = new Map<string, number>();
let activeArchiveReadsTotal = 0;

function acquireArchiveRead(key: string): boolean {
  const current = activeArchiveReads.get(key) ?? 0;
  if (current >= MAX_CONCURRENT_ARCHIVE_READS_PER_KEY) return false;
  if (activeArchiveReadsTotal >= MAX_CONCURRENT_ARCHIVE_READS_TOTAL) return false;
  activeArchiveReads.set(key, current + 1);
  activeArchiveReadsTotal += 1;
  return true;
}

function releaseArchiveRead(key: string): void {
  const current = activeArchiveReads.get(key) ?? 0;
  if (current <= 1) activeArchiveReads.delete(key);
  else activeArchiveReads.set(key, current - 1);
  activeArchiveReadsTotal = Math.max(0, activeArchiveReadsTotal - 1);
}
const archiveReadWindows = new Map<string, { count: number; resetAt: number }>();

function allowArchiveRead(key: string): boolean {
  const now = Date.now();
  if (archiveReadWindows.size > 1000) archiveReadWindows.clear();
  const current = archiveReadWindows.get(key);
  if (!current || current.resetAt <= now) {
    archiveReadWindows.set(key, { count: 1, resetAt: now + ARCHIVE_READ_WINDOW_MS });
    return true;
  }
  if (current.count >= ARCHIVE_READ_LIMIT) return false;
  current.count += 1;
  return true;
}

interface UnlockEntry {
  key: string;
  password: string;
  expiresAt: number;
}

const unlockTokens = new Map<string, UnlockEntry>();
const unlockAttempts = new Map<string, { count: number; resetAt: number }>();

function sweepUnlocks(now: number): void {
  for (const [token, entry] of unlockTokens) {
    if (entry.expiresAt <= now) unlockTokens.delete(token);
  }
  for (const [subject, attempt] of unlockAttempts) {
    if (attempt.resetAt <= now) unlockAttempts.delete(subject);
  }
}

function unlockAllowed(subject: string, now: number): boolean {
  const attempt = unlockAttempts.get(subject);
  if (!attempt || attempt.resetAt <= now) {
    unlockAttempts.set(subject, { count: 1, resetAt: now + UNLOCK_WINDOW_MS });
    return true;
  }
  if (attempt.count >= UNLOCK_LIMIT) return false;
  attempt.count += 1;
  return true;
}

function mintUnlock(key: string, password: string): string {
  const now = Date.now();
  sweepUnlocks(now);
  while (unlockTokens.size >= MAX_UNLOCK_ENTRIES) {
    const oldest = unlockTokens.keys().next().value;
    if (oldest === undefined) break;
    unlockTokens.delete(oldest);
  }
  const token = randomBytes(24).toString('base64url');
  unlockTokens.set(token, { key, password, expiresAt: now + UNLOCK_TTL_MS });
  return token;
}

function tokenFor(request: { query: unknown; params: unknown }): string | null {
  const query = request.query as { t?: unknown };
  return typeof query?.t === 'string' && query.t ? query.t : null;
}

function passwordForToken(key: string, token: string | null): string | undefined {
  if (!token) return undefined;
  const entry = unlockTokens.get(token);
  if (!entry) return undefined;
  if (entry.key !== key || entry.expiresAt <= Date.now()) {
    unlockTokens.delete(token);
    return undefined;
  }
  return entry.password;
}

function passwordFor(request: { query: unknown; params: unknown }, key: string): string | undefined {
  return passwordForToken(key, tokenFor(request));
}

interface ArchiveRecord {
  entries: Map<string, JSZip.JSZipObject>;
  order: string[];
  sizes: Map<string, number>;
  entryPath: string | null;
  // Descriptor identity: changes whenever the archive bytes may have changed.
  fingerprint: string;
  // Prefixes (ending in '/') where a nested archive was mounted. Root-relative
  // references inside those trees resolve against the nested mount, not the
  // outer archive root.
  mounts: string[];
  expiresAt: number;
}

const archives = new Map<string, ArchiveRecord>();
// Single-flight archive loads: parallel entry requests for one share must not
// each download and index the whole ZIP. They await the same promise instead.
const archiveLoads = new Map<string, Promise<ArchiveRecord>>();
// A page load asks for every entry at once. Share validation is a network call
// per entry, so concurrent requests for one share await a single validation.
const archiveValidations = new Map<string, Promise<ModuleNode>>();

function sweepArchives(now: number): void {
  for (const [cacheKey, record] of archives) {
    if (record.expiresAt <= now) archives.delete(cacheKey);
  }
}

function archiveCacheKey(key: string, password: string | undefined, fingerprint: string): string {
  // Only the digest lives in the map key; the password itself never appears in
  // a cache key, a log line, or a response. The descriptor fingerprint keeps a
  // re-shared or replaced archive from reusing another file's parsed entries.
  return createHash('sha256')
    .update(key)
    .update('\u0000')
    .update(password ?? '')
    .update('\u0000')
    .update(fingerprint)
    .digest('hex');
}

function normalizeArchivePath(value: string): string | null {
  if (!value || value.length > 1024) return null;
  if (value.startsWith('/') || value.includes('\\') || value.includes('\u0000')) return null;
  const segments = value.split('/');
  if (segments.some((segment) => !segment || segment === '.' || segment === '..')) return null;
  return segments.join('/');
}

function archiveEntrySize(entry: JSZip.JSZipObject): number {
  const size = (entry as unknown as { _data?: { uncompressedSize?: unknown } })._data?.uncompressedSize;
  return typeof size === 'number' && Number.isFinite(size) && size >= 0 ? size : 0;
}

interface ArchiveIndexState {
  entries: Map<string, JSZip.JSZipObject>;
  sizes: Map<string, number>;
  order: string[];
  mounts: string[];
  total: number;
  nestedArchives: number;
}

async function readNestedArchive(
  entry: JSZip.JSZipObject,
  size: number,
): Promise<JSZip | null> {
  // A nested archive that fails to read or parse stays an opaque file entry:
  // an unrelated .zip asset inside the release must not break the preview.
  if (size > ARCHIVE_MAX_NESTED_BYTES) return null;
  let bytes: Uint8Array;
  try {
    bytes = await entry.async('uint8array');
  } catch {
    return null;
  }
  if (bytes.length > ARCHIVE_MAX_NESTED_BYTES) return null;
  try {
    return await JSZip.loadAsync(bytes);
  } catch {
    return null;
  }
}

async function indexArchive(
  zip: JSZip,
  prefix: string,
  depth: number,
  state: ArchiveIndexState,
): Promise<void> {
  for (const [rawPath, entry] of Object.entries(zip.files)) {
    if (entry.dir) continue;
    const path = normalizeArchivePath(prefix + rawPath);
    if (!path) continue;
    const size = archiveEntrySize(entry);
    if (size > ARCHIVE_MAX_ENTRY_BYTES) {
      throw new NextoreClientError('nextore_response_invalid', 'an archive entry is too large to preview', 413, 'archive_entry_too_large');
    }
    state.total += size;
    if (state.total > ARCHIVE_MAX_UNCOMPRESSED_BYTES) {
      throw new NextoreClientError('nextore_response_invalid', 'the shared archive expands beyond the preview limit', 413, 'archive_too_large');
    }
    if (state.entries.size >= ARCHIVE_MAX_ENTRIES && !state.entries.has(path)) {
      throw new NextoreClientError('nextore_response_invalid', 'the shared archive has too many files', 413, 'archive_too_many_entries');
    }
    // First occurrence wins. A nested archive that reuses a path already
    // listed by the outer archive must not silently replace it.
    if (!state.entries.has(path)) {
      state.entries.set(path, entry);
      state.sizes.set(path, size);
      state.order.push(path);
    }
    if (
      depth < ARCHIVE_MAX_DEPTH
      && state.nestedArchives < ARCHIVE_MAX_NESTED_ARCHIVES
      && /\.zip$/iu.test(path)
    ) {
      state.nestedArchives += 1;
      const nested = await readNestedArchive(entry, size);
      if (nested) {
        const nestedPrefix = path.replace(/\.zip$/iu, '') + '/';
        state.mounts.push(nestedPrefix);
        await indexArchive(nested, nestedPrefix, depth + 1, state);
      }
    }
  }
}

async function loadArchiveUncached(
  client: NextoreArtifactClient,
  key: string,
  password: string | undefined,
  fingerprint: string,
  cacheable: boolean,
): Promise<ArchiveRecord> {
  const now = Date.now();
  sweepArchives(now);
  const cacheKey = archiveCacheKey(key, password, fingerprint);
  const cached = cacheable ? archives.get(cacheKey) : undefined;
  if (cached && cached.expiresAt > now) return cached;

  const upstream = await client.fetchPublicShareContent(key, password);
  if (!upstream.ok) {
    throw new NextoreClientError(
      'nextore_http_error',
      'upstream rejected the archive request',
      upstream.status,
    );
  }
  const declared = Number(upstream.headers.get('content-length') ?? '');
  if (Number.isFinite(declared) && declared > ARCHIVE_MAX_BYTES) {
    throw new NextoreClientError('nextore_response_invalid', 'the shared archive is too large to preview', 413, 'archive_too_large');
  }
  const body = Buffer.from(await upstream.arrayBuffer());
  if (body.length > ARCHIVE_MAX_BYTES) {
    throw new NextoreClientError('nextore_response_invalid', 'the shared archive is too large to preview', 413, 'archive_too_large');
  }

  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(body);
  } catch {
    throw new NextoreClientError('nextore_response_invalid', 'the shared file is not a readable ZIP archive', 422, 'archive_invalid');
  }

  const index: ArchiveIndexState = {
    entries: new Map(),
    sizes: new Map(),
    order: [],
    mounts: [],
    total: 0,
    nestedArchives: 0,
  };
  await indexArchive(zip, '', 0, index);
  const { entries, sizes, order, mounts } = index;

  order.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const depth = (value: string) => value.split('/').length;
  const indexCandidates = order
    .filter((path) => /(^|\/)index\.html?$/iu.test(path))
    .sort((a, b) => depth(a) - depth(b) || a.length - b.length || a.localeCompare(b));
  const entryPath = indexCandidates[0]
    ?? order.find((path) => /\.html?$/iu.test(path))
    ?? null;

  const record: ArchiveRecord = {
    entries,
    order,
    sizes,
    entryPath,
    // A descriptor without size/mtime/hash/version cannot prove the bytes did
    // not change. Give each load its own seed so a client can never revalidate
    // an old entry with a stale ETag.
    fingerprint: cacheable ? fingerprint : fingerprint + '\u0000' + randomBytes(8).toString('hex'),
    mounts,
    expiresAt: cacheable ? now + ARCHIVE_TTL_MS : now,
  };
  if (cacheable) {
    while (archives.size >= ARCHIVE_CACHE_LIMIT) {
      const oldest = archives.keys().next().value;
      if (oldest === undefined) break;
      archives.delete(oldest);
    }
    archives.set(cacheKey, record);
  }
  return record;
}

async function loadArchive(
  client: NextoreArtifactClient,
  key: string,
  password: string | undefined,
  fingerprint: string,
  cacheable: boolean,
): Promise<ArchiveRecord> {
  const cacheKey = archiveCacheKey(key, password, fingerprint);
  const now = Date.now();
  const cached = cacheable ? archives.get(cacheKey) : undefined;
  if (cached && cached.expiresAt > now) return cached;
  const inFlight = archiveLoads.get(cacheKey);
  if (inFlight) return inFlight;
  const load = loadArchiveUncached(client, key, password, fingerprint, cacheable);
  archiveLoads.set(cacheKey, load);
  try {
    return await load;
  } finally {
    if (archiveLoads.get(cacheKey) === load) archiveLoads.delete(cacheKey);
  }
}

async function openArchive(
  client: NextoreArtifactClient,
  key: string,
  password: string | undefined,
): Promise<ArchiveRecord> {
  // Re-validate the share on every archive request before the cache answers.
  // A revoked or expired key must stop serving even when the ZIP bytes are
  // still in memory, and a folder share must never be reinterpreted as one.
  // Concurrent requests for the same share share one validation call; the
  // promise is dropped as soon as it settles so the next request re-validates.
  const validationKey = archiveCacheKey(key, password, 'validation');
  let validation = archiveValidations.get(validationKey);
  if (!validation) {
    validation = (async () => {
      const described = await client.describePublicShare<ModuleNode>(key, password);
      if (described?.kind === 'folder'
        || typeof described?.fileName !== 'string'
        || !/\.zip$/iu.test(described.fileName)) {
        throw new NextoreClientError(
          'nextore_response_invalid',
          'the shared file is not a ZIP archive',
          422,
          'archive_invalid',
        );
      }
      return described as ModuleNode;
    })();
    archiveValidations.set(validationKey, validation);
    const settle = () => {
      if (archiveValidations.get(validationKey) === validation) {
        archiveValidations.delete(validationKey);
      }
    };
    void validation.then(settle, settle);
  }
  const node = await validation;
  const identity = [
    typeof node.size === 'number' && Number.isFinite(node.size) ? String(node.size) : '',
    typeof node.modifiedAt === 'string' ? node.modifiedAt : '',
    typeof node.contentHash === 'string' ? node.contentHash : '',
    typeof node.version === 'number' ? String(node.version) : '',
  ].join('\u0000');
  const fingerprint = node.fileName + '\u0000' + (typeof node.expiresAt === 'string' ? node.expiresAt : '') + '\u0000' + identity;
  // A descriptor without size/mtime/hash/version cannot prove the bytes did
  // not change. Do not reuse a parsed archive in that case.
  return loadArchive(client, key, password, fingerprint, identity.replace(/\u0000/gu, '').length > 0);
}

function archiveBasePath(key: string, token: string | null, directory: string): string {
  const encodedDirectory = directory
    ? directory.split('/').map((segment) => encodeURIComponent(segment)).join('/') + '/'
    : '';
  const tokenSegment = token ? 't/' + encodeURIComponent(token) + '/' : '';
  return '/api/public-share/' + encodeURIComponent(key) + '/archive/' + tokenSegment + encodedDirectory;
}

function encodeArchiveEntryPath(path: string): string {
  return path.split('/').map((segment) => encodeURIComponent(segment)).join('/');
}

/**
 * Release ZIPs carry daemon-owned bookkeeping next to the user's files. The
 * share page is a user-facing file browser, not an archive inspector: hide the
 * manifest and per-artifact metadata while keeping them addressable internally
 * for preview and download resolution.
 */
function isInternalShareEntry(path: string): boolean {
  // Only the Release packager's root-level bookkeeping is internal. A user may
  // legitimately ship a nested docs/manifest.json, and hiding that would be a
  // content loss, not a cleanup.
  if (path.includes('/')) return false;
  return path === 'manifest.json' || /\.artifact\.json$/iu.test(path);
}

function archiveDescriptor(
  key: string,
  record: ArchiveRecord,
  token: string | null,
): NextorePublicArchiveDescriptor {
  const base = archiveBasePath(key, token, '');
  const visiblePaths = record.order.filter((path) => !isInternalShareEntry(path));
  const entries: NextorePublicArchiveEntry[] = visiblePaths
    .slice(0, ARCHIVE_LIST_LIMIT)
    .map((path) => ({
      path,
      name: path.includes('/') ? path.slice(path.lastIndexOf('/') + 1) : path,
      size: record.sizes.get(path) ?? 0,
      mimeType: mimeTypeFor(path),
      url: base + encodeArchiveEntryPath(path),
    }));
  return {
    entries,
    entryUrl: record.entryPath ? base + encodeArchiveEntryPath(record.entryPath) : null,
    truncated: visiblePaths.length > ARCHIVE_LIST_LIMIT,
  };
}

function archiveRootScope(
  entryPath: string,
  record: ArchiveRecord,
  archivePrefix: string,
): { known: ReadonlySet<string>; urlPrefix: string } {
  const mount = record.mounts
    .filter((candidate) => candidate && entryPath.startsWith(candidate))
    .sort((a, b) => b.length - a.length)[0];
  if (!mount) {
    return { known: new Set(record.order), urlPrefix: archivePrefix };
  }
  const known = new Set<string>();
  for (const path of record.order) {
    if (path.startsWith(mount)) known.add(path.slice(mount.length));
  }
  return {
    known,
    urlPrefix: archivePrefix + '/' + encodeArchiveEntryPath(mount.replace(/\/$/u, '')),
  };
}

function archiveSpaFallback(record: ArchiveRecord, entryPath: string): string | null {
  let directory = entryPath.includes('/') ? entryPath.slice(0, entryPath.lastIndexOf('/')) : '';
  for (;;) {
    const candidate = directory ? directory + '/index.html' : 'index.html';
    if (record.entries.has(candidate)) return candidate;
    if (!directory) return null;
    const cut = directory.lastIndexOf('/');
    directory = cut === -1 ? '' : directory.slice(0, cut);
  }
}

function archiveEntryEtag(record: ArchiveRecord, entryPath: string, size: number): string {
  return '"' + createHash('sha1')
    .update(record.fingerprint)
    .update('\u0000')
    .update(entryPath)
    .update('\u0000')
    .update(String(size))
    .digest('hex') + '"';
}

async function sendArchiveEntry(
  res: Response,
  key: string,
  record: ArchiveRecord,
  entryPath: string,
  token: string | null,
  edition: Edition,
  connectSrc?: string,
  ifNoneMatch?: string,
  acceptHtml?: boolean,
): Promise<void> {
  let resolvedPath = entryPath;
  let entry = record.entries.get(resolvedPath);
  if (!entry) {
    // A client-side route (`/app/users/42`) is not a file. A navigation falls
    // back to the nearest index.html so a refresh keeps the SPA alive; asset
    // requests still 404 rather than receiving HTML.
    const fallback = acceptHtml === true ? archiveSpaFallback(record, entryPath) : null;
    if (!fallback) {
      res.status(404).json({ error: 'entry_not_found' });
      return;
    }
    resolvedPath = fallback;
    entry = record.entries.get(fallback);
    if (!entry) {
      res.status(404).json({ error: 'entry_not_found' });
      return;
    }
  }
  const size = record.sizes.get(resolvedPath) ?? 0;
  if (size > ARCHIVE_MAX_ENTRY_BYTES) {
    res.status(413).json({ error: 'archive_entry_too_large' });
    return;
  }
  // Every entry stays revalidated (revocation must win), but an unchanged
  // entry answers 304 without paying for another decompression.
  const etag = archiveEntryEtag(record, resolvedPath, size);
  res.setHeader('etag', etag);
  res.setHeader('cache-control', 'private, no-cache');
  if (ifNoneMatch && ifNoneMatch.split(',').map((value) => value.trim()).includes(etag)) {
    res.status(304).end();
    return;
  }
  let body: Buffer;
  try {
    body = Buffer.from(await entry.async('uint8array'));
  } catch {
    res.status(422).json({ error: 'archive_entry_unreadable' });
    return;
  }
  if (body.length > ARCHIVE_MAX_ENTRY_BYTES) {
    res.status(413).json({ error: 'archive_entry_too_large' });
    return;
  }
  const mimeType = mimeTypeFor(resolvedPath);
  const directory = resolvedPath.includes('/')
    ? resolvedPath.slice(0, resolvedPath.lastIndexOf('/'))
    : '';
  const archivePrefix = archiveBasePath(key, token, '').replace(/\/$/u, '');
  const { known, urlPrefix } = archiveRootScope(resolvedPath, record, archivePrefix);
  if (/^text\/html(?:;|$)/iu.test(mimeType)) {
    let html = injectDocumentSupport(
      body.toString('utf8'),
      archiveBasePath(key, token, directory),
      directory,
    );
    html = rewriteInlineJavaScriptUrls(html, resolvedPath, known, urlPrefix, []);
    body = Buffer.from(html, 'utf8');
  } else if (/^(?:text|application)\/(?:javascript|ecmascript)(?:;|$)/iu.test(mimeType)) {
    body = Buffer.from(
      rewriteJavaScriptUrls(body.toString('utf8'), resolvedPath, known, urlPrefix, []),
      'utf8',
    );
  } else if (/^text\/css(?:;|$)/iu.test(mimeType)) {
    // A packaged stylesheet resolves `/images/...` against the site origin,
    // which for a shared ZIP is the branded shell. Rewrite those references
    // relative to the archive path so fonts and background images still load.
    body = Buffer.from(
      rewriteCssReferences(body.toString('utf8'), directory, { outputBase: directory }),
      'utf8',
    );
  }
  res.setHeader('content-type', mimeType);
  res.setHeader('content-length', String(body.length));
  res.setHeader('content-disposition', 'inline');
  res.setHeader('referrer-policy', 'no-referrer');
  res.setHeader('x-content-type-options', 'nosniff');
  // Sandboxed share documents have an opaque origin; their runtime fetch of
  // packaged data needs an explicit CORS allowance. The key already scopes
  // what this route can read.
  res.setHeader('access-control-allow-origin', '*');
  applySameOriginPreviewFrameHeaders(
    edition,
    res,
    connectSrc ? { connectSrc: [connectSrc, 'data:', 'blob:'] } : undefined,
  );
  res.end(body);
}

function shareItems(node: ModuleNode | null): Array<{ id: number; name: string; kind: 'file' | 'folder' }> {
  const raw = Array.isArray(node?.items) ? node.items : [];
  return raw
    .map((entry) => entry as { id?: unknown; name?: unknown; kind?: unknown })
    .filter((entry) => typeof entry?.id === 'number' && typeof entry?.name === 'string')
    .map((entry) => ({
      id: entry.id as number,
      name: entry.name as string,
      kind: entry.kind === 'folder' ? 'folder' : 'file',
    }));
}

function normalizeSharePath(value: string): string | null {
  const decoded = value
    .split('/')
    .filter(Boolean)
    .map((segment) => {
      try {
        return decodeURIComponent(segment);
      } catch {
        return segment;
      }
    });
  if (decoded.length === 0 || decoded.some((segment) => segment === '.' || segment === '..' || segment.includes('\\'))) {
    return null;
  }
  return decoded.join('/');
}

/** Directory of a shared path, in the same normalized form the routes parse. */
function documentDirectory(relativePath: string): string {
  return relativePath.includes('/')
    ? relativePath.slice(0, relativePath.lastIndexOf('/'))
    : '';
}

function assetBaseHref(key: string, relativePath: string, token: string | null): string {
  const directory = documentDirectory(relativePath);
  const suffix = directory
    ? directory.split('/').map((segment) => encodeURIComponent(segment)).join('/') + '/'
    : '';
  const tokenSegment = token ? 't/' + encodeURIComponent(token) + '/' : '';
  return '/api/public-share/' + encodeURIComponent(key) + '/asset/' + tokenSegment + suffix;
}

/**
 * Public HTML runs in an opaque-origin sandbox. Three things must be true
 * before an authored script sees the document: storage APIs must not throw
 * (many prototypes call localStorage on boot), relative CSS/JS/image URLs must
 * resolve to the shared folder rather than to the branded page's /share route,
 * and root-relative asset URLs (`/assets/app.css`) must be rebased onto that
 * same folder instead of the daemon's site root.
 *
 * `rewriteBaseDir` is the document's directory inside the shared tree. It is
 * omitted when the route cannot know it (a single-file share with no path), in
 * which case only the `<base>` element is added.
 */
interface AuthoredBase {
  external: boolean;
  localDir: string | null;
  localSuffix: string;
}

function authoredBase(html: string, rewriteBaseDir: string): AuthoredBase | null {
  const baseOffset = findRealTagOffset(html, /<base(?=[\t\n\f\r />])/iu);
  if (baseOffset < 0) return null;
  const baseEnd = endOfTag(html, baseOffset);
  if (baseEnd <= baseOffset) return null;
  const tag = html.slice(baseOffset, baseEnd + 1);
  const match = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/iu.exec(tag);
  if (!match) return null;
  const raw = (match[1] ?? match[2] ?? match[3] ?? '').trim();
  if (!raw) return null;
  if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/iu.test(raw)) return { external: true, localDir: null, localSuffix: '' };
  const withoutSuffix = raw.split(/[?#]/u)[0] ?? '';
  let decoded = withoutSuffix;
  try {
    decoded = decodeURIComponent(withoutSuffix);
  } catch {
    return null;
  }
  const isDirectory = decoded.endsWith('/');
  const basePath = isDirectory ? decoded : path.posix.dirname(decoded) + '/';
  const resolved = basePath.startsWith('/')
    ? basePath.replace(/^\/+/, '')
    : path.posix.normalize(path.posix.join(rewriteBaseDir, basePath));
  if (!resolved && basePath !== '/') return null;
  if (resolved.startsWith('..')) return null;
  return {
    external: false,
    localDir: resolved.replace(/\/+$/u, ''),
    localSuffix: resolved,
  };
}

function archiveRootBase(baseHref: string, rewriteBaseDir: string | undefined): string {
  const encodedDir = rewriteBaseDir
    ? rewriteBaseDir.split('/').map((segment) => encodeURIComponent(segment)).join('/') + '/'
    : '';
  return encodedDir && baseHref.endsWith(encodedDir)
    ? baseHref.slice(0, -encodedDir.length)
    : baseHref;
}

function injectDocumentSupport(
  html: string,
  baseHref: string | null,
  rewriteBaseDir?: string,
): string {
  const authored = rewriteBaseDir === undefined ? null : authoredBase(html, rewriteBaseDir);
  const localBaseDir = authored?.localDir ?? rewriteBaseDir;
  let next = rewriteBaseDir === undefined || authored?.external === true
    ? html
    // Share-relative rewriting reuses the deploy package's audited rules:
    // asset attributes, `srcset`, `<style>` blocks and `style=""` are all
    // rewritten. Navigation is rebased too: the document lives under the
    // `/share/<token>/` prefix, so an authored `/pricing.html` would otherwise
    // leave the share for the branded shell's root. External URLs stay as-is.
    : rewriteEntryHtmlReferences(html, localBaseDir ?? rewriteBaseDir, {
      outputBase: localBaseDir ?? rewriteBaseDir,
      rewriteNavigation: true,
    });
  let injection = '';
  const effectiveBase = authored?.external === true
    ? null
    : baseHref
      ? authored
        ? archiveRootBase(baseHref, rewriteBaseDir) + authored.localSuffix
        : baseHref
      : null;
  if (effectiveBase) {
    const escapedBase = '<base href="' + effectiveBase.replace(/"/g, '&quot;') + '">';
    const baseOffset = findRealTagOffset(next, /<base(?=[\t\n\f\r />])/iu);
    if (baseOffset >= 0) {
      const baseEnd = endOfTag(next, baseOffset);
      if (baseEnd > baseOffset) {
        next = next.slice(0, baseOffset) + escapedBase + next.slice(baseEnd + 1);
      }
    } else {
      injection += escapedBase;
    }
  }
  if (!next.includes('data-od-sandbox-shim')) injection += buildPreviewSandboxShim({ allowNativeForms: true });
  if (!injection) return next;

  const headOpen = findRealTagOffset(next, HTML_TAG_PATTERNS.headOpen);
  if (headOpen >= 0) {
    const headEnd = endOfTag(next, headOpen);
    if (headEnd >= 0) return next.slice(0, headEnd + 1) + injection + next.slice(headEnd + 1);
  }
  const doctype = /^\s*<!doctype[^>]*>/iu.exec(next);
  const offset = doctype ? doctype[0].length : 0;
  return next.slice(0, offset) + injection + next.slice(offset);
}

async function resolveAssetItem(
  client: NextoreArtifactClient,
  key: string,
  relativePath: string,
  password: string | undefined,
): Promise<number | null> {
  const segments = relativePath.split('/');
  let node = await client.describePublicShare<ModuleNode>(key, password);
  if (node?.kind !== 'folder') return null;
  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index]!;
    const item = shareItems(node).find((entry) => entry.name.toLowerCase() === segment.toLowerCase());
    if (!item) return null;
    const last = index === segments.length - 1;
    if (last) return item.kind === 'file' ? item.id : null;
    if (item.kind !== 'folder') return null;
    node = await client.describePublicShareItem<ModuleNode>(key, item.id, password);
  }
  return null;
}

function statusFor(error: unknown): number {
  if (!(error instanceof NextoreClientError)) return 502;
  if (error.statusCode === 410) return 410;
  if (error.statusCode === 404) return 404;
  if (error.statusCode === 403) return 403;
  if (error.statusCode === 401) return 401;
  if (error.statusCode === 413) return 413;
  if (error.statusCode === 422) return 422;
  if (error.statusCode === 400) return 400;
  return 502;
}

/**
 * Anonymous endpoints behind the branded share page.
 *
 * The browser never talks to NexTore directly: the daemon relays the key to the
 * module, which resolves it against the platform share record on every call.
 * Nothing here reads a NexTore session, so a recipient holding only the link can
 * open it.
 */
export function registerNextorePublicShareRoutes(
  app: Express,
  deps: RegisterNextorePublicShareRoutesDeps,
): void {
  function payload(
    key: string,
    node: ModuleNode | null,
    itemId?: number,
  ): NextorePublicShareDescriptor {
    const root = '/api/public-share/' + encodeURIComponent(key);
    // An item descriptor must stream that item, not the shared root.
    const selfContent = itemId === undefined ? root + '/content' : root + '/item/' + itemId + '/content';
    const kind = node?.kind === 'folder' ? 'folder' : 'file';
    const rawItems = Array.isArray(node?.items) ? node.items : [];
    const items: NextorePublicShareItem[] = rawItems
      .map((entry) => entry as { id?: unknown; name?: unknown; kind?: unknown })
      .filter((entry) => typeof entry?.id === 'number' && typeof entry?.name === 'string')
      .map((entry) => {
        const itemKind = entry.kind === 'folder' ? 'folder' : 'file';
        return {
          id: entry.id as number,
          name: entry.name as string,
          kind: itemKind,
          contentUrl: itemKind === 'file' ? root + '/item/' + String(entry.id) + '/content' : null,
          childrenUrl: itemKind === 'folder' ? root + '/item/' + String(entry.id) : null,
        };
      });
    const fileName = typeof node?.fileName === 'string' ? node.fileName : null;
    const isArchive = kind === 'file' && typeof fileName === 'string' && /\.zip$/iu.test(fileName);
    return {
      kind,
      fileName,
      previewOnly: node?.previewOnly === true,
      expiresAt: typeof node?.expiresAt === 'string' ? node.expiresAt : null,
      contentUrl: kind === 'file' ? selfContent : null,
      items: kind === 'folder' ? items : [],
      ...(isArchive ? { archiveUrl: root + '/archive' } : {}),
    };
  }

  /**
   * Exchange a share password for a short-lived token. The module does the
   * comparison with the platform's own digest; the daemon only keeps the
   * result so the document preview can load without putting the secret in a
   * URL.
   */
  app.post('/api/public-share/:key/unlock', async (req, res: Response) => {
    const key = String(req.params.key ?? '').trim();
    res.setHeader('cache-control', 'no-store');
    if (!key) {
      res.status(400).json({ error: 'invalid_key' });
      return;
    }
    const password = typeof req.get('x-share-password') === 'string'
      ? String(req.get('x-share-password')).trim()
      : '';
    if (!password) {
      res.status(400).json({ error: 'share_password_required' });
      return;
    }
    if (!unlockAllowed(key + '|' + (req.ip ?? ''), Date.now())) {
      res.status(429).json({ error: 'share_password_rate_limited' });
      return;
    }
    try {
      await deps.client.describePublicShare<ModuleNode>(key, password);
      res.json({ token: mintUnlock(key, password) });
    } catch (error) {
      // A wrong password and a missing one answer identically, so the endpoint
      // cannot be used to tell a guarded key from an unknown one.
      res.status(statusFor(error)).json(failure(deps.client, key, error));
    }
  });

  app.get('/api/public-share/:key', async (req, res: Response) => {
    const key = String(req.params.key ?? '').trim();
    res.setHeader('cache-control', 'no-store');
    if (!key) {
      res.status(400).json({ error: 'invalid_key' });
      return;
    }
    try {
      const node = await deps.client.describePublicShare<ModuleNode>(
        key,
        passwordFor(req, key),
      );
      res.json(payload(key, node));
    } catch (error) {
      res.status(statusFor(error)).json(failure(deps.client, key, error));
    }
  });

  app.get('/api/public-share/:key/item/:itemId', async (req, res: Response) => {
    const key = String(req.params.key ?? '').trim();
    const itemId = Number(req.params.itemId);
    res.setHeader('cache-control', 'no-store');
    if (!key || !Number.isInteger(itemId) || itemId <= 0) {
      res.status(400).json({ error: 'invalid_item' });
      return;
    }
    try {
      const node = await deps.client.describePublicShareItem<ModuleNode>(
        key,
        itemId,
        passwordFor(req, key),
      );
      res.json(payload(key, node, itemId));
    } catch (error) {
      res.status(statusFor(error)).json(failure(deps.client, key, error));
    }
  });

  app.get('/api/public-share/:key/content', async (req, res: Response) => {
    const key = String(req.params.key ?? '').trim();
    if (!key) {
      res.status(400).json({ error: 'invalid_key' });
      return;
    }
    await sendContent(
      key,
      () => deps.client.fetchPublicShareContent(key, passwordFor(req, key)),
      deps,
      res,
      null,
      undefined,
      shareConnectSource(req, key),
      undefined,
      req.query.download === '1',
    );
  });

  app.get('/api/public-share/:key/item/:itemId/content', async (req, res: Response) => {
    const key = String(req.params.key ?? '').trim();
    const itemId = Number(req.params.itemId);
    if (!key || !Number.isInteger(itemId) || itemId <= 0) {
      res.status(400).json({ error: 'invalid_item' });
      return;
    }
    const rawPath = typeof req.query.path === 'string' ? req.query.path : '';
    const relativePath = rawPath ? normalizeSharePath(rawPath) : null;
    await sendContent(
      key,
      () => deps.client.fetchPublicShareItemContent(key, itemId, passwordFor(req, key)),
      deps,
      res,
      relativePath ? assetBaseHref(key, relativePath, tokenFor(req)) : null,
      relativePath ? documentDirectory(relativePath) : undefined,
      shareConnectSource(req, key),
      relativePath ?? undefined,
      req.query.download === '1',
    );
  });

  app.get('/api/public-share/:key/archive', async (req, res: Response) => {
    const key = String(req.params.key ?? '').trim();
    if (!key) {
      res.status(400).json({ error: 'invalid_key' });
      return;
    }
    if (!allowArchiveRead(key)) {
      res.status(429).json({ error: 'archive_rate_limited' });
      return;
    }
    if (!acquireArchiveRead(key)) {
      res.setHeader('retry-after', '2');
      res.status(429).json({ error: 'archive_busy' });
      return;
    }
    try {
      const record = await openArchive(deps.client, key, passwordFor(req, key));
      res.setHeader('cache-control', 'no-store');
      res.json(archiveDescriptor(key, record, tokenFor(req)));
    } catch (error) {
      res.status(statusFor(error)).json(failure(deps.client, key, error));
    } finally {
      releaseArchiveRead(key);
    }
  });

  const serveArchiveEntry = async (
    res: Response,
    key: string,
    token: string | null,
    relativePath: string,
    connectSrc?: string,
    ifNoneMatch?: string,
    acceptHtml?: boolean,
  ): Promise<void> => {
    if (!allowArchiveRead(key)) {
      // Entry URLs are loaded as scripts/styles; a JSON body would be turned
      // into an opaque ORB block. Plain text keeps the failure legible.
      res.setHeader('retry-after', '60');
      res.status(429).type('text/plain').send('archive_rate_limited');
      return;
    }
    if (!acquireArchiveRead(key)) {
      res.setHeader('retry-after', '2');
      res.status(429).type('text/plain').send('archive_busy');
      return;
    }
    try {
      const record = await openArchive(deps.client, key, passwordForToken(key, token));
      await sendArchiveEntry(
        res,
        key,
        record,
        relativePath,
        token,
        deps.edition,
        connectSrc,
        ifNoneMatch,
        acceptHtml,
      );
    } catch (error) {
      res.status(statusFor(error)).json(failure(deps.client, key, error));
    } finally {
      releaseArchiveRead(key);
    }
  };

  app.get(/^\/api\/public-share\/([^/]+)\/archive\/t\/([^/]+)\/(.+)$/u, async (req, res: Response) => {
    const params = req.params as unknown as { 0?: string; 1?: string; 2?: string };
    let key = String(params[0] ?? '');
    try {
      key = decodeURIComponent(key);
    } catch {
      // Keep the encoded key; the module will reject it.
    }
    const relativePath = normalizeSharePath(String(params[2] ?? ''));
    if (!key || !relativePath) {
      res.status(400).json({ error: 'invalid_archive_path' });
      return;
    }
    await serveArchiveEntry(
      res,
      key,
      String(params[1] ?? ''),
      relativePath,
      shareConnectSource(req, key),
      typeof req.get('if-none-match') === 'string' ? req.get('if-none-match') : undefined,
      /text\/html/iu.test(req.get('accept') ?? '') || req.get('sec-fetch-dest') === 'document',
    );
  });

  app.get(/^\/api\/public-share\/([^/]+)\/archive\/(.+)$/u, async (req, res: Response) => {
    const params = req.params as unknown as { 0?: string; 1?: string };
    let key = String(params[0] ?? '');
    try {
      key = decodeURIComponent(key);
    } catch {
      // Keep the encoded key; the module will reject it.
    }
    const relativePath = normalizeSharePath(String(params[1] ?? ''));
    if (!key || !relativePath) {
      res.status(400).json({ error: 'invalid_archive_path' });
      return;
    }
    await serveArchiveEntry(
      res,
      key,
      tokenFor(req),
      relativePath,
      shareConnectSource(req, key),
      typeof req.get('if-none-match') === 'string' ? req.get('if-none-match') : undefined,
      /text\/html/iu.test(req.get('accept') ?? '') || req.get('sec-fetch-dest') === 'document',
    );
  });

  const serveAsset = async (
    res: Response,
    key: string,
    relativePath: string,
    password: string | undefined,
    token: string | null,
    connectSrc?: string,
  ): Promise<void> => {
    try {
      const itemId = await resolveAssetItem(deps.client, key, relativePath, password);
      if (itemId === null) {
        res.status(404).json({ error: 'asset_not_found' });
        return;
      }
      await sendContent(
        key,
        () => deps.client.fetchPublicShareItemContent(key, itemId, password),
        deps,
        res,
        assetBaseHref(key, relativePath, token),
        documentDirectory(relativePath),
        connectSrc,
        relativePath,
      );
    } catch (error) {
      res.status(statusFor(error)).json(failure(deps.client, key, error));
    }
  };

  app.get(/^\/api\/public-share\/([^/]+)\/asset\/t\/([^/]+)\/(.+)$/u, async (req, res: Response) => {
    const params = req.params as unknown as { 0?: string; 1?: string; 2?: string };
    let key = String(params[0] ?? '');
    try {
      key = decodeURIComponent(key);
    } catch {
      // Keep the encoded key; the module will reject it.
    }
    const relativePath = normalizeSharePath(String(params[2] ?? ''));
    if (!key || !relativePath) {
      res.status(400).json({ error: 'invalid_asset' });
      return;
    }
    const token = String(params[1] ?? '');
    await serveAsset(res, key, relativePath, passwordForToken(key, token), token, shareConnectSource(req, key));
  });

  app.get(/^\/api\/public-share\/([^/]+)\/asset\/(.+)$/u, async (req, res: Response) => {
    const params = req.params as unknown as { 0?: string; 1?: string };
    let key = String(params[0] ?? '');
    try {
      key = decodeURIComponent(key);
    } catch {
      // Keep the encoded key; the module will reject it.
    }
    const relativePath = normalizeSharePath(String(params[1] ?? ''));
    if (!key || !relativePath) {
      res.status(400).json({ error: 'invalid_asset' });
      return;
    }
    await serveAsset(res, key, relativePath, passwordFor(req, key), tokenFor(req), shareConnectSource(req, key));
  });

  async function sendContent(
    key: string,
    load: () => Promise<globalThis.Response>,
    routeDeps: RegisterNextorePublicShareRoutesDeps,
    res: Response,
    baseHref: string | null,
    rewriteBaseDir?: string,
    connectSrc?: string,
    relativePath?: string,
    download = false,
  ): Promise<void> {
    res.setHeader('cache-control', 'no-store');
    try {
      const upstream = await load();
      if (!upstream.ok) {
        const code = new NextoreClientError(
          'nextore_http_error',
          'upstream rejected the content request',
          upstream.status,
        );
        res.status(statusFor(code)).json(failure(routeDeps.client, key, code));
        return;
      }
      const contentType = upstream.headers.get('content-type') ?? 'application/octet-stream';
      let body = Buffer.from(await upstream.arrayBuffer());
      if (/^text\/html(?:;|$)/iu.test(contentType)) {
        let html = injectDocumentSupport(body.toString('utf8'), baseHref, rewriteBaseDir);
        if (rewriteBaseDir !== undefined && baseHref && relativePath) {
          html = rewriteInlineJavaScriptUrls(
            html,
            relativePath,
            new Set(),
            archiveRootBase(baseHref, rewriteBaseDir).replace(/\/$/u, ''),
            [],
            { allowUnknownRoot: true },
          );
        }
        body = Buffer.from(html, 'utf8');
      } else if (rewriteBaseDir !== undefined && /^(?:text|application)\/(?:javascript|ecmascript)(?:;|$)/iu.test(contentType)) {
        const rootBase = baseHref
          ? archiveRootBase(baseHref, rewriteBaseDir).replace(/\/$/u, '')
          : '';
        if (rootBase) {
          body = Buffer.from(
            rewriteJavaScriptUrls(
              body.toString('utf8'),
              relativePath ?? '',
              new Set(),
              rootBase,
              [],
              { allowUnknownRoot: true },
            ),
            'utf8',
          );
        }
      } else if (rewriteBaseDir !== undefined && /^text\/css(?:;|$)/iu.test(contentType)) {
        // Root-relative `url()` / `@import` in a shared stylesheet would resolve
        // against the branded shell; make them relative to the sheet's own
        // folder so the proxied asset route can answer them.
        body = Buffer.from(
          rewriteCssReferences(body.toString('utf8'), rewriteBaseDir, { outputBase: rewriteBaseDir }),
          'utf8',
        );
      }
      // The shell denies framing, but the share page frames this document on
      // purpose: allow the same origin only, never the shell itself.
      applySameOriginPreviewFrameHeaders(
        routeDeps.edition,
        res,
        connectSrc ? { connectSrc: [connectSrc, 'data:', 'blob:'] } : undefined,
      );
      // The unlock token travels in the asset path. A no-referrer policy keeps
      // an authored external image or font from learning it.
      res.setHeader('referrer-policy', 'no-referrer');
      res.setHeader('x-robots-tag', 'noindex');
      res.setHeader('access-control-allow-origin', '*');
      res.setHeader('content-type', contentType);
      res.setHeader('content-length', String(body.length));
      res.setHeader('content-disposition', download ? 'attachment' : 'inline');
      res.end(body);
    } catch (error) {
      res.status(statusFor(error)).json(failure(routeDeps.client, key, error));
    }
  }
}

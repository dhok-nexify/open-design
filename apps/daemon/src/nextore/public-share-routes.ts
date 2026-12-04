import { randomBytes } from 'node:crypto';

import type { Express, Response } from 'express';

import type {
  Edition,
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

import { applySameOriginPreviewFrameHeaders } from '../nextore-frame-guard.js';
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
  items?: unknown;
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

function assetBaseHref(key: string, relativePath: string, token: string | null): string {
  const directory = relativePath.includes('/')
    ? relativePath.slice(0, relativePath.lastIndexOf('/'))
    : '';
  const suffix = directory
    ? directory.split('/').map((segment) => encodeURIComponent(segment)).join('/') + '/'
    : '';
  const tokenSegment = token ? 't/' + encodeURIComponent(token) + '/' : '';
  return '/api/public-share/' + encodeURIComponent(key) + '/asset/' + tokenSegment + suffix;
}

/**
 * Public HTML runs in an opaque-origin sandbox. Two things must be true before
 * an authored script sees the document: storage APIs must not throw (many
 * prototypes call localStorage on boot), and relative CSS/JS/image URLs must
 * resolve to the shared folder rather than to the branded page's /share route.
 */
function injectDocumentSupport(html: string, baseHref: string | null): string {
  let next = html;
  let injection = '';
  if (baseHref && findRealTagOffset(next, /<base(?=[\t\n\f\r />])/iu) < 0) {
    injection += '<base href="' + baseHref.replace(/"/g, '&quot;') + '">';
  }
  if (!next.includes('data-od-sandbox-shim')) injection += buildPreviewSandboxShim();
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
    return {
      kind,
      fileName: typeof node?.fileName === 'string' ? node.fileName : null,
      previewOnly: node?.previewOnly === true,
      expiresAt: typeof node?.expiresAt === 'string' ? node.expiresAt : null,
      contentUrl: kind === 'file' ? selfContent : null,
      items: kind === 'folder' ? items : [],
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
    );
  });

  const serveAsset = async (
    req: Parameters<typeof passwordFor>[0],
    res: Response,
    key: string,
    relativePath: string,
    password: string | undefined,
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
        null,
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
    await serveAsset(req, res, key, relativePath, passwordForToken(key, String(params[1] ?? '')));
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
    await serveAsset(req, res, key, relativePath, passwordFor(req, key));
  });

  async function sendContent(
    key: string,
    load: () => Promise<globalThis.Response>,
    routeDeps: RegisterNextorePublicShareRoutesDeps,
    res: Response,
    baseHref: string | null,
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
        body = Buffer.from(injectDocumentSupport(body.toString('utf8'), baseHref), 'utf8');
      }
      // The shell denies framing, but the share page frames this document on
      // purpose: allow the same origin only, never the shell itself.
      applySameOriginPreviewFrameHeaders(routeDeps.edition, res);
      res.setHeader('content-type', contentType);
      res.setHeader('content-length', String(body.length));
      res.setHeader('content-disposition', 'inline');
      res.end(body);
    } catch (error) {
      res.status(statusFor(error)).json(failure(routeDeps.client, key, error));
    }
  }
}

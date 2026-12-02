import { randomBytes } from 'node:crypto';

import type { Express, Response } from 'express';

import type {
  Edition,
  NextorePublicShareDescriptor,
  NextorePublicShareFailure,
  NextorePublicShareItem,
} from '@open-design/contracts';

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

function passwordFor(request: { query: unknown; params: unknown }, key: string): string | undefined {
  const query = request.query as { t?: unknown };
  const token = typeof query?.t === 'string' ? query.t : '';
  if (!token) return undefined;
  const entry = unlockTokens.get(token);
  if (!entry) return undefined;
  if (entry.key !== key || entry.expiresAt <= Date.now()) {
    unlockTokens.delete(token);
    return undefined;
  }
  return entry.password;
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
    );
  });

  app.get('/api/public-share/:key/item/:itemId/content', async (req, res: Response) => {
    const key = String(req.params.key ?? '').trim();
    const itemId = Number(req.params.itemId);
    if (!key || !Number.isInteger(itemId) || itemId <= 0) {
      res.status(400).json({ error: 'invalid_item' });
      return;
    }
    await sendContent(
      key,
      () => deps.client.fetchPublicShareItemContent(key, itemId, passwordFor(req, key)),
      deps,
      res,
    );
  });

  async function sendContent(
    key: string,
    load: () => Promise<globalThis.Response>,
    routeDeps: RegisterNextorePublicShareRoutesDeps,
    res: Response,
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
      const body = Buffer.from(await upstream.arrayBuffer());
      // The shell denies framing, but the share page frames this document on
      // purpose: allow the same origin only, never the shell itself.
      applySameOriginPreviewFrameHeaders(routeDeps.edition, res);
      res.setHeader('content-type', upstream.headers.get('content-type') ?? 'application/octet-stream');
      res.setHeader('content-length', String(body.length));
      res.setHeader('content-disposition', 'inline');
      res.end(body);
    } catch (error) {
      res.status(statusFor(error)).json(failure(routeDeps.client, key, error));
    }
  }
}

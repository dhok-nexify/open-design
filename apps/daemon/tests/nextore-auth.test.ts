import http from 'node:http';
import Database from 'better-sqlite3';
import express from 'express';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextoreClientError, type NextoreClient } from '../src/nextore/client.js';
import type { NextoreConfig } from '../src/nextore/config.js';
import { migrateNextoreDatabase } from '../src/nextore/db.js';
import { createNextoreSelfTestHandler } from '../src/nextore/routes.js';
import { isNextoreInternalSignedRequest } from '../src/nextore/host-access.js';
import {
  createNextoreAuth,
  safeReturnTo,
  SESSION_COOKIE,
} from '../src/nextore/auth/routes.js';
import {
  deriveNextoreSecrets,
  signPayload,
  type NextoreSecrets,
} from '../src/nextore/auth/secrets.js';
import {
  createNextoreSessionStore,
  type NextoreSessionStore,
} from '../src/nextore/auth/session-store.js';

const nativeFetch = globalThis.fetch.bind(globalThis);

const config: NextoreConfig = {
  baseUrl: 'http://nextore.test',
  oauthClientId: 'designer-client',
  designerBaseUrl: 'http://designer.test',
  secretFile: '/unused',
  trustProxy: null,
};

const member = {
  id: 7,
  login: 'admin',
  fullName: 'Site Admin',
  email: 'admin@example.test',
  language: 'zh-TW',
  profileObjectId: 70,
};

let db: Database.Database;
let store: NextoreSessionStore;
let secrets: NextoreSecrets;
let server: http.Server | undefined;
let baseUrl = '';
let clock = Date.now();

function listen(app: express.Express): Promise<void> {
  server = http.createServer(app);
  return new Promise((resolve) => {
    server!.listen(0, '127.0.0.1', () => {
      const address = server!.address();
      if (!address || typeof address === 'string') throw new Error('Expected a TCP listener.');
      baseUrl = 'http://127.0.0.1:' + address.port;
      resolve();
    });
  });
}

async function closeServer(): Promise<void> {
  if (!server) return;
  const current = server;
  server = undefined;
  // An event stream stays open by design; a failed test must not wait for it.
  current.closeAllConnections?.();
  if (!current.listening) return;
  await new Promise<void>((resolve, reject) => {
    current.close((error) => (error ? reject(error) : resolve()));
  });
}

function client(overrides: {
  bootstrap?: (token: string) => Promise<unknown>;
  tierModels?: (token: string, tier: string) => Promise<unknown>;
  contractVersion?: number;
} = {}): NextoreClient {
  return {
    health: async () => ({ moduleVersion: '1.0.0' }),
    contract: async () => ({ contractVersion: overrides.contractVersion ?? 2, features: [] }),
    branding: async () => ({
      siteTitle: 'NexTore Designer',
      brandName: 'NexTore Designer',
      primaryColor: '#4F46E5',
      version: 1,
    }),
    bootstrap: (overrides.bootstrap ?? (async () => ({ member }))) as NextoreClient['bootstrap'],
    tierModels: (overrides.tierModels ?? (async (_token: string, tier: string) => ({
      object: 'list',
      data: [{ id: tier, object: 'model' }],
    }))) as NextoreClient['tierModels'],
    projectAccess: async <T>() => ({} as T),
    projectPermissionUrl: async <T>() => ({} as T),
    workspaces: async <T>() => ({} as T),
    workspaceProjects: async <T>() => ({} as T),
    groups: async <T>() => ({} as T),
    createWorkspace: async <T>() => ({} as T),
    createProject: async <T>() => ({} as T),
    deleteProject: async <T>() => ({} as T),
  };
}

function buildApp(
  nextoreClient: NextoreClient = client(),
  options: { hintRetryDelaysMs?: readonly number[] } = {},
): express.Express {
  const app = express();
  // Mirrors server.ts: the global parser is mounted before the auth routes, so
  // the sign-out hint can read its body.
  app.use(express.json({ limit: '16kb' }));
  const auth = createNextoreAuth({
    config,
    client: nextoreClient,
    store,
    secrets: () => secrets,
    now: () => clock,
    ...options,
  });
  auth.registerRoutes(app);
  app.use('/api', auth.gate);
  app.all('/api/probe', (req, res) => {
    res.json({
      appUserId: req.headers['x-od-app-user-id'] ?? null,
      workspaceId: req.headers['x-od-workspace-id'] ?? null,
      queryWorkspaceId: req.query.workspaceId ?? null,
    });
  });
  return app;
}

function sessionCookie(sid: string, issuedAt = clock): string {
  return SESSION_COOKIE + '=' + encodeURIComponent(signPayload(secrets, { sid, issuedAt }));
}

function responseCookies(response: Response): string[] {
  return response.headers.getSetCookie();
}

function cookieValue(setCookies: string[], name: string): string {
  const match = setCookies
    .map((value) => value.split(';', 1)[0] ?? '')
    .find((value) => value.startsWith(name + '='));
  if (!match) throw new Error('Missing cookie ' + name);
  return match.slice(name.length + 1);
}

beforeEach(() => {
  db = new Database(':memory:');
  db.exec('CREATE TABLE projects (id TEXT PRIMARY KEY); CREATE TABLE messages (id TEXT PRIMARY KEY);');
  migrateNextoreDatabase(db);
  secrets = deriveNextoreSecrets('designer-test-secret-'.repeat(3));
  store = createNextoreSessionStore(() => db, () => secrets);
  clock = Date.now();
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await closeServer();
  db.close();
});

describe('safeReturnTo', () => {
  it('keeps same-origin paths and rejects protocol-relative or backslash redirects', () => {
    expect(safeReturnTo('/projects?view=grid#top')).toBe('/projects?view=grid#top');
    expect(safeReturnTo('//evil.example')).toBe('/');
    expect(safeReturnTo('/\\evil.example')).toBe('/');
    expect(safeReturnTo('/ok\u0000')).toBe('/');
    expect(safeReturnTo('https://evil.example')).toBe('/');
  });
});

describe('Nextore session store', () => {
  it('stores both tokens encrypted and can still read them back', () => {
    const session = store.create({
      memberId: member.id,
      member,
      accessToken: 'access-plaintext',
      refreshToken: 'refresh-plaintext',
      tokenExpiresAt: clock + 60 * 60 * 1000,
    });

    const row = db.prepare(
      'SELECT access_token_enc, refresh_token_enc FROM nextore_sessions WHERE sid = ?',
    ).get(session.sid) as { access_token_enc: Buffer; refresh_token_enc: Buffer };
    expect(row.access_token_enc.toString('utf8')).not.toContain('access-plaintext');
    expect(row.refresh_token_enc.toString('utf8')).not.toContain('refresh-plaintext');
    expect(store.find(session.sid)).toMatchObject({
      accessToken: 'access-plaintext',
      refreshToken: 'refresh-plaintext',
    });
  });

  it('prunes rows whose last activity has left the session window', () => {
    const session = store.create({
      memberId: member.id,
      member,
      accessToken: 'access-1',
      refreshToken: 'refresh-1',
      tokenExpiresAt: null,
    });
    db.prepare('UPDATE nextore_sessions SET last_seen_at = ? WHERE sid = ?')
      .run(clock - 9 * 60 * 60 * 1000, session.sid);

    expect(store.pruneExpired(clock - 8 * 60 * 60 * 1000)).toBe(1);
    expect(store.find(session.sid)).toBeNull();
  });
});

describe('Nextore OAuth routes', () => {
  it('completes code + PKCE sign-in and reads the camelCase bootstrap member', async () => {
    const tokenFetch = vi.fn(async () => new Response(JSON.stringify({
      access_token: 'access-1',
      refresh_token: 'refresh-1',
      expires_in: 3600,
      scope: 'mcp:tools',
    }), { status: 200, headers: { 'content-type': 'application/json' } }));
    vi.stubGlobal('fetch', tokenFetch);

    const bootstrap = vi.fn(async (token: string) => {
      expect(token).toBe('access-1');
      return { member };
    });
    await listen(buildApp(client({ bootstrap })));

    const start = await nativeFetch(baseUrl + '/auth/start?return=' + encodeURIComponent('/projects?view=grid'), {
      redirect: 'manual',
    });
    expect(start.status).toBe(302);
    const authorize = new URL(start.headers.get('location') ?? '');
    expect(authorize.origin).toBe('http://nextore.test');
    expect(authorize.pathname).toBe('/oauth/authorize');
    expect(authorize.searchParams.get('client_id')).toBe('designer-client');
    expect(authorize.searchParams.get('redirect_uri')).toBe('http://designer.test/auth/callback');
    expect(authorize.searchParams.get('code_challenge_method')).toBe('S256');
    // The scope is deliberately absent: the authorization server grants what this client was
    // registered for, so one daemon build serves both an 'mcp:tools' pairing and a trusted
    // 'designer' one. Naming either explicitly refuses the other.
    expect(authorize.searchParams.has('scope')).toBe(false);
    const state = authorize.searchParams.get('state') ?? '';
    expect(state.length).toBeGreaterThan(20);

    const pending = cookieValue(responseCookies(start), 'nxd_oauth');
    const callback = await nativeFetch(
      baseUrl + '/auth/callback?code=code-1&state=' + encodeURIComponent(state),
      { headers: { cookie: 'nxd_oauth=' + pending }, redirect: 'manual' },
    );
    expect(callback.status).toBe(302);
    expect(callback.headers.get('location')).toBe('/projects?view=grid');

    const session = cookieValue(responseCookies(callback), SESSION_COOKIE);
    const me = await nativeFetch(baseUrl + '/auth/me', {
      headers: { cookie: SESSION_COOKIE + '=' + session },
    });
    expect(me.status).toBe(200);
    await expect(me.json()).resolves.toMatchObject({
      signedIn: true,
      member: { id: 7, login: 'admin', language: 'zh-TW' },
    });
    expect(bootstrap).toHaveBeenCalledWith('access-1');
  });

  it('reports whether the session came from the handshake that just ran', async () => {
    const session = store.create({
      memberId: member.id,
      member,
      accessToken: 'access-1',
      refreshToken: 'refresh-1',
      tokenExpiresAt: clock + 60 * 60 * 1000,
    });
    await listen(buildApp(client({ bootstrap: async () => ({ member }) })));

    const fresh = await nativeFetch(baseUrl + '/auth/me', { headers: { cookie: sessionCookie(session.sid) } });
    expect(fresh.status).toBe(200);
    await expect(fresh.json()).resolves.toMatchObject({ freshSession: true });

    clock += 61_000;
    const stale = await nativeFetch(baseUrl + '/auth/me', { headers: { cookie: sessionCookie(session.sid) } });
    expect(stale.status).toBe(200);
    await expect(stale.json()).resolves.toMatchObject({ freshSession: false });
  });

  it('strips client-supplied workspace identity and binds the member id', async () => {
    const session = store.create({
      memberId: member.id,
      member,
      accessToken: 'access-1',
      refreshToken: 'refresh-1',
      tokenExpiresAt: clock + 60 * 60 * 1000,
    });
    await listen(buildApp());

    const response = await nativeFetch(
      baseUrl + '/api/probe?workspaceId=spoofed-workspace&workspaceMemberId=999',
      {
        method: 'POST',
        headers: {
          cookie: sessionCookie(session.sid),
          origin: config.designerBaseUrl,
          'x-od-workspace-id': 'spoofed-workspace',
          'x-od-workspace-member-id': '999',
          'x-od-app-user-id': 'attacker',
        },
      },
    );
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      appUserId: '7',
      workspaceId: null,
      queryWorkspaceId: null,
    });
  });

  it('rejects a state-changing request from another origin', async () => {
    const session = store.create({
      memberId: member.id,
      member,
      accessToken: 'access-1',
      refreshToken: 'refresh-1',
      tokenExpiresAt: clock + 60 * 60 * 1000,
    });
    await listen(buildApp());

    const response = await nativeFetch(baseUrl + '/api/probe', {
      method: 'POST',
      headers: {
        cookie: sessionCookie(session.sid),
        origin: 'http://evil.test',
      },
    });
    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toMatchObject({ error: { code: 'ORIGIN_REJECTED' } });
  });

  it('persists profile changes returned by periodic revalidation', async () => {
    const session = store.create({
      memberId: member.id,
      member: { ...member, fullName: 'Old Name' },
      accessToken: 'access-1',
      refreshToken: 'refresh-1',
      tokenExpiresAt: clock + 60 * 60 * 1000,
    });
    db.prepare('UPDATE nextore_sessions SET last_validated_at = ? WHERE sid = ?')
      .run(clock - 10 * 60 * 1000, session.sid);
    await listen(buildApp(client({
      bootstrap: async () => ({ member: { ...member, fullName: 'New Name' } }),
    })));

    const response = await nativeFetch(baseUrl + '/auth/me', {
      headers: { cookie: sessionCookie(session.sid) },
    });
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      member: { fullName: 'New Name' },
    });
    expect(store.find(session.sid)?.member.fullName).toBe('New Name');
  });

  it('re-asks the module on ?revalidate=1 even inside the read budget', async () => {
    // A session whose rights cache is already populated is not revalidated on
    // every read; the foreground probe must bypass that budget or a sign-out
    // at the site stays invisible for up to five minutes.
    const session = store.create({
      memberId: member.id,
      member: {
        ...member,
        rights: { access: true, createProject: true, admin: false, manageMcp: false },
      },
      accessToken: 'access-1',
      refreshToken: 'refresh-1',
      tokenExpiresAt: clock + 60 * 60 * 1000,
    });
    const bootstrap = vi.fn(async () => ({ member }));
    await listen(buildApp(client({ bootstrap })));

    const plain = await nativeFetch(baseUrl + '/auth/me', {
      headers: { cookie: sessionCookie(session.sid) },
    });
    expect(plain.status).toBe(200);
    expect(bootstrap).not.toHaveBeenCalled();

    // Forced probes are throttled by the same nine-second floor the front
    // end's ten-second watchdog clears; step past it.
    clock += 16_000;
    const forced = await nativeFetch(baseUrl + '/auth/me?revalidate=1', {
      headers: { cookie: sessionCookie(session.sid) },
    });
    expect(forced.status).toBe(200);
    expect(bootstrap).toHaveBeenCalledTimes(1);
  });

  it('signs out when a forced revalidation finds the connection revoked', async () => {
    const session = store.create({
      memberId: member.id,
      member: {
        ...member,
        rights: { access: true, createProject: true, admin: false, manageMcp: false },
      },
      accessToken: 'access-1',
      refreshToken: 'refresh-1',
      tokenExpiresAt: clock + 60 * 60 * 1000,
    });
    // The site revoked the connection at sign-out; the refresh token is dead
    // too, so the refresh grant answers invalid_grant.
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      error: 'invalid_grant',
      error_description: 'The connection was revoked.',
    }), { status: 400, headers: { 'content-type': 'application/json' } })));
    await listen(buildApp(client({
      bootstrap: async () => {
        throw new NextoreClientError('nextore_http_error', 'unauthorized', 401);
      },
    })));

    clock += 16_000;
    const forced = await nativeFetch(baseUrl + '/auth/me?revalidate=1', {
      headers: { cookie: sessionCookie(session.sid) },
    });
    expect(forced.status).toBe(401);
    await expect(forced.json()).resolves.toEqual({ signedIn: false });
    expect(store.find(session.sid)).toBeNull();
  });

  it('pushes session_revoked to an open stream when a sign-out hint finds the connection revoked', async () => {
    const session = store.create({
      memberId: member.id,
      member: {
        ...member,
        rights: { access: true, createProject: true, admin: false, manageMcp: false },
      },
      accessToken: 'access-1',
      refreshToken: 'refresh-1',
      tokenExpiresAt: clock + 60 * 60 * 1000,
    });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      error: 'invalid_grant',
      error_description: 'The connection was revoked.',
    }), { status: 400, headers: { 'content-type': 'application/json' } })));
    await listen(buildApp(client({
      bootstrap: async () => {
        throw new NextoreClientError('nextore_http_error', 'unauthorized', 401);
      },
    })));

    const stream = await nativeFetch(baseUrl + '/auth/session/events', {
      headers: { cookie: sessionCookie(session.sid) },
    });
    expect(stream.status).toBe(200);
    const reader = stream.body!.getReader();
    const decoder = new TextDecoder();
    const ready = await reader.read();
    expect(decoder.decode(ready.value)).toContain('event: ready');

    const hint = await nativeFetch(baseUrl + '/auth/session-ended', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ memberId: member.id }),
    });
    expect(hint.status).toBe(202);
    await expect(hint.json()).resolves.toEqual({ accepted: 1 });

    // The push is the whole point: the tab learns without asking.
    const pushed = await reader.read();
    expect(decoder.decode(pushed.value)).toContain('"state":"revoked"');
    expect(store.find(session.sid)).toBeNull();
    await reader.cancel();
  });

  it('re-checks once when the revocation sweep has not landed by the hint', async () => {
    const session = store.create({
      memberId: member.id,
      member,
      accessToken: 'access-1',
      refreshToken: 'refresh-1',
      tokenExpiresAt: clock + 60 * 60 * 1000,
    });
    let revoked = false;
    let bootstraps = 0;
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      error: 'invalid_grant',
      error_description: 'The connection was revoked.',
    }), { status: 400, headers: { 'content-type': 'application/json' } })));
    await listen(buildApp(client({
      bootstrap: async () => {
        bootstraps += 1;
        if (revoked) throw new NextoreClientError('nextore_http_error', 'unauthorized', 401);
        return { member };
      },
    }), { hintRetryDelaysMs: [25] }));

    const stream = await nativeFetch(baseUrl + '/auth/session/events', {
      headers: { cookie: sessionCookie(session.sid) },
    });
    expect(stream.status).toBe(200);
    const reader = stream.body!.getReader();
    const decoder = new TextDecoder();
    await reader.read(); // the ready frame

    const hint = await nativeFetch(baseUrl + '/auth/session-ended', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ memberId: member.id }),
    });
    expect(hint.status).toBe(202);

    // The immediate check answers "still valid" because the sweep has not
    // finished yet. Flip the connection now; only the delayed re-check can
    // observe it.
    await vi.waitFor(() => expect(bootstraps).toBeGreaterThanOrEqual(1), { timeout: 500 });
    expect(store.find(session.sid)).not.toBeNull();
    revoked = true;

    const pushed = await Promise.race([
      reader.read(),
      new Promise<never>((_, reject) => {
        setTimeout(() => reject(new Error('no revocation push')), 1_000);
      }),
    ]);
    expect(decoder.decode(pushed.value)).toContain('"state":"revoked"');
    expect(store.find(session.sid)).toBeNull();
    await reader.cancel();
  });

  it('keeps re-checking while the sweep is still running, then stops at the revocation', async () => {
    const session = store.create({
      memberId: member.id,
      member,
      accessToken: 'access-1',
      refreshToken: 'refresh-1',
      tokenExpiresAt: clock + 60 * 60 * 1000,
    });
    let bootstraps = 0;
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      error: 'invalid_grant',
      error_description: 'The connection was revoked.',
    }), { status: 400, headers: { 'content-type': 'application/json' } })));
    await listen(buildApp(client({
      bootstrap: async () => {
        bootstraps += 1;
        // The sweep finishes only after two earlier looks said "still valid".
        if (bootstraps >= 3) {
          throw new NextoreClientError('nextore_http_error', 'unauthorized', 401);
        }
        return { member };
      },
    }), { hintRetryDelaysMs: [20, 70] }));

    const stream = await nativeFetch(baseUrl + '/auth/session/events', {
      headers: { cookie: sessionCookie(session.sid) },
    });
    expect(stream.status).toBe(200);
    const reader = stream.body!.getReader();
    const decoder = new TextDecoder();
    await reader.read(); // the ready frame

    const hint = await nativeFetch(baseUrl + '/auth/session-ended', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ memberId: member.id }),
    });
    expect(hint.status).toBe(202);

    const pushed = await Promise.race([
      reader.read(),
      new Promise<never>((_, reject) => {
        setTimeout(() => reject(new Error('no revocation push')), 1_000);
      }),
    ]);
    expect(decoder.decode(pushed.value)).toContain('"state":"revoked"');
    expect(bootstraps).toBeGreaterThanOrEqual(3);
    expect(store.find(session.sid)).toBeNull();
    await reader.cancel();
  });

  it('rejects a sign-out hint without a member id', async () => {
    await listen(buildApp());
    const response = await nativeFetch(baseUrl + '/auth/session-ended', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ memberId: 'nobody' }),
    });
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({ error: { code: 'BAD_REQUEST' } });
  });

  it('refreshes once when parallel requests find an expired access token', async () => {
    const session = store.create({
      memberId: member.id,
      member,
      accessToken: 'expired-access',
      refreshToken: 'refresh-1',
      tokenExpiresAt: clock - 1000,
    });
    const tokenFetch = vi.fn(async () => new Response(JSON.stringify({
      access_token: 'fresh-access',
      refresh_token: 'refresh-2',
      expires_in: 3600,
    }), { status: 200, headers: { 'content-type': 'application/json' } }));
    vi.stubGlobal('fetch', tokenFetch);

    await listen(buildApp(client({
      bootstrap: async (token: string) => {
        expect(token).toBe('fresh-access');
        return { member };
      },
    })));

    const reply = await Promise.all([
      nativeFetch(baseUrl + '/auth/me', { headers: { cookie: sessionCookie(session.sid) } }),
      nativeFetch(baseUrl + '/auth/me', { headers: { cookie: sessionCookie(session.sid) } }),
    ]);
    expect(reply.map((response) => response.status)).toEqual([200, 200]);
    expect(tokenFetch).toHaveBeenCalledTimes(1);
    expect(store.find(session.sid)?.refreshToken).toBe('refresh-2');
  });

  it('keeps the session when a refresh fails transiently', async () => {
    const session = store.create({
      memberId: member.id,
      member,
      accessToken: 'expired-access',
      refreshToken: 'refresh-1',
      tokenExpiresAt: clock - 1000,
    });
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new TypeError('network down');
    }));
    await listen(buildApp());

    const response = await nativeFetch(baseUrl + '/auth/me', {
      headers: { cookie: sessionCookie(session.sid) },
    });
    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({ error: { code: 'NEXTORE_UNAVAILABLE' } });
    expect(store.find(session.sid)).not.toBeNull();
  });

  it('deletes the session when the refreshed credential is still unauthorized', async () => {
    const session = store.create({
      memberId: member.id,
      member,
      accessToken: 'expired-access',
      refreshToken: 'refresh-1',
      tokenExpiresAt: clock - 1000,
    });
    db.prepare('UPDATE nextore_sessions SET last_validated_at = ? WHERE sid = ?')
      .run(clock - 10 * 60 * 1000, session.sid);
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      access_token: 'fresh-access',
      refresh_token: 'refresh-2',
      expires_in: 3600,
    }), { status: 200, headers: { 'content-type': 'application/json' } })));
    await listen(buildApp(client({
      bootstrap: async () => {
        throw new NextoreClientError('nextore_http_error', 'unauthorized', 401);
      },
    })));

    const response = await nativeFetch(baseUrl + '/auth/me', {
      headers: { cookie: sessionCookie(session.sid) },
    });
    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual({ signedIn: false });
    expect(store.find(session.sid)).toBeNull();
  });

  it('deletes the session when the refresh token is permanently refused', async () => {
    const session = store.create({
      memberId: member.id,
      member,
      accessToken: 'expired-access',
      refreshToken: 'refresh-1',
      tokenExpiresAt: clock - 1000,
    });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      error: 'invalid_grant',
      error_description: 'The refresh token was already replaced.',
    }), { status: 400, headers: { 'content-type': 'application/json' } })));
    await listen(buildApp());

    const response = await nativeFetch(baseUrl + '/auth/me', {
      headers: { cookie: sessionCookie(session.sid) },
    });
    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual({ signedIn: false });
    expect(store.find(session.sid)).toBeNull();
  });
});

function buildSelfTestApp(nextoreClient: NextoreClient = client()): express.Express {
  const app = express();
  const auth = createNextoreAuth({
    config,
    client: nextoreClient,
    store,
    secrets: () => secrets,
    now: () => clock,
  });
  app.use('/api', auth.gate);
  app.get('/api/nextore/self-test', createNextoreSelfTestHandler(nextoreClient));
  return app;
}

describe('NexTore self-test session resolution', () => {
  it('fails the module check when the module speaks another contract version', async () => {
    // A half-deployed pair must fail here, not later inside a feature.
    await listen(buildSelfTestApp(client({ contractVersion: 1 })));

    const response = await nativeFetch(baseUrl + '/api/nextore/self-test');

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      ok: false,
      checks: {
        module: { status: 'unavailable', code: 'module_contract_mismatch' },
      },
    });
  });

  it('answers anonymously when no session cookie arrives', async () => {
    await listen(buildSelfTestApp());

    const response = await nativeFetch(baseUrl + '/api/nextore/self-test');

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      ok: true,
      checks: {
        authentication: { status: 'pending_session', code: 'session_required' },
        llm: { status: 'pending_session', code: 'session_required' },
      },
    });
  });

  it('resolves the session and probes both tiers with its token', async () => {
    const session = store.create({
      memberId: member.id,
      member,
      accessToken: 'access-1',
      refreshToken: 'refresh-1',
      tokenExpiresAt: clock + 60 * 60 * 1000,
    });
    const tierModels = vi.fn(async (token: string, tier: string) => {
      expect(token).toBe('access-1');
      return { object: 'list', data: [{ id: tier, object: 'model' }] };
    });
    await listen(buildSelfTestApp(client({
      bootstrap: async () => ({ member }),
      tierModels,
    })));

    const response = await nativeFetch(baseUrl + '/api/nextore/self-test', {
      headers: { cookie: sessionCookie(session.sid) },
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      ok: true,
      checks: {
        authentication: { status: 'ok' },
        llm: { status: 'ok', tiers: { fast: { status: 'ok' }, expert: { status: 'ok' } } },
      },
    });
    expect(tierModels).toHaveBeenCalledTimes(2);
  });

  it('marks the request as diagnostic for downstream business middleware', async () => {
    const session = store.create({
      memberId: member.id,
      member,
      accessToken: 'access-1',
      refreshToken: 'refresh-1',
      tokenExpiresAt: clock + 60 * 60 * 1000,
    });
    const app = express();
    const auth = createNextoreAuth({
      config,
      client: client(),
      store,
      secrets: () => secrets,
      now: () => clock,
    });
    app.use('/api', auth.gate);
    app.get('/api/nextore/self-test', (_req, res) => {
      res.json({
        diagnostic: res.locals.nextoreDiagnostic === true,
        resolved: Boolean(res.locals.nextoreSession),
      });
    });
    await listen(app);

    const response = await nativeFetch(baseUrl + '/api/nextore/self-test', {
      headers: { cookie: sessionCookie(session.sid) },
    });

    await expect(response.json()).resolves.toEqual({ diagnostic: true, resolved: true });
  });

  it('refuses to resolve a session for a foreign origin', async () => {
    const session = store.create({
      memberId: member.id,
      member,
      accessToken: 'access-1',
      refreshToken: 'refresh-1',
      tokenExpiresAt: clock + 60 * 60 * 1000,
    });
    const bootstrap = vi.fn(async () => ({ member }));
    const tierModels = vi.fn(async () => ({ object: 'list', data: [] }));
    await listen(buildSelfTestApp(client({ bootstrap, tierModels })));

    const response = await nativeFetch(baseUrl + '/api/nextore/self-test', {
      headers: { cookie: sessionCookie(session.sid), origin: 'http://evil.test' },
    });

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toMatchObject({ error: { code: 'ORIGIN_REJECTED' } });
    expect(bootstrap).not.toHaveBeenCalled();
    expect(tierModels).not.toHaveBeenCalled();
  });

  it('reuses the gate refresh instead of reporting an expired session', async () => {
    const session = store.create({
      memberId: member.id,
      member,
      accessToken: 'expired-access',
      refreshToken: 'refresh-1',
      tokenExpiresAt: clock - 1000,
    });
    const tokenFetch = vi.fn(async () => new Response(JSON.stringify({
      access_token: 'fresh-access',
      refresh_token: 'refresh-2',
      expires_in: 3600,
    }), { status: 200, headers: { 'content-type': 'application/json' } }));
    vi.stubGlobal('fetch', tokenFetch);
    const tierModels = vi.fn(async (token: string) => {
      expect(token).toBe('fresh-access');
      return { object: 'list', data: [{ id: 'fast', object: 'model' }] };
    });
    await listen(buildSelfTestApp(client({
      bootstrap: async (token: string) => {
        expect(token).toBe('fresh-access');
        return { member };
      },
      tierModels,
    })));

    const response = await nativeFetch(baseUrl + '/api/nextore/self-test', {
      headers: { cookie: sessionCookie(session.sid) },
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      checks: {
        authentication: { status: 'ok' },
        llm: { status: 'ok' },
      },
    });
    expect(tokenFetch).toHaveBeenCalledTimes(1);
    expect(store.find(session.sid)?.accessToken).toBe('fresh-access');
  });
});

describe('NexTore session lifetime policy', () => {
  const rightsMember = {
    ...member,
    rights: { access: true, createProject: true, admin: false, manageMcp: false },
  };

  function signIn() {
    return store.create({
      memberId: member.id,
      member: rightsMember,
      accessToken: 'access-1',
      refreshToken: 'refresh-1',
      tokenExpiresAt: clock + 60 * 60 * 1000,
    });
  }

  it('keeps a session past eight hours while real activity continues', async () => {
    const session = signIn();
    // The old absolute cap is gone: a continuously used session renews its
    // OAuth access token and stays valid until the connection is revoked or
    // the sliding idle window closes.
    db.prepare('UPDATE nextore_sessions SET created_at = ? WHERE sid = ?')
      .run(clock - 9 * 60 * 60 * 1000, session.sid);
    await listen(buildApp());

    const response = await nativeFetch(baseUrl + '/api/probe', {
      headers: { cookie: sessionCookie(session.sid) },
    });

    expect(response.status).toBe(200);
    expect(store.find(session.sid)).not.toBeNull();
  });

  it('does not treat a session heartbeat as user activity', async () => {
    const session = signIn();
    const idleStartedAt = clock - (8 * 60 * 60 * 1000 - 60 * 1000);
    db.prepare('UPDATE nextore_sessions SET last_seen_at = ? WHERE sid = ?')
      .run(idleStartedAt, session.sid);
    await listen(buildApp());

    const me = await nativeFetch(baseUrl + '/auth/me', {
      headers: { cookie: sessionCookie(session.sid) },
    });
    expect(me.status).toBe(200);
    const row = db.prepare('SELECT last_seen_at FROM nextore_sessions WHERE sid = ?')
      .get(session.sid) as { last_seen_at: number };
    expect(row.last_seen_at).toBe(idleStartedAt);

    clock += 2 * 60 * 1000;
    const probe = await nativeFetch(baseUrl + '/api/probe', {
      headers: { cookie: sessionCookie(session.sid) },
    });
    expect(probe.status).toBe(401);
    expect(store.find(session.sid)).toBeNull();
  });

  it('records real activity without revalidating the connection', async () => {
    const session = signIn();
    const bootstrap = vi.fn(async () => ({ member: rightsMember }));
    await listen(buildApp(client({ bootstrap })));

    clock += 61 * 1000;
    const response = await nativeFetch(baseUrl + '/auth/activity', {
      method: 'POST',
      headers: { cookie: sessionCookie(session.sid), origin: config.designerBaseUrl },
    });

    expect(response.status).toBe(204);
    const row = db.prepare('SELECT last_seen_at FROM nextore_sessions WHERE sid = ?')
      .get(session.sid) as { last_seen_at: number };
    expect(row.last_seen_at).toBe(clock);
    expect(bootstrap).not.toHaveBeenCalled();
  });

  it('requires a session for the activity endpoint', async () => {
    await listen(buildApp());

    const response = await nativeFetch(baseUrl + '/auth/activity', {
      method: 'POST',
      headers: { origin: config.designerBaseUrl },
    });

    expect(response.status).toBe(401);
    const body = (await response.json()) as { error?: { code?: unknown } };
    expect(body.error?.code).toBe('SESSION_REQUIRED');
  });

  it('rejects an idle session from the activity endpoint without touching it', async () => {
    const session = signIn();
    db.prepare('UPDATE nextore_sessions SET last_seen_at = ? WHERE sid = ?')
      .run(clock - (8 * 60 * 60 * 1000 + 1000), session.sid);
    await listen(buildApp());

    const response = await nativeFetch(baseUrl + '/auth/activity', {
      method: 'POST',
      headers: { cookie: sessionCookie(session.sid), origin: config.designerBaseUrl },
    });

    expect(response.status).toBe(401);
    expect(store.find(session.sid)).toBeNull();
  });

  it('counts a state-changing request as activity but not a read', async () => {
    const session = signIn();
    await listen(buildApp());
    const before = db.prepare('SELECT last_seen_at FROM nextore_sessions WHERE sid = ?')
      .get(session.sid) as { last_seen_at: number };

    clock += 61 * 1000;
    await nativeFetch(baseUrl + '/api/probe', {
      headers: { cookie: sessionCookie(session.sid) },
    });
    const afterRead = db.prepare('SELECT last_seen_at FROM nextore_sessions WHERE sid = ?')
      .get(session.sid) as { last_seen_at: number };
    expect(afterRead.last_seen_at).toBe(before.last_seen_at);

    clock += 61 * 1000;
    await nativeFetch(baseUrl + '/api/probe', {
      method: 'POST',
      headers: { cookie: sessionCookie(session.sid), origin: config.designerBaseUrl },
    });
    const afterWrite = db.prepare('SELECT last_seen_at FROM nextore_sessions WHERE sid = ?')
      .get(session.sid) as { last_seen_at: number };
    expect(afterWrite.last_seen_at).toBe(clock);
  });

  it('lets a long-lived run stream record business activity', () => {
    const session = signIn();
    const idleStartedAt = clock - 2 * 60 * 1000;
    db.prepare('UPDATE nextore_sessions SET last_seen_at = ? WHERE sid = ?')
      .run(idleStartedAt, session.sid);
    const auth = createNextoreAuth({
      config,
      client: client(),
      store,
      secrets: () => secrets,
      now: () => clock,
    });

    auth.touchActivity(session.sid);

    const row = db.prepare('SELECT last_seen_at FROM nextore_sessions WHERE sid = ?')
      .get(session.sid) as { last_seen_at: number };
    expect(row.last_seen_at).toBe(clock);
  });

  it('revalidates a write long before the read window closes', async () => {
    const session = signIn();
    db.prepare('UPDATE nextore_sessions SET last_validated_at = ? WHERE sid = ?')
      .run(clock - 2 * 60 * 1000, session.sid);
    const bootstrap = vi.fn(async () => ({ member: rightsMember }));
    await listen(buildApp(client({ bootstrap })));

    const read = await nativeFetch(baseUrl + '/api/probe', {
      headers: { cookie: sessionCookie(session.sid) },
    });
    expect(read.status).toBe(200);
    expect(bootstrap).not.toHaveBeenCalled();

    const write = await nativeFetch(baseUrl + '/api/probe', {
      method: 'POST',
      headers: { cookie: sessionCookie(session.sid), origin: config.designerBaseUrl },
    });
    expect(write.status).toBe(200);
    expect(bootstrap).toHaveBeenCalledTimes(1);
  });
});

describe('NexTore session renewal window', () => {
  function newSession() {
    return store.create({
      memberId: member.id,
      member: {
        ...member,
        rights: { access: true, createProject: true, admin: false, manageMcp: false },
      },
      accessToken: 'access-1',
      refreshToken: 'refresh-1',
      tokenExpiresAt: clock + 60 * 60 * 1000,
    });
  }

  async function readMe(sid: string): Promise<{
    status: number;
    body: { freshSession?: unknown; reauthDue?: unknown };
  }> {
    const response = await nativeFetch(baseUrl + '/auth/me', {
      headers: { cookie: sessionCookie(sid) },
    });
    const body = (await response.json()) as { freshSession?: unknown; reauthDue?: unknown };
    return { status: response.status, body };
  }

  it('does not expose a periodic re-authentication flag', async () => {
    const session = newSession();
    await listen(buildApp());

    const result = await readMe(session.sid);

    expect(result.status).toBe(200);
    expect(result.body.reauthDue).toBeUndefined();
    expect(result.body.freshSession).toBe(true);
  });

  it('keeps a session past the old one-hour boundary alive', async () => {
    const session = newSession();
    db.prepare('UPDATE nextore_sessions SET created_at = ? WHERE sid = ?')
      .run(clock - 61 * 60 * 1000, session.sid);
    await listen(buildApp());

    const result = await readMe(session.sid);

    expect(result.status).toBe(200);
    expect(result.body.reauthDue).toBeUndefined();
  });
});
describe('signed internal requests', () => {
  it('admits a signed host-config call and keeps unsigned or unrelated paths out', async () => {
    const app = express();
    const auth = createNextoreAuth({
      config,
      client: client(),
      store,
      secrets: () => secrets,
      now: () => clock,
      allowRequest: (req) => isNextoreInternalSignedRequest(req),
    });
    app.use('/api', auth.gate);
    app.get('/api/nextore/internal/agent-provider', (_req, res) => {
      res.json({ ok: true });
    });
    app.get('/api/probe', (_req, res) => {
      res.json({ ok: true });
    });
    await listen(app);

    const signed = await fetch(baseUrl + '/api/nextore/internal/agent-provider', {
      headers: { 'x-nxd-signature': 'v1=deadbeef' },
    });
    expect(signed.status).toBe(200);

    // Without the header the request stays on the normal browser path: it is
    // either origin-rejected or unauthenticated, never served.
    const unsigned = await fetch(baseUrl + '/api/nextore/internal/agent-provider');
    expect([401, 403]).toContain(unsigned.status);

    // The bypass is scoped to the internal prefix, not to any signed request.
    const elsewhere = await fetch(baseUrl + '/api/probe', {
      headers: { 'x-nxd-signature': 'v1=deadbeef' },
    });
    expect([401, 403]).toContain(elsewhere.status);
  });
});
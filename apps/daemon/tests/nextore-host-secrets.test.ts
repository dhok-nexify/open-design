import { createHmac } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { afterEach, describe, expect, it } from 'vitest';

import { readAppConfig } from '../src/app-config.js';
import { registerNextoreHostConfigRoutes } from '../src/nextore/host-config/routes.js';

const SEED = 'seed-event-secret';
const dirs: string[] = [];
const servers: http.Server[] = [];

interface Harness {
  base: string;
  dir: string;
  applied: Array<Record<string, string>>;
}

async function start(): Promise<Harness> {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'od-host-secrets-'));
  dirs.push(dir);
  const applied: Array<Record<string, string>> = [];
  let current = SEED;
  let notification = 'seed-notification-secret';
  const app = express();
  registerNextoreHostConfigRoutes(app, {
    secrets: () => [current],
    dataDir: dir,
    notificationSecret: () => notification,
    applySecrets: (next) => {
      applied.push({ ...next } as Record<string, string>);
      if (typeof next.eventSecret === 'string') current = next.eventSecret || SEED;
      if (typeof next.notificationSecret === 'string') notification = next.notificationSecret;
    },
  });
  const server = http.createServer(app);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('no port');
  return { base: 'http://127.0.0.1:' + address.port, dir, applied };
}

afterEach(() => {
  for (const server of servers.splice(0)) server.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function headers(raw: string, secret = SEED) {
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = createHmac('sha256', secret)
    .update(String(timestamp), 'utf8')
    .update('.', 'utf8')
    .update(raw, 'utf8')
    .digest('hex');
  return {
    'content-type': 'application/json',
    'x-nxd-timestamp': String(timestamp),
    'x-nxd-signature': 'v1=' + signature,
  };
}

async function put(base: string, pathname: string, body: Record<string, unknown>, secret = SEED) {
  const raw = JSON.stringify(body);
  const response = await fetch(base + pathname, { method: 'PUT', headers: headers(raw, secret), body: raw });
  return { status: response.status, body: await response.json() as Record<string, unknown> };
}

describe('daemon-owned HMAC secrets', () => {
  it('persists a pushed notification secret and answers the equality probe', async () => {
    const harness = await start();
    const pushed = 'b'.repeat(64);
    const result = await put(harness.base, '/api/nextore/internal/notification-secret', { secret: pushed });

    expect(result.status).toBe(200);
    expect(result.body.configured).toBe(true);
    expect((await readAppConfig(harness.dir)).notificationSecret).toBe(pushed);
    expect(harness.applied).toContainEqual({ notificationSecret: pushed });

    const nonce = 'nonce-1';
    const digest = createHmac('sha256', pushed).update(nonce, 'utf8').digest('hex');
    const raw = JSON.stringify({ nonce, digest });
    const probe = await fetch(harness.base + '/api/nextore/internal/notification-secret-check', {
      method: 'POST',
      headers: headers(raw),
      body: raw,
    });
    expect(await probe.json()).toEqual({ ok: true, state: 'consistent' });
  });

  it('keeps an explicit clear so it outranks the install seed', async () => {
    const harness = await start();
    const result = await put(harness.base, '/api/nextore/internal/notification-secret', { secret: '' });

    expect(result.status).toBe(200);
    expect(result.body.configured).toBe(false);
    const config = await readAppConfig(harness.dir);
    expect(config.notificationSecret).toBeNull();
    expect(harness.applied).toContainEqual({ notificationSecret: '' });
  });

  it('rejects unsigned, malformed, and keyless rotations', async () => {
    const harness = await start();
    const raw = JSON.stringify({ secret: 'c'.repeat(64) });
    const unsigned = await fetch(harness.base + '/api/nextore/internal/notification-secret', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: raw,
    });
    expect(unsigned.status).toBe(401);

    expect((await put(harness.base, '/api/nextore/internal/notification-secret', { secret: 'has space inside' })).status)
      .toBe(400);
    expect((await put(harness.base, '/api/nextore/internal/notification-secret', {})).status).toBe(400);
  });

  it('adopts an event secret rotation for the next request', async () => {
    const harness = await start();
    const rotated = 'd'.repeat(64);
    const result = await put(harness.base, '/api/nextore/internal/event-secret', { secret: rotated });

    expect(result.status).toBe(200);
    expect((await readAppConfig(harness.dir)).eventSecret).toBe(rotated);
    expect(harness.applied).toContainEqual({ eventSecret: rotated, eventSecretPrevious: '' });

    const stale = await put(harness.base, '/api/nextore/internal/notification-secret', { secret: 'e'.repeat(64) }, SEED);
    expect(stale.status).toBe(401);

    const fresh = await put(harness.base, '/api/nextore/internal/notification-secret', { secret: 'e'.repeat(64) }, rotated);
    expect(fresh.status).toBe(200);
  });
});
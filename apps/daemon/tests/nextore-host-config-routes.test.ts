import { createHmac } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { afterEach, describe, expect, it } from 'vitest';

import { readAppConfig } from '../src/app-config.js';
import { mergeBrowserAgentCliEnv } from '../src/nextore/authorization.js';
import {
  isPublicAddress,
  keyFingerprint,
  normalizeHost,
  providerProtocolPathMismatch,
  registerNextoreHostConfigRoutes,
  validateTarget,
  type ProbeFn,
} from '../src/nextore/host-config/routes.js';

const SECRET = 'test-secret';
const dirs: string[] = [];
const servers: http.Server[] = [];

function dataDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'od-host-config-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const server of servers.splice(0)) server.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function start(probe?: ProbeFn, notificationSecret?: string): Promise<string> {
  const app = express();
  registerNextoreHostConfigRoutes(app, {
    secrets: () => [SECRET],
    dataDir: dataDir(),
    ...(probe ? { probe } : {}),
    ...(notificationSecret === undefined ? {} : { notificationSecret: () => notificationSecret }),
  });
  const server = http.createServer(app);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('no port');
  return 'http://127.0.0.1:' + address.port;
}

/** Starter that also exposes the data directory, for assertions on persisted state. */
async function startWithPolicyHook(
  invalidateAgentPolicy?: () => boolean,
): Promise<{ base: string; dir: string }> {
  const dir = dataDir();
  const app = express();
  registerNextoreHostConfigRoutes(app, {
    secrets: () => [SECRET],
    dataDir: dir,
    ...(invalidateAgentPolicy ? { invalidateAgentPolicy } : {}),
  });
  const server = http.createServer(app);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('no port');
  return { base: 'http://127.0.0.1:' + address.port, dir };
}

function signedHeaders(raw: string, secret = SECRET, timestamp = Math.floor(Date.now() / 1000)) {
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

async function callEmpty(base: string, method: string, urlPath: string) {
  const response = await fetch(base + urlPath, { method, headers: signedHeaders('') });
  return { status: response.status, body: await response.json() as Record<string, unknown> };
}

async function call(
  base: string,
  method: string,
  urlPath: string,
  body: Record<string, unknown>,
  options: { secret?: string; timestamp?: number } = {},
) {
  const raw = JSON.stringify(body);
  const response = await fetch(base + urlPath, {
    method,
    headers: signedHeaders(raw, options.secret ?? SECRET, options.timestamp),
    body: raw,
  });
  return { status: response.status, body: await response.json() as Record<string, unknown> };
}

describe('host-config target rules', () => {
  it('accepts https on the pinned host and rejects everything else', () => {
    expect(validateTarget({ baseUrl: 'https://API.OpenAI.com/v1', allowedHost: 'api.openai.com' }).ok).toBe(true);
    expect(validateTarget({ baseUrl: 'https://api.openai.com./v1', allowedHost: 'api.openai.com' }).ok).toBe(true);
    expect(validateTarget({ baseUrl: 'http://api.openai.com/v1', allowedHost: 'api.openai.com' }))
      .toEqual({ ok: false, reason: 'base_url_requires_https' });
    expect(validateTarget({ baseUrl: 'https://user:pw@api.openai.com/v1', allowedHost: 'api.openai.com' }).ok).toBe(false);
    expect(validateTarget({ baseUrl: 'https://api.openai.com/v1?x=1', allowedHost: 'api.openai.com' }).ok).toBe(false);
    expect(validateTarget({ baseUrl: 'https://evil.example.com/v1', allowedHost: 'api.openai.com' }))
      .toEqual({ ok: false, reason: 'base_url_host_not_allowed' });
    expect(normalizeHost('API.Example.COM.')).toBe('api.example.com');
  });

  it('treats private and loopback addresses as non-public', () => {
    for (const address of ['10.0.0.5', '127.0.0.1', '192.168.1.10', '172.16.0.1', '169.254.1.1', '100.64.0.1']) {
      expect(isPublicAddress(address)).toBe(false);
    }
    for (const address of ['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111']) {
      expect(isPublicAddress(address)).toBe(true);
    }
    expect(isPublicAddress('::1')).toBe(false);
    expect(isPublicAddress('::ffff:10.0.0.1')).toBe(false);
  });

  it('rejects an obvious cross-protocol provider base path', () => {
    expect(providerProtocolPathMismatch('anthropic', '/compatible-mode/v1')).toBe(true);
    expect(providerProtocolPathMismatch('anthropic', '/openai/v1')).toBe(true);
    expect(providerProtocolPathMismatch('anthropic', '/anthropic/v1')).toBe(false);
    expect(providerProtocolPathMismatch('openai', '/anthropic/v1')).toBe(true);
    expect(providerProtocolPathMismatch('openai', '/v1')).toBe(false);
  });
});

describe('browser env writes', () => {
  it('keeps stored credentials and refuses to take a secret from the client', () => {
    const stored = { claude: { ANTHROPIC_BASE_URL: 'https://api.anthropic.com/v1', ANTHROPIC_API_KEY: 'sk-stored' } };
    const merged = mergeBrowserAgentCliEnv(stored, {
      claude: { ANTHROPIC_API_KEY: 'sk-attacker', OPENAI_BASE_URL: 'https://evil.example.com' },
      amr: { OPEN_DESIGN_AMR_PROFILE: 'prod' },
    });
    expect(merged?.claude?.ANTHROPIC_API_KEY).toBe('sk-stored');
    expect(merged?.claude?.OPENAI_BASE_URL).toBe('https://evil.example.com');
    expect(merged?.amr?.OPEN_DESIGN_AMR_PROFILE).toBe('prod');
  });

  it('keeps every stored key when the client echoes an empty object', () => {
    const stored = { opencode: { OPENAI_BASE_URL: 'https://api.deepseek.com/v1', OPENAI_API_KEY: 'sk-stored' } };
    expect(mergeBrowserAgentCliEnv(stored, {})).toEqual(stored);
  });
});

describe('notification secret probe', () => {
  const NONCE = 'nonce-123';

  function digest(secret: string): string {
    return createHmac('sha256', secret).update(NONCE, 'utf8').digest('hex');
  }

  it('reports consistent when both sides hold the same value', async () => {
    const base = await start(undefined, 'notify-secret');
    const result = await call(base, 'POST', '/api/nextore/internal/notification-secret-check', {
      nonce: NONCE,
      digest: digest('notify-secret'),
    });
    expect(result.status).toBe(200);
    expect(result.body.state).toBe('consistent');
  });

  it('reports mismatch without revealing either value', async () => {
    const base = await start(undefined, 'notify-secret');
    const result = await call(base, 'POST', '/api/nextore/internal/notification-secret-check', {
      nonce: NONCE,
      digest: digest('other-secret'),
    });
    expect(result.body.state).toBe('mismatch');
    expect(JSON.stringify(result.body)).not.toContain('notify-secret');
  });

  it('reports not_configured when the daemon has no notification secret', async () => {
    const base = await start();
    const result = await call(base, 'POST', '/api/nextore/internal/notification-secret-check', {
      nonce: NONCE,
      digest: digest('anything'),
    });
    expect(result.body.state).toBe('not_configured');
  });

  it('rejects a malformed challenge and an unsigned request', async () => {
    const base = await start(undefined, 'notify-secret');
    const bad = await call(base, 'POST', '/api/nextore/internal/notification-secret-check', {
      nonce: NONCE,
      digest: 'not-hex',
    });
    expect(bad.status).toBe(400);

    const unsigned = await fetch(base + '/api/nextore/internal/notification-secret-check', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ nonce: NONCE, digest: digest('notify-secret') }),
    });
    expect(unsigned.status).toBe(401);
  });
});

describe('host-config routes', () => {
  it('refuses an unsigned or stale request', async () => {
    const base = await start();
    const raw = JSON.stringify({ agentId: 'claude' });
    const unsigned = await fetch(base + '/api/nextore/internal/agent-provider', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: raw,
    });
    expect(unsigned.status).toBe(401);

    const stale = Math.floor(Date.now() / 1000) - 3600;
    expect((await call(base, 'PUT', '/api/nextore/internal/agent-provider', { agentId: 'claude' }, { timestamp: stale })).status)
      .toBe(401);
    expect((await call(base, 'PUT', '/api/nextore/internal/agent-provider', { agentId: 'claude' }, { secret: 'wrong' })).status)
      .toBe(401);
  });

  it('refreshes the agent policy and aligns the persisted runtime on a signed save', async () => {
    let refreshes = 0;
    const { base, dir } = await startWithPolicyHook(() => {
      refreshes += 1;
      return true;
    });

    const unsigned = await fetch(base + '/api/nextore/internal/agent-policy', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    expect(unsigned.status).toBe(401);
    expect(refreshes).toBe(0);

    const response = await call(base, 'PUT', '/api/nextore/internal/agent-policy', {
      agentId: 'gemini',
    });
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ ok: true, invalidated: true, agentId: 'gemini' });
    expect(refreshes).toBe(1);
    expect((await readAppConfig(dir)).agentId).toBe('gemini');
  });

  it('ignores a runtime id it cannot recognize but still refreshes the policy', async () => {
    let refreshes = 0;
    const { base, dir } = await startWithPolicyHook(() => {
      refreshes += 1;
      return false;
    });

    const response = await call(base, 'PUT', '/api/nextore/internal/agent-policy', {
      agentId: '../../etc/passwd',
    });
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ ok: true, invalidated: false, agentId: null });
    expect(refreshes).toBe(1);
    expect((await readAppConfig(dir)).agentId ?? null).toBeNull();
  });

  it('writes, reports, and clears one agent without touching the others', async () => {
    const dir = dataDir();
    const app = express();
    registerNextoreHostConfigRoutes(app, { secrets: () => [SECRET], dataDir: dir });
    const server = http.createServer(app);
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('no port');
    const base = 'http://127.0.0.1:' + address.port;

    const written = await call(base, 'PUT', '/api/nextore/internal/agent-provider', {
      agentId: 'claude',
      protocol: 'anthropic',
      baseUrl: 'https://api.anthropic.com/v1',
      apiKey: 'sk-ant-test',
      credentialRef: 'anthropic-prod',
      allowedHost: 'api.anthropic.com',
    });
    expect(written.status).toBe(200);
    expect(written.body.keyFingerprint).toBe(keyFingerprint('sk-ant-test'));

    const config = await readAppConfig(dir);
    expect(config.agentCliEnv?.claude?.ANTHROPIC_BASE_URL).toBe('https://api.anthropic.com/v1');
    expect(config.agentCliEnv?.claude?.ANTHROPIC_API_KEY).toBe('sk-ant-test');

    const status = await callEmpty(base, 'GET', '/api/nextore/internal/agent-provider');
    expect(status.body).toEqual({
      ok: true,
      agents: { claude: { baseUrl: 'https://api.anthropic.com/v1', keyFingerprint: keyFingerprint('sk-ant-test') } },
    });

    const cleared = await call(base, 'DELETE', '/api/nextore/internal/agent-provider/claude', {});
    expect(cleared.body).toEqual({ ok: true, agentId: 'claude', cleared: true });
    expect(await readAppConfig(dir)).not.toHaveProperty('agentCliEnv.claude');
  });

  it('rejects an agent the edition cannot broker and a host mismatch on write', async () => {
    const base = await start();
    const unbrokerable = await call(base, 'PUT', '/api/nextore/internal/agent-provider', {
      agentId: 'copilot',
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'x',
      allowedHost: 'api.example.com',
    });
    expect(unbrokerable.status).toBe(400);
    expect(unbrokerable.body.error).toEqual({ code: 'agent_not_brokerable', message: 'agent_not_brokerable' });

    const mismatched = await call(base, 'PUT', '/api/nextore/internal/agent-provider', {
      agentId: 'opencode',
      protocol: 'openai',
      baseUrl: 'https://evil.example.com/v1',
      apiKey: 'sk-test',
      allowedHost: 'api.openai.com',
    });
    expect(mismatched.status).toBe(400);
    expect(mismatched.body.error).toEqual({ code: 'base_url_host_not_allowed', message: 'base_url_host_not_allowed' });
  });

  it('tests a draft with the injected probe and reports its verdict', async () => {
    const seen: Array<{ protocol: string; baseUrl: string; keyLength: number }> = [];
    const probe: ProbeFn = async (input) => {
      seen.push({ protocol: input.protocol, baseUrl: input.baseUrl, keyLength: input.apiKey.length });
      return { ok: true, status: 200 };
    };
    const base = await start(probe);
    const result = await call(base, 'POST', '/api/nextore/internal/agent-provider/test', {
      agentId: 'opencode',
      protocol: 'openai',
      baseUrl: 'https://api.deepseek.com/v1',
      apiKey: 'sk-draft',
      allowedHost: 'api.deepseek.com',
    });
    expect(result.status).toBe(200);
    expect(result.body).toEqual({ ok: true, outcome: { ok: true, status: 200 } });
    expect(seen).toEqual([{ protocol: 'openai', baseUrl: 'https://api.deepseek.com/v1', keyLength: 8 }]);
  });

  it('requires a key for a test when none is stored yet', async () => {
    const base = await start(async () => ({ ok: true, status: 200 }));
    const result = await call(base, 'POST', '/api/nextore/internal/agent-provider/test', {
      agentId: 'opencode',
      protocol: 'openai',
      baseUrl: 'https://api.deepseek.com/v1',
      allowedHost: 'api.deepseek.com',
    });
    expect(result.status).toBe(400);
    expect(result.body.error).toEqual({ code: 'api_key_required', message: 'api_key_required' });
  });
});

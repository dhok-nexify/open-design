/** @module nextore/host-config/routes */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';
import type { Express, Request, Response } from 'express';
import express from 'express';

import { readAppConfig, writeAppConfig } from '../../app-config.js';
import { removeNextoreDshExternalProvider } from '../models/profile-platform-bridge.js';

/**
 * Installation-level provider projection for the external (BYOK) source.
 *
 * The Designer settings page never holds a provider key: it holds a credential
 * reference and asks the module server to write the resolved pair here. This
 * endpoint is the only writer, so the rules below are enforced once:
 *
 * - the caller is the NexTore module, proved with an HMAC over the raw body;
 * - only the agents this edition can broker are accepted;
 * - the base URL must be https, carry no credentials or query, and resolve to
 *   the exact host the credential is pinned to;
 * - the target must be a public address, so a typo cannot turn the model
 *   proxy into an internal port scanner.
 *
 * Reads are deliberately narrow: the base URL and a key fingerprint, never the
 * key itself. Nothing in this file logs request bodies.
 */

export interface NextoreHostConfigRouteDeps {
  /** Shared secret(s); the previous value stays valid during rotation. */
  secrets: () => string[];
  dataDir: string;
  /**
   * Drops the cached agent policy so the next read reflects a declaration the
   * administrator just saved. Returns whether there was a cache to drop.
   */
  invalidateAgentPolicy?: () => boolean;
  /**
   * The daemon's copy of the notification secret. It is never returned to a
   * caller; the equality probe and the outbound signer are its only readers.
   */
  notificationSecret?: () => string;
  /**
   * Applies a secret the module pushed. The route persists it first; this hook
   * updates the live signers so a rotation takes effect without a restart.
   */
  applySecrets?: (next: {
    eventSecret?: string;
    eventSecretPrevious?: string;
    notificationSecret?: string;
  }) => void;
  /** Injected for tests so no socket is opened. */
  probe?: ProbeFn;
}

export type HostConfigProtocol = 'anthropic' | 'openai';

interface AgentEnvSpec {
  protocol: HostConfigProtocol;
  baseUrlKey: string;
  authKey: string;
}

/**
 * The agents whose provider is described by one base URL plus one credential.
 *
 * Profile-backed runtimes (pi, DeepSeek Harness) read their provider from their
 * own configuration file, so the daemon writes that file for the run. The
 * value still arrives here as the installation's single OpenAI-compatible
 * channel, which keeps one administrator action serving every runtime that can
 * speak it.
 */
const AGENT_ENV: ReadonlyMap<string, AgentEnvSpec> = new Map([
  ['claude', { protocol: 'anthropic', baseUrlKey: 'ANTHROPIC_BASE_URL', authKey: 'ANTHROPIC_API_KEY' }],
  ['opencode', { protocol: 'openai', baseUrlKey: 'OPENAI_BASE_URL', authKey: 'OPENAI_API_KEY' }],
  ['byok-opencode', { protocol: 'openai', baseUrlKey: 'OPENAI_BASE_URL', authKey: 'OPENAI_API_KEY' }],
  ['codex', { protocol: 'openai', baseUrlKey: 'OPENAI_BASE_URL', authKey: 'CODEX_API_KEY' }],
  ['pi', { protocol: 'openai', baseUrlKey: 'OPENAI_BASE_URL', authKey: 'OPENAI_API_KEY' }],
  ['deepseek-harness', { protocol: 'openai', baseUrlKey: 'OPENAI_BASE_URL', authKey: 'OPENAI_API_KEY' }],
]);

const CLOCK_SKEW_SECONDS = 300;
const PROBE_TIMEOUT_MS = 10_000;

export type ProbeOutcome =
  | { ok: true; status: number }
  | { ok: false; status: number; reason: 'credential_rejected' | 'upstream_error' }
  | { ok: false; status: 0; reason: 'unreachable' | 'blocked_target' | 'protocol_mismatch' };

export type ProbeFn = (input: {
  protocol: HostConfigProtocol;
  baseUrl: string;
  apiKey: string;
}) => Promise<ProbeOutcome>;

/**
 * The module signs `timestamp.body` and sends `X-NXD-Timestamp` /
 * `X-NXD-Signature: v1=<hex>`; this verifier matches that contract exactly.
 */

/** Lower-case, strip a trailing dot, and normalise IDN labels to punycode. */
export function normalizeHost(raw: string): string {
  const host = (raw ?? '').trim().toLowerCase().replace(/\.+$/u, '');
  if (!host) return '';
  try {
    return new URL('https://' + host).hostname.replace(/\.+$/u, '');
  } catch {
    return '';
  }
}

export function isPublicAddress(address: string): boolean {
  if (isIP(address) === 4) {
    const parts = address.split('.').map(Number);
    const a = parts[0] ?? -1;
    const b = parts[1] ?? -1;
    if (a === 10 || a === 127 || a === 0) return false;
    if (a === 169 && b === 254) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && b === 168) return false;
    if (a === 100 && b >= 64 && b <= 127) return false;
    return true;
  }
  if (isIP(address) === 6) {
    const lower = address.toLowerCase();
    if (lower === '::1' || lower === '::') return false;
    if (lower.startsWith('fe80:') || lower.startsWith('fc') || lower.startsWith('fd')) return false;
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/u.exec(lower);
    if (mapped) return isPublicAddress(mapped[1] as string);
    return true;
  }
  return false;
}

/** https, no userinfo/query/fragment, and a host that matches the pinned one. */
export function validateTarget(input: {
  baseUrl: unknown;
  allowedHost: unknown;
}): { ok: true; url: URL } | { ok: false; reason: string } {
  if (typeof input.baseUrl !== 'string' || !input.baseUrl.trim()) {
    return { ok: false, reason: 'base_url_required' };
  }
  let url: URL;
  try {
    url = new URL(input.baseUrl.trim());
  } catch {
    return { ok: false, reason: 'base_url_invalid' };
  }
  if (url.protocol !== 'https:') return { ok: false, reason: 'base_url_requires_https' };
  if (url.username || url.password) return { ok: false, reason: 'base_url_has_userinfo' };
  if (url.search || url.hash) return { ok: false, reason: 'base_url_has_query_or_fragment' };
  const pinned = normalizeHost(typeof input.allowedHost === 'string' ? input.allowedHost : '');
  if (!pinned) return { ok: false, reason: 'allowed_host_required' };
  if (normalizeHost(url.hostname) !== pinned) {
    return { ok: false, reason: 'base_url_host_not_allowed' };
  }
  return { ok: true, url };
}

export function keyFingerprint(apiKey: string): string {
  return createHmac('sha256', 'od-provider-ref').update(apiKey, 'utf8').digest('hex').slice(0, 12);
}

function signatureFor(secret: string, timestamp: string, rawBody: Buffer): string {
  return createHmac('sha256', secret)
    .update(timestamp, 'utf8')
    .update('.', 'utf8')
    .update(rawBody)
    .digest('hex');
}

interface SignatureHeaders {
  timestamp?: string | undefined;
  signature?: string | undefined;
}

function verifySignature(
  secrets: readonly string[],
  headers: SignatureHeaders,
  rawBody: Buffer,
): boolean {
  const timestamp = headers.timestamp?.trim() ?? '';
  const provided = (headers.signature ?? '').trim().replace(/^v1=/u, '').replace(/^sha256=/u, '');
  if (!timestamp || !provided) return false;
  const seconds = Number(timestamp);
  if (!Number.isFinite(seconds)) return false;
  if (Math.abs(Date.now() / 1000 - seconds) > CLOCK_SKEW_SECONDS) return false;
  const providedBytes = Buffer.from(provided, 'hex');
  if (providedBytes.length !== 32) return false;
  return secrets.some((secret) => {
    if (!secret) return false;
    const expected = Buffer.from(signatureFor(secret, timestamp, rawBody), 'hex');
    return expected.length === providedBytes.length && timingSafeEqual(expected, providedBytes);
  });
}

async function resolvePublicAddress(hostname: string): Promise<string | null> {
  const { lookup } = await import('node:dns/promises');
  try {
    const results = await lookup(hostname, { all: true, verbatim: true });
    for (const entry of results) {
      if (!isPublicAddress(entry.address)) return null;
    }
    return results[0]?.address ?? null;
  } catch {
    return null;
  }
}

/**
 * One request, no redirects, to the exact address we validated.
 *
 * `host` is the resolved IP so a second DNS answer cannot move the request, and
 * `servername` keeps TLS verification against the pinned host name.
 */
export const probeProvider: ProbeFn = async ({ protocol, baseUrl, apiKey }) => {
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    return { ok: false, status: 0, reason: 'blocked_target' };
  }
  // The two wire protocols share a /models surface, so a reachable OpenAI
  // compatible gateway answered "ok" for an Anthropic Messages channel. The
  // path is the cheap, deterministic signal available before a model is
  // chosen; reject the obvious cross-protocol prefixes instead of reporting a
  // false positive.
  if (providerProtocolPathMismatch(protocol, url.pathname)) {
    return { ok: false, status: 0, reason: 'protocol_mismatch' };
  }
  const address = await resolvePublicAddress(url.hostname);
  if (!address) return { ok: false, status: 0, reason: 'blocked_target' };
  const target = new URL(url.toString());
  target.pathname = target.pathname.replace(/\/+$/u, '') + '/models';

  const headers: Record<string, string> = { accept: 'application/json', host: url.host };
  if (protocol === 'anthropic') {
    headers['x-api-key'] = apiKey;
    headers['anthropic-version'] = '2023-06-01';
  } else {
    headers.authorization = 'Bearer ' + apiKey;
  }

  return new Promise<ProbeOutcome>((resolve) => {
    const req = httpsRequest(
      {
        protocol: 'https:',
        host: address,
        servername: url.hostname,
        port: url.port ? Number(url.port) : 443,
        path: target.pathname + target.search,
        method: 'GET',
        headers,
        timeout: PROBE_TIMEOUT_MS,
      },
      (res) => {
        const status = res.statusCode ?? 0;
        res.resume();
        if (status === 401 || status === 403) {
          resolve({ ok: false, status, reason: 'credential_rejected' });
          return;
        }
        if (status >= 200 && status < 400) {
          resolve({ ok: true, status });
          return;
        }
        resolve({ ok: false, status, reason: 'upstream_error' });
      },
    );
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', () => resolve({ ok: false, status: 0, reason: 'unreachable' }));
    req.end();
  });
};

/** Reject the obvious cross-protocol base paths before probing /models. */
export function providerProtocolPathMismatch(protocol: string, pathname: string): boolean {
  if (protocol === 'anthropic') {
    return /(?:^|\/)(?:compatible-mode|openai)(?:\/|$)/iu.test(pathname);
  }
  return /(?:^|\/)anthropic(?:\/|$)/iu.test(pathname);
}

function sendError(res: Response, status: number, code: string): void {
  res.status(status).json({ error: { code, message: code } });
}

function readBody(raw: Buffer): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(raw.toString('utf8') || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : null;
  } catch {
    return null;
  }
}

type ParsedTarget = { ok: true; value: { agentId: string; apiKey: string; credentialRef: string; spec: AgentEnvSpec; url: URL } }
  | { ok: false; reason: string };

function parseTarget(body: Record<string, unknown>, options: { apiKeyOptional?: boolean } = {}): ParsedTarget {
  const agentId = typeof body.agentId === 'string' ? body.agentId.trim() : '';
  const spec = AGENT_ENV.get(agentId);
  if (!spec) return { ok: false, reason: 'agent_not_brokerable' };
  if (typeof body.protocol === 'string' && body.protocol !== spec.protocol) {
    return { ok: false, reason: 'protocol_mismatch' };
  }
  const validated = validateTarget({ baseUrl: body.baseUrl, allowedHost: body.allowedHost });
  if (!validated.ok) return { ok: false, reason: validated.reason };
  const apiKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : '';
  if (!apiKey && !options.apiKeyOptional) return { ok: false, reason: 'api_key_required' };
  return {
    ok: true,
    value: {
      agentId,
      apiKey,
      credentialRef: typeof body.credentialRef === 'string' ? body.credentialRef.trim() : '',
      spec,
      url: validated.url,
    },
  };
}

export function registerNextoreHostConfigRoutes(
  app: Express,
  deps: NextoreHostConfigRouteDeps,
): void {
  const probe = deps.probe ?? probeProvider;
  const rawJson = express.raw({ type: 'application/json', limit: '64kb' });

  const guard = (handler: (req: Request, res: Response, body: Record<string, unknown>) => Promise<void>) =>
    async (req: Request, res: Response) => {
      const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      const ok = verifySignature(
        deps.secrets(),
        {
          timestamp: req.get('x-nxd-timestamp') ?? req.get('x-od-timestamp') ?? undefined,
          signature: req.get('x-nxd-signature') ?? req.get('x-od-signature') ?? undefined,
        },
        raw,
      );
      if (!ok) {
        sendError(res, 401, 'signature_invalid');
        return;
      }
      const body = readBody(raw);
      if (!body) {
        sendError(res, 400, 'body_invalid');
        return;
      }
      try {
        await handler(req, res, body);
      } catch (error) {
        console.error('[nextore-host-config] handler failed:', error instanceof Error ? error.message : error);
        if (!res.headersSent) sendError(res, 500, 'host_config_failed');
      }
    };

  app.get('/api/nextore/internal/agent-provider', rawJson, guard(async (_req, res) => {
    const config = await readAppConfig(deps.dataDir);
    const agents: Record<string, { baseUrl: string; keyFingerprint: string }> = {};
    for (const [agentId, spec] of AGENT_ENV) {
      const env = config.agentCliEnv?.[agentId];
      const baseUrl = (env?.[spec.baseUrlKey] ?? '').trim();
      const apiKey = (env?.[spec.authKey] ?? '').trim();
      if (!baseUrl || !apiKey) continue;
      agents[agentId] = { baseUrl, keyFingerprint: keyFingerprint(apiKey) };
    }
    res.json({ ok: true, agents });
  }));

  /**
   * The administrator saves the Agent page, and the daemon must not keep
   * serving the previous runtime until the cache window ends: the very next
   * run after "save" is the one an operator uses to check the change.
   *
   * The body may carry the runtime the page now shows as active. Persisting it
   * keeps the daemon's stored `agentId` aligned with the policy, because
   * upstream surfaces still read that field to name the runtime. An id this
   * route cannot recognize is ignored: the policy read that follows is the
   * authority and rewrites the field on its own.
   */
  app.put('/api/nextore/internal/agent-policy', rawJson, guard(async (_req, res, body) => {
    const requested = typeof body.agentId === 'string' ? body.agentId.trim() : '';
    let persisted: string | null = null;
    if (requested && /^[a-z0-9][a-z0-9._-]{0,63}$/u.test(requested)) {
      const config = await readAppConfig(deps.dataDir);
      if (config.agentId !== requested) {
        await writeAppConfig(deps.dataDir, { agentId: requested });
      }
      persisted = requested;
    }
    const invalidated = deps.invalidateAgentPolicy?.() ?? false;
    res.json({ ok: true, invalidated, agentId: persisted });
  }));

  app.put('/api/nextore/internal/agent-provider', rawJson, guard(async (_req, res, body) => {
    const target = parseTarget(body);
    if (!target.ok) {
      sendError(res, 400, target.reason);
      return;
    }
    const config = await readAppConfig(deps.dataDir);
    const agentEnv = { ...(config.agentCliEnv?.[target.value.agentId] ?? {}) };
    agentEnv[target.value.spec.baseUrlKey] = target.value.url.toString().replace(/\/+$/u, '');
    agentEnv[target.value.spec.authKey] = target.value.apiKey;
    await writeAppConfig(deps.dataDir, {
      agentCliEnv: { ...(config.agentCliEnv ?? {}), [target.value.agentId]: agentEnv },
    });
    res.json({
      ok: true,
      agentId: target.value.agentId,
      baseUrl: agentEnv[target.value.spec.baseUrlKey],
      keyFingerprint: keyFingerprint(target.value.apiKey),
      credentialRef: target.value.credentialRef,
    });
  }));

  app.delete('/api/nextore/internal/agent-provider/:agentId', rawJson, guard(async (req, res) => {
    const agentId = String(req.params.agentId ?? '');
    const spec = AGENT_ENV.get(agentId);
    if (!spec) {
      sendError(res, 400, 'agent_not_brokerable');
      return;
    }
    const config = await readAppConfig(deps.dataDir);
    const agentEnv = { ...(config.agentCliEnv?.[agentId] ?? {}) };
    delete agentEnv[spec.baseUrlKey];
    delete agentEnv[spec.authKey];
    const nextEnv = { ...(config.agentCliEnv ?? {}) };
    if (Object.keys(agentEnv).length > 0) nextEnv[agentId] = agentEnv;
    else delete nextEnv[agentId];
    await writeAppConfig(deps.dataDir, { agentCliEnv: nextEnv });
    // The Harness keeps a provider entry the daemon wrote for this channel; it
    // can no longer authenticate, so remove the Designer-owned key rather than
    // leave a dead entry behind. Best-effort: a profile that cannot be read
    // must not fail the clear.
    if (agentId === 'deepseek-harness') {
      const configuredHome = (config.agentCliEnv?.[agentId]?.DSH_HOME ?? '').trim();
      await removeNextoreDshExternalProvider({ DSH_HOME: configuredHome }).catch(() => {});
    }
    res.json({ ok: true, agentId, cleared: true });
  }));

  app.post('/api/nextore/internal/agent-provider/test', rawJson, guard(async (_req, res, body) => {
    const target = parseTarget(body, { apiKeyOptional: true });
    if (!target.ok) {
      sendError(res, 400, target.reason);
      return;
    }
    let apiKey = target.value.apiKey;
    if (!apiKey) {
      const config = await readAppConfig(deps.dataDir);
      apiKey = (config.agentCliEnv?.[target.value.agentId]?.[target.value.spec.authKey] ?? '').trim();
    }
    if (!apiKey) {
      sendError(res, 400, 'api_key_required');
      return;
    }
    const outcome = await probe({
      protocol: target.value.spec.protocol,
      baseUrl: target.value.url.toString().replace(/\/+$/u, ''),
      apiKey,
    });
    res.status(200).json({ ok: outcome.ok, outcome });
  }));

  /**
   * Proves both sides hold the same notification secret without either one
   * sending it. The module submits HMAC(its secret, nonce) and the daemon answers
   * whether that equals HMAC(its own secret, nonce), so only a single bit crosses
   * the wire and the value never leaves its owner.
   */
  app.post('/api/nextore/internal/notification-secret-check', rawJson, guard(async (_req, res, body) => {
    const nonce = typeof body.nonce === 'string' ? body.nonce.trim() : '';
    const digest = typeof body.digest === 'string' ? body.digest.trim().toLowerCase() : '';
    if (!nonce || nonce.length > 128 || !/^[0-9a-f]{64}$/u.test(digest)) {
      sendError(res, 400, 'challenge_invalid');
      return;
    }
    const secret = (deps.notificationSecret?.() ?? '').trim();
    if (!secret) {
      res.json({ ok: true, state: 'not_configured' });
      return;
    }
    const expected = createHmac('sha256', secret).update(nonce, 'utf8').digest();
    const provided = Buffer.from(digest, 'hex');
    res.json({
      ok: true,
      state: provided.length === expected.length && timingSafeEqual(provided, expected)
        ? 'consistent'
        : 'mismatch',
    });
  }));

  /**
   * Rotation endpoints for the two shared HMAC secrets.
   *
   * The module Settings page owns both values after pairing: it pushes the new
   * value here over the channel the event secret already authenticates, and the
   * daemon persists it in app-config so a restart keeps the rotated value. That
   * removes the "edit designer.env and reinstall" step from a rotation.
   */
  app.put('/api/nextore/internal/event-secret', rawJson, guard(async (_req, res, body) => {
    if (!Object.prototype.hasOwnProperty.call(body, 'secret')) {
      sendError(res, 400, 'secret_required');
      return;
    }
    const secret = readSecret(body.secret);
    const previous = readSecret(body.previous);
    if (!secret.ok || !previous.ok) {
      sendError(res, 400, 'secret_invalid');
      return;
    }
    await writeAppConfig(deps.dataDir, {
      eventSecret: secret.value.length > 0 ? secret.value : null,
      eventSecretPrevious: previous.value.length > 0 ? previous.value : null,
    });
    deps.applySecrets?.({
      eventSecret: secret.value,
      eventSecretPrevious: previous.value,
    });
    res.json({ ok: true, configured: secret.value.length > 0 });
  }));

  app.put('/api/nextore/internal/notification-secret', rawJson, guard(async (_req, res, body) => {
    if (!Object.prototype.hasOwnProperty.call(body, 'secret')) {
      sendError(res, 400, 'secret_required');
      return;
    }
    const secret = readSecret(body.secret);
    if (!secret.ok) {
      sendError(res, 400, 'secret_invalid');
      return;
    }
    await writeAppConfig(deps.dataDir, {
      notificationSecret: secret.value.length > 0 ? secret.value : null,
    });
    deps.applySecrets?.({ notificationSecret: secret.value });
    res.json({ ok: true, configured: secret.value.length > 0 });
  }));
}

/**
 * A missing or empty value means "clear"; anything else must be a single-line
 * printable secret, because both sides feed it to HMAC as UTF-8 bytes.
 */
function readSecret(value: unknown): { ok: true; value: string } | { ok: false } {
  if (value === undefined || value === null || value === '') return { ok: true, value: '' };
  if (typeof value !== 'string') return { ok: false };
  const trimmed = value.trim();
  if (!trimmed) return { ok: true, value: '' };
  return /^[\x21-\x7e]{8,512}$/u.test(trimmed) ? { ok: true, value: trimmed } : { ok: false };
}

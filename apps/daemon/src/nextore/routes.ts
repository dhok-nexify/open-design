import { existsSync } from 'node:fs';
import type { Express, RequestHandler, Response } from 'express';
import {
  NEXTORE_TIERS,
  type NextoreModelOption,
  type NextoreModelSourceOption,
  type NextoreModelsResponse,
  type NextoreSelfTestCheck,
  type NextoreSelfTestResponse,
  type NextoreTier,
  type NextoreTierModelsResponse,
} from '@open-design/contracts';
import {
  NEXTORE_MODULE_CONTRACT_VERSION,
  NextoreClientError,
  type NextoreClient,
} from './client.js';
import { createBrandingCache, type BrandingCache } from './branding-cache.js';
import { resolveChromiumExecutable } from './artifacts/snapshot-renderer.js';
import { registerBrandingSource } from './branding-state.js';
import { readableModelOptions } from './models/model-options.js';
import { nextoreExternalAgentEnv } from './models/resolve-run-provider.js';
import { agentCliEnvForAgent, readAppConfig } from '../app-config.js';
import { detectAgent } from '../runtimes/detection.js';
import { getAgentDef } from '../runtimes/registry.js';
import { AGENT_DEFS } from '../runtimes/registry.js';
import { nextoreRuntimeRows } from './agents/catalogue.js';
import { nextoreSessionIsAdmin } from './authorization.js';
import { nextoreExternalSupport } from './agents/capabilities.js';
import {
  DEFAULT_NEXTORE_AGENT_ID,
  nextoreProtocolRefusal,
  type NextoreAgentProtocol,
} from './agents/policy.js';
import { nextoreAgentPolicy } from './agents/policy-runtime.js';

export interface RegisterNextoreRoutesDeps {
  client: NextoreClient;
  brandingCache?: BrandingCache;
  /** Daemon data root, for the administrator's per-agent provider settings. */
  dataDir: string;
}

function failedCheck(error: unknown): NextoreSelfTestCheck {
  if (error instanceof NextoreClientError) {
    return {
      status: 'unavailable',
      // The upstream code is what an operator acts on (for example
      // designer_access_required). The raw module sentence can carry
      // internals, and this endpoint is reachable anonymously.
      code: error.upstreamCode ?? error.code,
      ...(error.statusCode === undefined ? {} : { statusCode: error.statusCode }),
    };
  }
  return { status: 'unavailable', code: 'nextore_request_failed' };
}

export function nextoreHealthMetadata(
  edition: 'upstream' | 'nextore',
  version: unknown,
  oauthClientId?: string,
) {
  if (edition !== 'nextore') return {};
  return {
    edition,
    compat: {
      module: '>=1.0 <2',
    },
    // ND-R11-04: the module settings row and this environment value are two places that must
    // agree, and a silent divergence is invisible because sign-in keeps working either way.
    // Publishing the value the host actually signs in with makes the comparison one HTTP call;
    // a client id is public - it already appears in the authorize URL.
    ...(oauthClientId ? { oauthClientId } : {}),
    version,
  };
}

interface SelfTestSessionView {
  accessToken?: string;
}

type SelfTestSessionLookup = 'ok' | 'signed_out' | 'unavailable';

/**
 * The platform surface for one agent protocol.
 *
 * Presets remain useful even when the concrete catalog is temporarily
 * unreachable, so a catalog failure downgrades to Fast/Expert instead of
 * taking the whole picker down. A protocol the daemon cannot broker gets an
 * empty, explicitly-unavailable source.
 */
async function platformModelSource(
  client: NextoreClient,
  accessToken: string,
  protocol: NextoreAgentProtocol | null,
  endpoints: ReadonlyMap<NextoreAgentProtocol, string>,
  allowed: boolean,
): Promise<NextoreModelSourceOption> {
  if (!allowed) {
    return { source: 'platform', available: false, reason: 'source_not_enabled', models: [] };
  }
  if (!protocol) {
    return { source: 'platform', available: false, reason: 'protocol_unsupported', models: [] };
  }
  const refusal = nextoreProtocolRefusal(protocol, endpoints);
  if (refusal) {
    return { source: 'platform', available: false, reason: refusal, models: [] };
  }

  const presets: NextoreModelOption[] = [
    {
      modelKey: 'fast',
      name: 'Fast',
      source: 'preset',
      providerSource: 'platform',
      capabilities: [],
      available: true,
    },
    {
      modelKey: 'expert',
      name: 'Expert',
      source: 'preset',
      providerSource: 'platform',
      capabilities: [],
      available: true,
    },
  ];

  let reason: string | undefined;
  let models = presets;
  if (!client.readableModels) {
    reason = 'catalog_unavailable';
  } else {
    try {
      const upstream = await client.readableModels<{
        data?: Array<{ id?: string | number; name?: string; owned_by?: string }>;
      }>(accessToken);
      models = [
        ...presets,
        ...readableModelOptions(upstream.data).map((model) => ({
          ...model,
          providerSource: 'platform' as const,
          available: true,
        })),
      ];
    } catch {
      reason = 'catalog_unavailable';
    }
  }

  return {
    source: 'platform',
    available: true,
    ...(reason ? { reason } : {}),
    models,
  };
}

function externalAvailability(
  agentId: string,
  env: Record<string, string>,
  detected: Awaited<ReturnType<typeof detectAgent>>,
): { available: boolean; reason?: string } {
  if (!detected.available) return { available: false, reason: 'agent_unavailable' };
  // Same table the run path uses, so the picker can never offer a binding the
  // run would refuse.
  return nextoreExternalSupport(agentId, env);
}

/** The agent's own model list, bound to the administrator's provider. */
function externalModelSource(
  agentId: string,
  env: Record<string, string>,
  detected: Awaited<ReturnType<typeof detectAgent>>,
  allowed: boolean,
): NextoreModelSourceOption {
  const availability = allowed
    ? externalAvailability(agentId, env, detected)
    : { available: false, reason: 'source_not_enabled' };
  return {
    source: 'external',
    ...availability,
    models: (detected.models ?? []).map((model) => ({
      modelKey: model.id,
      name: model.label || model.id,
      source: 'external' as const,
      providerSource: 'external' as const,
      capabilities: [],
      available: availability.available,
      ...(availability.reason ? { unavailableReason: availability.reason } : {}),
    })),
  };
}

function pendingSessionCheck(): NextoreSelfTestCheck {
  return {
    status: 'pending_session',
    code: 'session_required',
    message: 'Sign in through NexTore to check authentication and models.',
  };
}

function unavailableSessionCheck(): NextoreSelfTestCheck {
  return {
    status: 'unavailable',
    code: 'session_unavailable',
    message: 'NexTore could not confirm the session; try again shortly.',
  };
}

function readSession(res: Response): SelfTestSessionView | null {
  const session = (res.locals as { nextoreSession?: SelfTestSessionView }).nextoreSession;
  if (!session || typeof session.accessToken !== 'string' || !session.accessToken.trim()) {
    return null;
  }
  return session;
}

function readLookup(res: Response): SelfTestSessionLookup | undefined {
  const value = (res.locals as { nextoreSessionLookup?: unknown }).nextoreSessionLookup;
  return value === 'ok' || value === 'signed_out' || value === 'unavailable' ? value : undefined;
}

/**
 * Health plus the contract manifest. A reachable module that speaks an older or
 * newer wire contract is a half-deployed pair: every cross-repo feature would
 * fail on a field the other side does not send, so the self-test fails here
 * instead of letting the next QA round find it in a feature log.
 */
async function probeModule(client: NextoreClient): Promise<NextoreSelfTestCheck> {
  try {
    await client.health();
  } catch (error) {
    return failedCheck(error);
  }
  try {
    const contract = await client.contract();
    if (contract && contract.contractVersion === NEXTORE_MODULE_CONTRACT_VERSION) {
      return { status: 'ok' };
    }
    return {
      status: 'unavailable',
      code: 'module_contract_mismatch',
      message: 'The module contract version does not match this Designer build.',
    };
  } catch (error) {
    if (error instanceof NextoreClientError && error.statusCode === 404) {
      return {
        status: 'unavailable',
        code: 'module_contract_missing',
        message: 'The module does not publish a contract manifest; update the module.',
      };
    }
    return failedCheck(error);
  }
}

/**
 * A resolved session is already proof: the gate rejected expired credentials,
 * renewed them when due, revalidated the member on schedule, and dropped
 * revoked rows before this handler ran. Calling bootstrap again would repeat
 * work without proving anything the gate did not.
 */
function authenticationCheck(res: Response): NextoreSelfTestCheck {
  if (readSession(res)) return { status: 'ok' };
  if (readLookup(res) === 'unavailable') return unavailableSessionCheck();
  return pendingSessionCheck();
}

async function probeTier(
  client: NextoreClient,
  accessToken: string,
  tier: NextoreTier,
): Promise<NextoreSelfTestCheck> {
  try {
    const body = await client.tierModels<NextoreTierModelsResponse>(accessToken, tier);
    if (!body || !Array.isArray(body.data)) {
      return { status: 'unavailable', code: 'nextore_response_invalid' };
    }
    if (body.data.length === 0) {
      return {
        status: 'unavailable',
        code: 'tier_not_configured',
        message: 'The ' + tier + ' model tier has no model configured.',
      };
    }
    return { status: 'ok' };
  } catch (error) {
    return failedCheck(error);
  }
}

/**
 * The models route proves what the run path needs before a run exists: the
 * session credential is accepted as an API key, DesignerAccess is granted,
 * and the tier resolves to a configured model. It deliberately does not send
 * a chat completion, so the probe spends no tokens and stays deterministic.
 */
async function probeLlm(
  client: NextoreClient,
  session: SelfTestSessionView | null,
  authentication: NextoreSelfTestCheck,
): Promise<NextoreSelfTestResponse['checks']['llm']> {
  const accessToken = session?.accessToken?.trim();
  if (!accessToken) {
    // A session the gate could not confirm never reached the probe; repeat
    // that reason instead of claiming no session exists.
    return authentication.status === 'unavailable' ? authentication : pendingSessionCheck();
  }

  const [fast, expert] = await Promise.all([
    probeTier(client, accessToken, 'fast'),
    probeTier(client, accessToken, 'expert'),
  ]);
  const tiers = { fast, expert };
  const failing = NEXTORE_TIERS.filter((tier) => tiers[tier].status !== 'ok');
  const firstTier = failing[0];
  if (!firstTier) return { status: 'ok', tiers };

  const first = tiers[firstTier];
  return {
    status: 'unavailable',
    ...(first.code === undefined ? {} : { code: first.code }),
    ...(first.statusCode === undefined ? {} : { statusCode: first.statusCode }),
    message: failing.length === 1
      ? 'The ' + firstTier + ' model tier is unavailable.'
      : 'Both model tiers are unavailable.',
    tiers,
  };
}

export function createNextoreSelfTestHandler(
  client: NextoreClient,
): RequestHandler {
  return async (_req, res: Response) => {
    const session = readSession(res);
    const authentication = authenticationCheck(res);

    const [module, branding, llm] = await Promise.all([
      probeModule(client),
      client.branding().then(
        () => ({ status: 'ok' }) as NextoreSelfTestCheck,
        (error: unknown) => failedCheck(error),
      ),
      probeLlm(client, session, authentication),
    ]);

    const checks: NextoreSelfTestResponse['checks'] = { module, branding, authentication, llm };
    const response: NextoreSelfTestResponse = {
      // Pending checks mean "not run", not "failed": only an executed probe
      // can turn the overall verdict false.
      ok: Object.values(checks).every((check) => check.status !== 'unavailable'),
      edition: 'nextore',
      checks,
    };

    res.setHeader('Cache-Control', 'no-store');
    res.json(response);
  };
}

export function registerNextoreRoutes(
  app: Express,
  deps: RegisterNextoreRoutesDeps,
): void {
  app.get('/api/nextore/self-test', createNextoreSelfTestHandler(deps.client));

  /**
   * Models the current user may select. Presets stay first; concrete entries
   * come from the platform catalog and never carry endpoint or key material.
   */
  app.get('/api/designer/models', async (_req, res) => {
    const session = res.locals as {
      nextoreSession?: { accessToken?: string; member?: { id?: number } };
    };
    const accessToken = session.nextoreSession?.accessToken?.trim();
    if (!accessToken) {
      res.status(401).json({ error: 'SESSION_REQUIRED' });
      return;
    }

    const requestedAgentId = typeof _req.query.agentId === 'string'
      ? _req.query.agentId.trim()
      : '';
    const appConfig = await readAppConfig(deps.dataDir);
    const agentId = requestedAgentId
      || (typeof appConfig.agentId === 'string' && appConfig.agentId.trim())
      || DEFAULT_NEXTORE_AGENT_ID;
    const policy = await nextoreAgentPolicy(accessToken);
    if (!policy.enabled.has(agentId)) {
      res.status(403).json({ error: 'agent_not_enabled', agentId });
      return;
    }
    const def = getAgentDef(agentId);
    if (!def) {
      res.status(404).json({ error: 'agent_not_found', agentId });
      return;
    }

    const protocol = policy.protocols.get(agentId) ?? null;
    const allowedSources = policy.sources.get(agentId) ?? new Set(['platform'] as const);
    const agentEnv = nextoreExternalAgentEnv(
      agentId,
      agentCliEnvForAgent(appConfig.agentCliEnv, agentId),
    );
    const detected = await detectAgent(def, agentEnv);
    const platform = await platformModelSource(
      deps.client,
      accessToken,
      protocol,
      policy.endpoints,
      allowedSources.has('platform'),
    );
    const external = externalModelSource(
      agentId,
      agentEnv,
      detected,
      allowedSources.has('external'),
    );
    const sources: NextoreModelSourceOption[] = [platform, external];
    const response: NextoreModelsResponse = {
      agentId,
      sources,
      // Older clients and `od` keep receiving a flat list of usable entries.
      models: sources.filter((source) => source.available).flatMap((source) => source.models),
    };
    res.setHeader('Cache-Control', 'no-store');
    res.json(response);
  });

  /**
   * The administrator's runtime inventory: every upstream CLI with its grant,
   * its brokerable sources, and why it is currently unusable.
   *
   * Members get the filtered `/api/agents`; this is the other question - what
   * exists and what has been allowed - so it is admin-only, and the client
   * treats a refusal as "this block does not exist" rather than a permission
   * prompt. No subprocess is spawned: installed state comes from the probe the
   * page already runs.
   */
  app.get('/api/designer/runtimes', async (_req, res) => {
    const session = (res.locals as {
      nextoreSession?: { accessToken?: string; rights?: { admin?: unknown } };
    }).nextoreSession;
    const accessToken = session?.accessToken?.trim();
    if (!accessToken) {
      res.status(401).json({ error: 'SESSION_REQUIRED' });
      return;
    }
    if (!nextoreSessionIsAdmin(session)) {
      res.status(403).json({ error: 'ADMIN_REQUIRED' });
      return;
    }

    const appConfig = await readAppConfig(deps.dataDir);
    const policy = await nextoreAgentPolicy(accessToken);
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      defaultAgentId: DEFAULT_NEXTORE_AGENT_ID,
      rows: nextoreRuntimeRows(
        AGENT_DEFS,
        policy,
        (agentId) => nextoreExternalAgentEnv(
          agentId,
          agentCliEnvForAgent(appConfig.agentCliEnv, agentId),
        ),
      ),
    });
  });

  /**
   * Renderer diagnostics: which Chromium the daemon would run, and whether the
   * deb-first resolver is deployed. Exists because a stale daemon build and a
   * snap-only PATH look identical from the outside ("chromium exited 46").
   */
  app.get('/api/nextore/renderer', (req, res) => {
    const session = (res.locals as { nextoreSession?: { memberId?: unknown } }).nextoreSession;
    if (typeof session?.memberId !== 'number') {
      res.status(401).json({ error: 'SESSION_REQUIRED' });
      return;
    }
    const candidates = [
      '/usr/bin/google-chrome-stable',
      '/opt/google/chrome/chrome',
      '/usr/bin/google-chrome',
      '/usr/bin/chromium',
      '/snap/bin/chromium',
    ];
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      resolver: 'deb-first-v2',
      resolved: resolveChromiumExecutable(),
      configured: process.env.OD_CHROMIUM_PATH?.trim() || null,
      noSandbox: process.env.OD_CHROMIUM_NO_SANDBOX === '1',
      candidates: Object.fromEntries(candidates.map((path) => [path, existsSync(path)])),
      pathChromium: process.env.PATH?.split(':').some((dir) => dir === '/snap/bin') ?? false,
    });
  });

  // Public, cached brand payload for the Designer shell (DESIGN §12.1). The module endpoint is
  // already anonymous; the daemon caches it so every boot does not round-trip to NexTore.
  const brandingCache = deps.brandingCache ?? createBrandingCache(deps.client);
  // Prompt composition reads the same cache, so a renamed installation reaches
  // agent-facing text on the same one-minute refresh as the shell (DESIGN §12.1).
  registerBrandingSource(brandingCache);
  app.get('/api/branding', async (req, res: Response) => {
    const snapshot = await brandingCache.get();
    if (!snapshot) {
      res.status(503).json({ error: 'branding_unavailable' });
      return;
    }

    const etag = 'W/"' + snapshot.value.version + '"';
    // Revalidate instead of trusting a browser cache: the body is
    // tiny and an unchanged brand still costs only a 304, while a saved brand
    // change shows up on the next page load rather than minutes later.
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('ETag', etag);
    if (snapshot.stale) res.setHeader('X-Branding-Stale', '1');

    const ifNoneMatch = req.headers['if-none-match'];
    if (typeof ifNoneMatch === 'string' && ifNoneMatch.split(',').some((value) => value.trim() === etag)) {
      res.status(304).end();
      return;
    }

    res.json(snapshot.value);
  });
}

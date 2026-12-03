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
import { readableModelOptions, tierResolvedModelName } from './models/model-options.js';
import { listExternalProviderModels } from './models/external-models.js';
import { nextoreExternalAgentEnv } from './models/resolve-run-provider.js';
import { agentCliEnvForAgent, readAppConfig } from '../app-config.js';
import { detectAgent } from '../runtimes/detection.js';
import { detectAgents } from '../runtimes/detection.js';
import { getAgentDef } from '../runtimes/registry.js';
import { AGENT_DEFS } from '../runtimes/registry.js';
import { nextoreRuntimeRows } from './agents/catalogue.js';
import { nextoreRuntimeProbeFrom } from './agents/catalogue.js';
import {
  nextoreInstallJob,
  startNextoreRuntimeInstall,
} from './agents/install.js';
import { nextoreSessionIsAdmin } from './authorization.js';
import {
  describeNextoreWorkspaceAccess,
  readNextorePreferences,
  writeNextoreMemberPreference,
  writeNextoreWorkspacePreference,
} from './preferences.js';
import { isProfileBackedAgent, nextoreExternalSupport } from './agents/capabilities.js';
import {
  NEXTORE_EXTERNAL_PROFILE_PROVIDER_ID,
  isNextorePlatformProviderId,
  nextoreRuntimeBringsOwnProvider,
} from './agents/profile-backed.js';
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
  agentId?: string | null,
): Promise<NextoreModelSourceOption> {
  if (!allowed) {
    return { source: 'platform', available: false, reason: 'source_not_enabled', models: [] };
  }
  // pi / DeepSeek Harness are bridged by a run-scoped provider file, so an
  // ACP declaration no longer means "platform unavailable" for them.
  const profileBacked = Boolean(agentId && nextoreRuntimeBringsOwnProvider(agentId));
  if (!protocol && !profileBacked) {
    return { source: 'platform', available: false, reason: 'protocol_unsupported', models: [] };
  }
  const refusal = profileBacked || !protocol
    ? null
    : nextoreProtocolRefusal(protocol, endpoints);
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

  // A tier is a promise about a model. Resolve it once here so the picker can
  // say which model "Fast" actually runs instead of leaving the member to
  // guess. A failed probe only costs the label; the tier stays selectable.
  await Promise.all(
    (['fast', 'expert'] as const).map(async (tier) => {
      if (!client.tierModels) return;
      try {
        const body = await client.tierModels<{
          // `id` is the tier alias; `name` is the model behind it, when the
          // module could read the catalog.
          data?: Array<{ id?: string | number; name?: string }>;
        }>(accessToken, tier);
        const first = Array.isArray(body?.data) ? body.data[0] : undefined;
        const detail = tierResolvedModelName(first, tier);
        if (!detail) return;
        const preset = presets.find((entry) => entry.modelKey === tier);
        if (preset) preset.detail = detail;
      } catch {
        // Leave the tier unlabelled rather than failing the whole catalog.
      }
    }),
  );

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
  // A profile-backed runtime's own listing can contain providers the daemon
  // wrote for a run. They are not selectable entries: the platform bridge hides
  // its ids behind the platform source, and the channel's entries are added
  // below with their own prefix. The Harness additionally rejects a bare
  // `default`, which pi accepts as its own default.
  const visibleModels = nextoreRuntimeBringsOwnProvider(agentId)
    ? (detected.models ?? []).filter((model) => {
        const id = typeof model.id === 'string' ? model.id : '';
        if (agentId === 'deepseek-harness' && !id.includes('/')) return false;
        if (id.startsWith(NEXTORE_EXTERNAL_PROFILE_PROVIDER_ID + '/')) return false;
        const provider = id.split('/')[0] ?? '';
        return !isNextorePlatformProviderId(provider);
      })
    : (detected.models ?? []);
  return {
    source: 'external',
    ...availability,
    models: visibleModels.map((model) => ({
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
      agentId,
    );
    const external = externalModelSource(
      agentId,
      agentEnv,
      detected,
      allowedSources.has('external'),
    );
    // A gateway runtime reads one URL plus one key, so the provider - not the
    // CLI - owns the model list. Ask it directly: the CLI's own detection only
    // reports a `default` placeholder in this configuration, and the BYOK run
    // path rejects that because there is no model id to send upstream.
    const gatewayProtocol = protocol === 'anthropic-messages'
      ? ('anthropic' as const)
      : protocol === 'openai-chat'
        ? ('openai' as const)
        : null;
    if (external.available && gatewayProtocol) {
      const listed = await listExternalProviderModels({
        agentId,
        protocol: gatewayProtocol,
        baseUrl: (gatewayProtocol === 'anthropic'
          ? agentEnv.ANTHROPIC_BASE_URL
          : agentEnv.OPENAI_BASE_URL) ?? '',
        apiKey: (gatewayProtocol === 'anthropic'
          ? agentEnv.ANTHROPIC_API_KEY
          : agentEnv.OPENAI_API_KEY) ?? '',
      });
      if (listed.length > 0) {
        external.models = listed.map((model) => ({
          modelKey: model.modelKey,
          name: model.name,
          source: 'external' as const,
          providerSource: 'external' as const,
          capabilities: [],
          available: true,
        }));
      } else {
        const usable = external.models.filter(
          (model) => model.modelKey.toLowerCase() !== 'default',
        );
        external.models = usable;
        if (usable.length === 0) {
          external.available = false;
          external.reason = 'models_unavailable';
        }
      }
    }

    // pi and DeepSeek Harness carry their own protocol, but the run-scoped
    // bridge points them at the same OpenAI-compatible channel the gateway
    // runtimes use. Offer those models beside the runtime's own entries: the
    // prefixed key is what tells the run path to write the bridge, while an
    // unprefixed `provider/model` keeps running through the host profile.
    if (
      external.available
      && isProfileBackedAgent(agentId)
      && agentEnv.OPENAI_BASE_URL
      && agentEnv.OPENAI_API_KEY
    ) {
      const listed = await listExternalProviderModels({
        agentId,
        protocol: 'openai',
        baseUrl: agentEnv.OPENAI_BASE_URL,
        apiKey: agentEnv.OPENAI_API_KEY,
      });
      if (listed.length > 0) {
        const known = new Set(external.models.map((model) => model.modelKey));
        const additions: NextoreModelOption[] = listed
          .map((model) => ({
            modelKey: NEXTORE_EXTERNAL_PROFILE_PROVIDER_ID + '/' + model.modelKey,
            // The runtime can also list a model with the same upstream name from
            // its own profile, and only this one is authenticated by the
            // administrator's channel. Say which is which.
            name: model.name + '（通道）',
            source: 'external' as const,
            providerSource: 'external' as const,
            capabilities: [],
            available: true,
          }))
          .filter((model) => !known.has(model.modelKey));
        // Channel models lead: they are the ones the platform can authenticate.
        external.models = [...additions, ...external.models];
      }
    }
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
   * The runtime inventory is an administrator surface: it names software that
   * members may not run. The daemon is the authority, so a refusal is the
   * answer rather than a client-side guess.
   */
  const requireRuntimeAdmin = (res: Response): string | null => {
    const session = (res.locals as {
      nextoreSession?: { accessToken?: string; rights?: { admin?: unknown } };
    }).nextoreSession;
    const accessToken = session?.accessToken?.trim();
    if (!accessToken) {
      res.status(401).json({ error: 'SESSION_REQUIRED' });
      return null;
    }
    if (!nextoreSessionIsAdmin(session)) {
      res.status(403).json({ error: 'ADMIN_REQUIRED' });
      return null;
    }
    return accessToken;
  };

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
    const accessToken = requireRuntimeAdmin(res);
    if (!accessToken) return;
    const appConfig = await readAppConfig(deps.dataDir);
    const policy = await nextoreAgentPolicy(accessToken);
    // Installed state costs a subprocess per CLI, so it is opt-in: the page
    // loads instantly and an administrator asks for the inventory when they
    // actually need to decide about a specific binary.
    const shouldProbe = _req.query.probe === '1' || _req.query.probe === 'true';
    let probed: Map<string, { installed: boolean; version: string | null }> | undefined;
    if (shouldProbe) {
      const detected = await detectAgents(
        (appConfig.agentCliEnv ?? {}) as Record<string, Record<string, string>>,
      ).catch(() => []);
      probed = new Map(detected.map((agent) => [agent.id, nextoreRuntimeProbeFrom(agent)]));
    }
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      defaultAgentId: DEFAULT_NEXTORE_AGENT_ID,
      probed: probed !== undefined,
      rows: nextoreRuntimeRows(
        AGENT_DEFS,
        policy,
        (agentId) => nextoreExternalAgentEnv(
          agentId,
          agentCliEnvForAgent(appConfig.agentCliEnv, agentId),
        ),
        probed,
      ),
    });
  });

  /**
   * Install a runtime the administrator pinned in the module allowlist.
   *
   * The request carries an agent id and nothing else: the package and version
   * come from policy, so no caller can name software. The install runs in the
   * background because a package download held open across an HTTP timeout is
   * a coin flip, and the job is pollable.
   */
  app.post('/api/designer/runtimes/:agentId/install', async (req, res) => {
    const accessToken = requireRuntimeAdmin(res);
    if (!accessToken) return;
    const agentId = typeof req.params.agentId === 'string' ? req.params.agentId.trim() : '';
    const def = agentId ? getAgentDef(agentId) : null;
    if (!def) {
      res.status(404).json({ error: 'agent_not_found', agentId });
      return;
    }
    const policy = await nextoreAgentPolicy(accessToken);
    const packageSpec = policy.installables.get(agentId);
    if (!packageSpec) {
      res.status(409).json({
        error: 'agent_not_installable',
        message: 'No pinned package is allowed for this runtime. Add it on the NexTore Designer settings Agent tab.',
      });
      return;
    }
    const job = startNextoreRuntimeInstall({
      dataDir: deps.dataDir,
      agentId,
      packageSpec,
      binName: def.bin,
    });
    res.status(202).json({ job });
  });

  app.get('/api/designer/runtimes/install/:jobId', (req, res) => {
    if (!requireRuntimeAdmin(res)) return;
    const id = typeof req.params.jobId === 'string' ? req.params.jobId.trim() : '';
    const job = id ? nextoreInstallJob(id) : null;
    if (!job) {
      res.status(404).json({ error: 'install_job_not_found' });
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    res.json({ job });
  });

  /**
   * The caller's execution defaults: their own, and the team default of one
   * workspace when the caller asked about one.
   */
  app.get('/api/nextore/preferences', async (req, res) => {
    const session = (res.locals as {
      nextoreSession?: { accessToken?: string; member?: { id?: number } };
    }).nextoreSession;
    const accessToken = session?.accessToken?.trim();
    const memberId = session?.member?.id;
    if (!accessToken || typeof memberId !== 'number') {
      res.status(401).json({ error: 'SESSION_REQUIRED' });
      return;
    }
    const workspaceId = Number(req.query.workspaceId);
    const askedWorkspace = Number.isInteger(workspaceId) && workspaceId > 0 ? workspaceId : null;
    const result = await readNextorePreferences(deps.dataDir, memberId, askedWorkspace);
    // The page needs to know whether a team default even exists here and who
    // may write it. That is the platform answer, not a browser inference.
    const access = askedWorkspace === null
      ? null
      : await describeNextoreWorkspaceAccess(deps.client, accessToken, askedWorkspace);
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ...result,
      workspaceId: askedWorkspace,
      canManageWorkspace: access?.canManage === true,
      workspaceIsTeam: access?.team === true,
    });
  });

  /**
   * Save an execution default.
   *
   * A member may always write their own. The team default is a different kind
   * of object: it changes what every member of that workspace starts with, so
   * NexTore is asked whether this caller manages that workspace before the
   * write is accepted.
   */
  app.put('/api/nextore/preferences', async (req, res) => {
    const session = (res.locals as {
      nextoreSession?: { accessToken?: string; member?: { id?: number } };
    }).nextoreSession;
    const accessToken = session?.accessToken?.trim();
    const memberId = session?.member?.id;
    if (!accessToken || typeof memberId !== 'number') {
      res.status(401).json({ error: 'SESSION_REQUIRED' });
      return;
    }

    const scope = req.body?.scope;
    const preference = req.body?.preference ?? null;
    if (scope === 'personal') {
      await writeNextoreMemberPreference(deps.dataDir, memberId, preference);
      res.json({ ok: true, scope });
      return;
    }
    if (scope === 'workspace') {
      const workspaceId = Number(req.body?.workspaceId);
      if (!Number.isInteger(workspaceId) || workspaceId <= 0) {
        res.status(400).json({ error: 'workspaceId_required' });
        return;
      }
      const access = await describeNextoreWorkspaceAccess(deps.client, accessToken, workspaceId);
      if (!access?.team) {
        res.status(400).json({
          error: 'workspace_not_team',
          message: 'A personal workspace has no team default; save the member default instead.',
        });
        return;
      }
      if (!access.canManage) {
        res.status(403).json({
          error: 'workspace_manage_required',
          message: 'Only a manager of this workspace can set its default runtime and model.',
        });
        return;
      }
      await writeNextoreWorkspacePreference(deps.dataDir, workspaceId, preference);
      res.json({ ok: true, scope, workspaceId });
      return;
    }
    res.status(400).json({ error: 'scope_invalid' });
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

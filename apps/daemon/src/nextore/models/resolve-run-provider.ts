import {
  isNextoreModelSource,
  isNextoreTier,
  isValidNextoreModelKeyForSource,
  type ByokChatProviderConfig,
  type NextoreModelSource,
  type NextoreTier,
} from '@open-design/contracts';

import type { NextoreSession } from '../auth/session-store.js';
import type { NextoreConfig } from '../config.js';
import { BYOK_OPENCODE_AGENT_ID } from '../../runtimes/byok-opencode.js';
import {
  nextoreExternalProvider,
  nextoreExternalSupport,
} from '../agents/capabilities.js';
import {
  isNextoreExternalProfileModel,
  nextoreExternalProfileSelection,
  nextoreProfilePlatformSelection,
  nextoreRuntimeBringsOwnProvider,
} from '../agents/profile-backed.js';
import type { NextoreAgentProtocol } from '../agents/policy.js';

/**
 * The provider a NexTore edition run must use (NXD-D13, P12).
 *
 * The client only names a model from the platform catalog (`fast`, `expert` or
 * `model:<treeObjectId>`). The daemon resolves that name to a module endpoint
 * and the signed-in session supplies the credential. A client can never supply
 * an arbitrary base URL, API key or upstream model string.
 */
export interface NextoreRunProviderInput {
  config: NextoreConfig;
  session: Pick<NextoreSession, 'accessToken'> | null | undefined;
  /**
   * Runtime that will be spawned; external credentials are agent-specific.
   * Omitted means the built-in platform runtime (legacy callers).
   */
  agentId?: string;
  /** Protocol the administrator declared for that runtime, if any. */
  protocol?: NextoreAgentProtocol | null;
  /** Credential source for this run; omitted means `platform`. */
  source?: NextoreModelSource | null | undefined;
  tier: unknown;
  modelKey?: string | null;
  /**
   * Administrator-configured environment for this agent. Read from the daemon
   * app config by the caller, never from the browser.
   */
  agentEnv?: Record<string, string>;
}

export type NextoreRunProviderFailureCode =
  | 'TIER_INVALID'
  | 'MODEL_KEY_INVALID'
  | 'MODEL_SOURCE_INVALID'
  | 'SESSION_REQUIRED'
  | 'EXTERNAL_PROVIDER_REQUIRED'
  | 'AGENT_MODEL_SOURCE_UNSUPPORTED'
  | 'PROFILE_MODEL_NOT_IN_CHANNEL';

export type NextoreRunProvider =
  | {
      ok: true;
      source: NextoreModelSource;
      tier: NextoreTier;
      model: string;
      modelKey: string;
      /**
       * Run-scoped provider. External Claude/DSH runs return an empty provider
       * because their credentials live in the agent environment; callers must
       * treat an empty `apiKey` as "no run-scoped provider".
       */
      byokProvider: ByokChatProviderConfig;
    }
  | {
      ok: false;
      status: 400 | 401;
      code: NextoreRunProviderFailureCode;
      message: string;
    };

/** Path the module exposes for a tier (NXD-N08). */
export function nextoreTierBaseUrl(baseUrl: string, tier: NextoreTier): string {
  return baseUrl.replace(/\/+$/, '') + '/api/designer/llm/' + tier + '/v1';
}

/**
 * Installation-level external provider values for one agent.
 *
 * The administrator may set these in the daemon environment (systemd, container
 * env, install.env) or in the daemon app config. Per-agent app config wins;
 * process environment is the zero-UI default and is never read from a browser.
 */
export function nextoreExternalAgentEnv(
  agentId: string,
  configured: Record<string, string> = {},
  processEnv: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const pick = (...keys: string[]): string => {
    for (const key of keys) {
      const fromConfig = configured[key];
      if (typeof fromConfig === 'string' && fromConfig.trim()) return fromConfig.trim();
    }
    for (const key of keys) {
      const fromProcess = processEnv[key];
      if (typeof fromProcess === 'string' && fromProcess.trim()) return fromProcess.trim();
    }
    return '';
  };

  if (agentId === 'claude') {
    return {
      ANTHROPIC_BASE_URL: pick('ANTHROPIC_BASE_URL', 'NEXTORE_CLAUDE_BASE_URL'),
      ANTHROPIC_API_KEY: pick('ANTHROPIC_API_KEY', 'NEXTORE_CLAUDE_API_KEY'),
      ANTHROPIC_AUTH_TOKEN: pick('ANTHROPIC_AUTH_TOKEN', 'NEXTORE_CLAUDE_AUTH_TOKEN'),
    };
  }
  if (agentId === BYOK_OPENCODE_AGENT_ID) {
    return {
      OPENAI_BASE_URL: pick('OPENAI_BASE_URL', 'OPENAI_API_BASE', 'NEXTORE_OPENCODE_BASE_URL'),
      OPENAI_API_KEY: pick('OPENAI_API_KEY', 'NEXTORE_OPENCODE_API_KEY'),
    };
  }
  // pi and DeepSeek Harness read a provider file, not the environment, so the
  // run-scoped bridge needs the pair here before it can write that file.
  if (nextoreRuntimeBringsOwnProvider(agentId)) {
    return {
      OPENAI_BASE_URL: pick('OPENAI_BASE_URL', 'OPENAI_API_BASE'),
      OPENAI_API_KEY: pick('OPENAI_API_KEY'),
    };
  }
  return { ...configured };
}



export function resolveNextoreRunProvider(input: NextoreRunProviderInput): NextoreRunProvider {
  const agentId = input.agentId?.trim() || BYOK_OPENCODE_AGENT_ID;
  // A legacy caller that names no runtime is the built-in OpenAI-shaped one.
  const protocol = input.protocol === undefined ? 'openai-chat' : input.protocol;
  const source = input.source == null
    ? 'platform'
    : isNextoreModelSource(input.source)
      ? input.source
      : null;
  if (!source) {
    return {
      ok: false,
      status: 400,
      code: 'MODEL_SOURCE_INVALID',
      message: 'modelSource must be "platform" or "external".',
    };
  }
  if (source === 'external') return resolveExternalRunProvider(input, agentId);

  const requested = parseModelKey(input.modelKey);
  if (requested.invalid) {
    return {
      ok: false,
      status: 400,
      code: 'MODEL_KEY_INVALID',
      message: 'modelKey must be "fast", "expert" or "model:<treeObjectId>".',
    };
  }
  const tier = requested.tier ?? normalizeNextoreTier(input.tier as string | null | undefined);
  if (!tier) {
    return {
      ok: false,
      status: 400,
      code: 'TIER_INVALID',
      message: 'tier must be "fast" or "expert".',
    };
  }

  const accessToken = input.session?.accessToken?.trim();
  if (!accessToken) {
    return {
      ok: false,
      status: 401,
      code: 'SESSION_REQUIRED',
      message: 'A NexTore session is required to start a run.',
    };
  }

  const modelKey = requested.key ?? tier;
  const baseUrl = requested.modelId
    ? input.config.baseUrl.replace(/\/+$/, '') + '/api/designer/llm/models/' + requested.modelId + '/v1'
    : nextoreTierBaseUrl(input.config.baseUrl, tier);

  // Claude Code speaks Anthropic Messages and Gemini CLI speaks generateContent;
  // neither speaks OpenAI Chat. Both must reach the surface the module
  // publishes for their protocol, and both templates already address the model,
  // so the CLI does not need a platform catalog key in its model flag.
  const templated = protocol === 'anthropic-messages'
    || protocol === 'gemini-generate-content';

  // pi and DeepSeek Harness read their provider from their own configuration,
  // which the daemon writes for this run (see profile-platform-bridge). They
  // still address the same module endpoint; the provider-qualified model name
  // is what those CLIs need in order to pick the injected provider.
  const profileSelection = !templated && nextoreRuntimeBringsOwnProvider(agentId)
    ? nextoreProfilePlatformSelection(agentId, modelKey)
    : null;

  return {
    ok: true,
    source,
    tier,
    // An OpenAI-shaped runtime still needs a model string; use the catalog key
    // so diagnostics record what the user actually selected. Template-brokered
    // runtimes omit their model flag and let the gateway route from the path.
    model: templated
      ? 'default'
      : profileSelection
        ? profileSelection.model
        : modelKey,
    modelKey,
    byokProvider: templated
      ? {
          // The token is only a credential to the module surface, but the
          // protocol label still reaches run analytics and memory snapshots, so
          // it names the wire the runtime actually speaks.
          protocol: protocol === 'gemini-generate-content' ? 'google' : 'anthropic',
          apiKey: accessToken,
        }
      : {
          protocol: 'openai',
          apiKey: accessToken,
          baseUrl,
        },
  };
}

/**
 * Resolve an administrator-configured provider for one agent.
 *
 * External credentials never come from the request. The caller passes the
 * agent's stored environment, which keeps concurrent runs isolated: every
 * spawn receives its own child environment.
 */
function resolveExternalRunProvider(
  input: NextoreRunProviderInput,
  agentId: string,
): NextoreRunProvider {
  const modelKey = typeof input.modelKey === 'string' ? input.modelKey.trim() : '';
  if (!isValidNextoreModelKeyForSource('external', modelKey)) {
    return {
      ok: false,
      status: 400,
      code: 'MODEL_KEY_INVALID',
      message: 'modelKey is not a valid external model id.',
    };
  }

  const tier = normalizeNextoreTier(input.tier as string | null | undefined);
  if (!tier) {
    return {
      ok: false,
      status: 400,
      code: 'TIER_INVALID',
      message: 'tier must be "fast" or "expert".',
    };
  }

  const env = input.agentEnv ?? {};
  // One capability table decides this, so a CLI that gains a gateway contract
  // is admitted by the same rule that lists it in the picker.
  const support = nextoreExternalSupport(agentId, env);
  if (!support.available) {
    return support.reason === 'vendor_login_required'
      ? {
          ok: false,
          status: 400,
          code: 'AGENT_MODEL_SOURCE_UNSUPPORTED',
          message: 'This runtime authenticates through its own vendor login, which the NexTore edition does not offer.',
        }
      : {
          ok: false,
          status: 400,
          code: 'EXTERNAL_PROVIDER_REQUIRED',
          message: 'This runtime needs a base URL and a credential in its administrator-configured agent settings.',
        };
  }
  const byokProvider: ByokChatProviderConfig =
    nextoreExternalProvider(agentId, env, modelKey) ?? { protocol: 'openai', apiKey: '' };

  // A configured channel replaces the host profile as this runtime's external
  // source. A selection that still names a profile model cannot be
  // authenticated, and starting the CLI without a key is exactly the failure
  // that looked like "no response". Refuse it with a reason instead.
  if (
    nextoreRuntimeBringsOwnProvider(agentId)
    && byokProvider.apiKey
    && !isNextoreExternalProfileModel(modelKey)
  ) {
    return {
      ok: false,
      status: 400,
      code: 'PROFILE_MODEL_NOT_IN_CHANNEL',
      message: 'This runtime now uses the administrator provider channel. Pick a model from the current list.',
    };
  }

  // A profile-backed runtime reads its provider from its own configuration, so
  // the run-scoped endpoint reaches it as a provider the daemon writes right
  // before spawn (see profile-platform-bridge). Only a selection that carries
  // the bridge prefix is rewritten: an unprefixed `provider/model` keeps using
  // the providers the host profile already declares.
  const profileSelection = byokProvider.apiKey && isNextoreExternalProfileModel(modelKey)
    ? nextoreExternalProfileSelection(agentId, modelKey)
    : null;

  return {
    ok: true,
    source: 'external',
    tier,
    model: profileSelection ? profileSelection.model : modelKey,
    modelKey,
    byokProvider,
  };
}

type ParsedModelKey = {
  invalid?: false;
  key: string | null;
  tier: NextoreTier | null;
  modelId: string | null;
} | {
  invalid: true;
};

function parseModelKey(value: string | null | undefined): ParsedModelKey {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw) return { key: null, tier: null, modelId: null };
  if (isNextoreTier(raw)) return { key: raw, tier: raw, modelId: null };
  const match = /^model:(\d+)$/.exec(raw);
  if (!match) return { invalid: true };
  return { key: raw, tier: null, modelId: match[1] ?? '' };
}

/**
 * D40: model aliases collapse onto the existing tier axis instead of a second
 * mapping table. `small_model` is the cost-sensitive alias and therefore
 * resolves to the cheap `fast` tier; everything else must be a real tier.
 */
const TIER_ALIASES: Readonly<Record<string, NextoreTier>> = { small_model: 'fast' };

export function normalizeNextoreTier(value: string | null | undefined): NextoreTier | null {
  if (value === null || value === undefined || value === '') return 'expert';
  const alias = TIER_ALIASES[value.trim().toLowerCase()];
  if (alias) return alias;
  return isNextoreTier(value) ? value : null;
}

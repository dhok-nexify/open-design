/** @module nextore/models/profile-platform-bridge */
import { existsSync } from 'node:fs';
import { chmod, copyFile, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';

import {
  ensureDshProfileStartupPatchReload,
  hasOpenDesignProfile,
  resolveOpenDesignProfileDir,
} from '../../runtimes/defs/deepseek-harness.js';
import { NEXTORE_EXTERNAL_PROFILE_PROVIDER_ID } from '../agents/profile-backed.js';
import { expandHomePath } from '../../runtimes/paths.js';

/**
 * Run-scoped platform provider injection for profile-backed runtimes.
 *
 * pi and DeepSeek Harness read their provider from their own configuration, so
 * the environment contract that works for Claude (base URL + key in the child
 * env) cannot reach them. This module writes the endpoint into the shape each
 * runtime actually reads, immediately before its process is spawned:
 *
 * - pi gets a private agent directory for the run. The administrator's own
 *   `models.json`, `auth.json` and `mcp.json` are copied in, then one
 *   `nextore` provider is added whose key is a `$ENV` reference, so the member
 *   token lives in the child environment and never on disk.
 * - DeepSeek Harness gets one provider per endpoint merged into the
 *   `llm-pi-ai` entry of the profile's `cordis.patch.yml`. The provider reads
 *   its key through `apiKeyEnv`, so the same applies.
 *
 * Neither runtime is mutated globally by a single member's run: pi uses a
 * throwaway directory, and the Harness patch only ever gains a provider whose
 * credential is supplied per spawn.
 */

// Not NEXTORE_-prefixed: the sandbox scrubs every NEXTORE_* variable, and this
// one is a run-scoped member credential the CLI must be able to read.
//
// The value below is written into pi as a bare name, not as "$NAME". pi 0.73.1
// resolves `apiKey` with `process.env[config] ?? config` (see
// dist/core/resolve-config-value.js) and has no "$NAME" interpolation, even
// though docs/models.md documents one for later releases. A "$"-prefixed value
// is therefore sent verbatim as the bearer token, which the module answers with
// 401 invalid_api_key. The Harness reads the same name through `apiKeyEnv`.
export const NEXTORE_PLATFORM_KEY_ENV = 'OD_MODEL_GATEWAY_KEY';

/** Fallback when a caller names no provider; the run's selection normally does. */
const PI_PROVIDER_ID = 'nextore';

export interface NextoreProfilePlatformBridgeInput {
  /** `pi` or `deepseek-harness`. */
  agentId: string;
  /** Provider id the run's model argument names. */
  providerId: string;
  /** Model id that provider advertises. */
  modelId: string;
  /** OpenAI-compatible module endpoint this run resolved. */
  gatewayBaseUrl: string;
  /** Member session token; passed to the child, never written to disk. */
  apiKey: string;
  /** Daemon data root; per-run pi directories live under it. */
  dataDir: string;
  runId: string;
  /** Spawn environment, used to find the administrator's pi/DSH configuration. */
  env: NodeJS.ProcessEnv;
}

export interface NextoreProfilePlatformBridge {
  env: Record<string, string>;
  cleanup: () => Promise<void>;
  /**
   * Daemon-provisioned state the run must write. The sandbox mounts the host
   * tree read-only, so these paths are bound writable explicitly.
   */
  writableDirectories: string[];
}

export class NextoreProfilePlatformError extends Error {
  readonly code: 'pi_profile_failed' | 'dsh_profile_missing' | 'dsh_profile_invalid';

  constructor(code: NextoreProfilePlatformError['code'], message: string) {
    super(message);
    this.name = 'NextoreProfilePlatformError';
    this.code = code;
  }
}

/** DSH_HOME for the signed-in runtime, expanded the same way the runtime does. */
export function resolveDshRuntimeHome(env: NodeJS.ProcessEnv): string {
  // resolveOpenDesignProfileDir returns <home>/profiles/open-design.
  return path.dirname(path.dirname(resolveOpenDesignProfileDir(env)));
}

/**
 * The Harness home to bind into the sandbox, or null when no OpenDesign
 * profile exists. bubblewrap cannot bind a missing source, and an
 * unconfigured Harness must report its own setup error instead of a mount
 * failure. Lives here, not in server.ts, so the decision is type-checked and
 * testable — server.ts is @ts-nocheck.
 */
export function resolveDshBindHome(env: NodeJS.ProcessEnv): string | null {
  return hasOpenDesignProfile(env) ? resolveDshRuntimeHome(env) : null;
}

/**
 * Prepares the Harness home for a run: repair the profile manifest so dsh
 * applies its user patch layer once at boot ("startup") instead of watching it
 * (which needs an HMR service this profile disables), then return the home to
 * bind into the sandbox — or null when no profile exists.
 *
 * The repair is best-effort: a manifest we cannot read or rewrite must not stop
 * the run, because dsh will report its own error with better context.
 */
export async function prepareNextoreDshRunHome(
  env: NodeJS.ProcessEnv,
): Promise<string | null> {
  try {
    const outcome = await ensureDshProfileStartupPatchReload(env);
    if (outcome === 'patched') {
      console.log('[nextore] dsh profile patchReload repaired to startup');
    }
  } catch (error) {
    console.warn('[nextore] dsh profile manifest could not be updated:', error instanceof Error ? error.message : String(error));
  }
  return resolveDshBindHome(env);
}

export async function prepareNextoreProfilePlatformBridge(
  input: NextoreProfilePlatformBridgeInput,
): Promise<NextoreProfilePlatformBridge | null> {
  if (input.agentId === 'pi') return preparePiBridge(input);
  if (input.agentId === 'deepseek-harness') return prepareDeepSeekHarnessBridge(input);
  return null;
}

/** pi's own config-directory override, with the same ~ expansion as spawnEnvForAgent. */
export function resolvePiAgentDir(env: NodeJS.ProcessEnv): string {
  const configured = env.PI_CODING_AGENT_DIR?.trim();
  return configured
    ? path.resolve(expandHomePath(configured))
    : path.join(homedir(), '.pi', 'agent');
}

function safeRunSegment(runId: string): string {
  return runId.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 80) || 'run';
}

async function preparePiBridge(
  input: NextoreProfilePlatformBridgeInput,
): Promise<NextoreProfilePlatformBridge> {
  const runDir = path.join(
    input.dataDir,
    'nextore-profiles',
    'pi',
    safeRunSegment(input.runId),
  );
  try {
    await mkdir(runDir, { recursive: true, mode: 0o700 });
    // pi resolves its session directory as <agentDir>/sessions/<project slug>
    // and creates the slug without recursion, so the parent must already exist
    // or the first prompt dies with ENOENT before the model is ever called.
    await mkdir(path.join(runDir, 'sessions'), { recursive: true, mode: 0o700 });
    // Preserve the administrator's own files (MCP servers, settings, auth) so a
    // platform run keeps the tools the host configured. Only top-level files
    // are copied; session state lives in the project's `.pi` directory.
    await copyAgentFiles(resolvePiAgentDir(input.env), runDir);

    const modelsPath = path.join(runDir, 'models.json');
    const document = await readJsonObject(modelsPath);
    const providers = isRecord(document.providers) ? document.providers : {};
    // The provider has to be written under the id the run's model argument
    // names. Platform runs say `nextore/<model>`; an external channel run says
    // `nextore-ext/<model>`. Writing a fixed `nextore` here made pi resolve a
    // provider its models.json did not contain, which the CLI reports as an
    // unavailable model before any request is sent.
    const providerId = typeof input.providerId === 'string' && input.providerId.trim()
      ? input.providerId.trim()
      : PI_PROVIDER_ID;
    providers[providerId] = {
      baseUrl: input.gatewayBaseUrl,
      api: 'openai-completions',
      // A bare name is an environment reference in pi 0.73.1, so the member
      // token stays out of the file and out of argv.
      apiKey: NEXTORE_PLATFORM_KEY_ENV,
      models: [{ id: input.modelId, name: input.modelId }],
    };
    document.providers = providers;
    await writeFile(modelsPath, `${JSON.stringify(document, null, 2)}\n`, {
      encoding: 'utf8',
      mode: 0o600,
    });
  } catch (error) {
    await rm(runDir, { recursive: true, force: true }).catch(() => {});
    throw new NextoreProfilePlatformError(
      'pi_profile_failed',
      `Designer could not prepare the pi provider for this run: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  return {
    env: {
      PI_CODING_AGENT_DIR: runDir,
      [NEXTORE_PLATFORM_KEY_ENV]: input.apiKey,
    },
    cleanup: () => rm(runDir, { recursive: true, force: true }),
    writableDirectories: [runDir],
  };
}

async function copyAgentFiles(fromDir: string, toDir: string): Promise<void> {
  let entries;
  try {
    entries = await readdir(fromDir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const target = path.join(toDir, entry.name);
    try {
      await copyFile(path.join(fromDir, entry.name), target);
      // auth.json holds the administrator's own credentials; keep it private.
      await chmod(target, 0o600).catch(() => {});
    } catch {
      // A file we cannot copy must not take the run down; the platform
      // provider is the only one this run needs.
    }
  }
}

async function readJsonObject(file: string): Promise<Record<string, unknown>> {
  try {
    const parsed: unknown = JSON.parse(await readFile(file, 'utf8'));
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

async function prepareDeepSeekHarnessBridge(
  input: NextoreProfilePlatformBridgeInput,
): Promise<NextoreProfilePlatformBridge> {
  const profileDir = resolveOpenDesignProfileDir(input.env);
  const patchPath = path.join(profileDir, 'cordis.patch.yml');
  if (!existsSync(path.join(profileDir, 'package.json'))) {
    throw new NextoreProfilePlatformError(
      'dsh_profile_missing',
      'DeepSeek Harness has no open-design profile on this host. Install the official dsh CLI and let Designer add its connection component, then retry.',
    );
  }
  await enqueueDshPatchWrite(() => ensureDshProvider(patchPath, input));
  return {
    env: {
      [NEXTORE_PLATFORM_KEY_ENV]: input.apiKey,
      // The sandbox gives the child a throwaway HOME, so the host profile is
      // only found when DSH_HOME names it explicitly.
      DSH_HOME: resolveDshRuntimeHome(input.env),
    },
    cleanup: async () => {},
    writableDirectories: [resolveDshRuntimeHome(input.env)],
  };
}

let dshPatchWriteQueue: Promise<unknown> = Promise.resolve();

/**
 * Drop the external provider the daemon wrote into the Harness profile.
 *
 * Clearing the administrator's channel makes that entry unusable, and leaving
 * it behind would make the profile look configured when it is not. Only the
 * Designer-owned key is removed; the administrator's own providers and every
 * other field stay untouched. A host without a profile is a no-op, and no
 * failure here may fail the channel clear.
 */
export async function removeNextoreDshExternalProvider(
  env: NodeJS.ProcessEnv,
): Promise<void> {
  const patchPath = path.join(resolveOpenDesignProfileDir(env), 'cordis.patch.yml');
  if (!existsSync(patchPath)) return;
  await enqueueDshPatchWrite(async () => {
    const raw = await readFile(patchPath, 'utf8');
    let entries: unknown;
    try {
      entries = raw.trim() ? parseYaml(raw) : [];
    } catch {
      return;
    }
    if (!Array.isArray(entries)) return;
    const entry = entries.find(
      (candidate) => isRecord(candidate) && candidate.id === 'llm-pi-ai',
    ) as Record<string, unknown> | undefined;
    if (!entry || !isRecord(entry.config)) return;
    const config = entry.config;
    const providers = config.providers;
    if (!isRecord(providers) || !Object.hasOwn(providers, NEXTORE_EXTERNAL_PROFILE_PROVIDER_ID)) {
      return;
    }
    delete providers[NEXTORE_EXTERNAL_PROFILE_PROVIDER_ID];
    config.providers = providers;
    entry.config = config;
    const serialized = stringifyYaml(entries, { indent: 2, lineWidth: 0 });
    if (serialized === raw) return;
    const temporary = `${patchPath}.nextore-${process.pid}-tmp`;
    await writeFile(temporary, serialized, { encoding: 'utf8', mode: 0o600 });
    await rename(temporary, patchPath);
  });
}

/** Serialize patch edits; two concurrent runs must not lose each other's provider. */
function enqueueDshPatchWrite<T>(task: () => Promise<T>): Promise<T> {
  const next = dshPatchWriteQueue.then(task, task);
  dshPatchWriteQueue = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

/**
 * Merge one provider into the profile's `llm-pi-ai` entry.
 *
 * The entry is shared with every provider the administrator configured, so it
 * is read, merged and written whole. An unreadable file is never overwritten:
 * a bad patch already breaks the runtime, and replacing it with a partial one
 * would hide the cause.
 */
async function ensureDshProvider(
  patchPath: string,
  input: NextoreProfilePlatformBridgeInput,
): Promise<void> {
  let raw = '';
  try {
    raw = await readFile(patchPath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw new NextoreProfilePlatformError(
        'dsh_profile_invalid',
        `Designer could not read the DeepSeek Harness profile: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  let entries: unknown;
  try {
    entries = raw.trim() ? parseYaml(raw) : [];
  } catch (error) {
    throw new NextoreProfilePlatformError(
      'dsh_profile_invalid',
      `The DeepSeek Harness profile patch is not valid YAML, so Designer left it untouched: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (entries === null || entries === undefined) entries = [];
  if (!Array.isArray(entries)) {
    throw new NextoreProfilePlatformError(
      'dsh_profile_invalid',
      'The DeepSeek Harness profile patch is not a list, so Designer left it untouched.',
    );
  }

  let entry = entries.find(
    (candidate) => isRecord(candidate) && candidate.id === 'llm-pi-ai',
  ) as Record<string, unknown> | undefined;
  if (!entry) {
    entry = { id: 'llm-pi-ai', config: {} };
    entries.push(entry);
  }
  const config = isRecord(entry.config) ? entry.config : {};
  const providers = isRecord(config.providers) ? config.providers : {};
  // A resumed session may still name a model this provider served earlier, so
  // the entry grows instead of being replaced. Only the endpoint and the
  // credential reference are authoritative per run.
  const previous = isRecord(providers[input.providerId])
    ? providers[input.providerId] as Record<string, unknown>
    : {};
  const previousModels = Array.isArray(previous.models)
    ? previous.models.filter((model): model is Record<string, unknown> => isRecord(model))
    : [];
  const models = previousModels.some((model) => model.id === input.modelId)
    ? previousModels
    : [...previousModels, { id: input.modelId, name: input.modelId }];
  providers[input.providerId] = {
    ...previous,
    apiKeyEnv: NEXTORE_PLATFORM_KEY_ENV,
    api: 'openai-completions',
    baseURL: input.gatewayBaseUrl,
    models,
  };
  config.providers = providers;
  entry.config = config;

  const serialized = stringifyYaml(entries, { indent: 2, lineWidth: 0 });
  if (serialized === raw) return;

  const backup = `${patchPath}.nextore-backup`;
  if (!existsSync(backup) && raw) {
    await copyFile(patchPath, backup).catch(() => {});
  }
  const temporary = `${patchPath}.nextore-${process.pid}-tmp`;
  await writeFile(temporary, serialized, { encoding: 'utf8', mode: 0o600 });
  await rename(temporary, patchPath);
}

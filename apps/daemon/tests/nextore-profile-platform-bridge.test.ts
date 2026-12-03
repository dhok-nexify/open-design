import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { afterEach, describe, expect, it } from 'vitest';

import { nextorePlatformSupport } from '../src/nextore/agents/capabilities.js';
import {
  NEXTORE_EXTERNAL_PROFILE_PROVIDER_ID,
  nextoreProfilePlatformSelection,
  parseNextoreProfilePlatformModel,
} from '../src/nextore/agents/profile-backed.js';
import { resolveNextoreRunProvider } from '../src/nextore/models/resolve-run-provider.js';
import { isScrubbedSandboxEnvKey } from '../src/sandbox/env-scrub.js';
import { ensureDshProfileStartupPatchReload } from '../src/runtimes/defs/deepseek-harness.js';
import { resolveNextoreAgentPolicy } from '../src/nextore/agents/policy.js';
import {
  NEXTORE_PLATFORM_KEY_ENV,
  prepareNextoreProfilePlatformBridge,
  removeNextoreDshExternalProvider,
  resolveDshBindHome,
} from '../src/nextore/models/profile-platform-bridge.js';

const directories: string[] = [];

async function scratch(): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), 'od-nextore-profile-'));
  directories.push(directory);
  return directory;
}

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

const GATEWAY = 'https://site.example.com/api/designer/llm/fast/v1';

describe('profile-backed platform selection', () => {
  it('maps tier and catalog keys onto provider-qualified model names', () => {
    expect(nextoreProfilePlatformSelection('pi', 'fast')).toEqual({
      providerId: 'nextore',
      modelId: 'fast',
      model: 'nextore/fast',
    });
    expect(nextoreProfilePlatformSelection('deepseek-harness', 'expert')).toEqual({
      providerId: 'nextore-expert',
      modelId: 'expert',
      model: 'nextore-expert/expert',
    });
    expect(nextoreProfilePlatformSelection('pi', 'model:42')).toEqual({
      providerId: 'nextore',
      modelId: 'model-42',
      model: 'nextore/model-42',
    });
    expect(nextoreProfilePlatformSelection('claude', 'fast')).toBeNull();
    expect(parseNextoreProfilePlatformModel('nextore-fast/fast')).toEqual({
      providerId: 'nextore-fast',
      modelId: 'fast',
    });
    expect(parseNextoreProfilePlatformModel('sonnet')).toBeNull();
  });

  it('carries pinned install packages from the module response', () => {
    const policy = resolveNextoreAgentPolicy({
      agents: [],
      installables: [
        { agentId: 'deepseek-harness', packageSpec: '@deepseek-ai/dsh@0.1.2-rc.1' },
        { agentId: 'pi', packageSpec: '@mariozechner/pi-coding-agent@0.73.1' },
      ],
    });
    expect(policy.installables.get('deepseek-harness')).toBe('@deepseek-ai/dsh@0.1.2-rc.1');
    expect(policy.installables.get('pi')).toBe('@mariozechner/pi-coding-agent@0.73.1');
  });

  it('marks the platform source available for profile-backed runtimes', () => {
    expect(nextorePlatformSupport('acp', new Map(), 'pi')).toEqual({ available: true });
    expect(nextorePlatformSupport('acp', new Map(), 'deepseek-harness')).toEqual({ available: true });
    expect(nextorePlatformSupport('acp', new Map(), 'devin')).toEqual({
      available: false,
      reason: 'bridge_unavailable',
    });
  });

  it('resolves the run provider to the injected provider name', () => {
    const config = {
      baseUrl: 'https://site.example.com',
      oauthClientId: 'client',
      designerBaseUrl: 'https://site.example.com/designer',
      secretFile: '/tmp/secret',
      trustProxy: null,
      anthropicBaseUrl: null,
    };
    const base = {
      config,
      session: { accessToken: 'member-token' },
      tier: 'fast',
      modelKey: 'fast',
    };
    const pi = resolveNextoreRunProvider({ ...base, agentId: 'pi', protocol: 'acp' });
    const dsh = resolveNextoreRunProvider({ ...base, agentId: 'deepseek-harness', protocol: 'acp' });

    expect(pi.ok).toBe(true);
    if (!pi.ok) throw new Error('expected pi provider');
    expect(pi.model).toBe('nextore/fast');
    expect(pi.byokProvider.baseUrl).toBe(GATEWAY);
    expect(pi.byokProvider.apiKey).toBe('member-token');

    expect(dsh.ok).toBe(true);
    if (!dsh.ok) throw new Error('expected dsh provider');
    expect(dsh.model).toBe('nextore-fast/fast');
  });
});

describe('pi platform bridge', () => {
  it('keeps the gateway key env readable inside the sandbox', () => {
    // Regression: NEXTORE_-prefixed names are scrubbed before spawn, which left
    // pi resolving "$NEXTORE_PLATFORM_API_KEY" to an empty string and the module
    // answering 401 invalid_api_key.
    expect(isScrubbedSandboxEnvKey(NEXTORE_PLATFORM_KEY_ENV)).toBe(false);
  });

  it('copies the host agent files and adds a run-scoped provider', async () => {
    const root = await scratch();
    const hostDir = path.join(root, 'pi-agent');
    await mkdir(hostDir, { recursive: true });
    await writeFile(path.join(hostDir, 'models.json'), JSON.stringify({
      providers: { anthropic: { baseUrl: 'https://api.anthropic.com', api: 'anthropic-messages' } },
    }));
    await writeFile(path.join(hostDir, 'mcp.json'), JSON.stringify({ servers: { local: {} } }));

    const bridge = await prepareNextoreProfilePlatformBridge({
      agentId: 'pi',
      providerId: 'nextore',
      modelId: 'fast',
      gatewayBaseUrl: GATEWAY,
      apiKey: 'member-token',
      dataDir: root,
      runId: 'run-1',
      env: { PI_CODING_AGENT_DIR: hostDir },
    });
    expect(bridge).not.toBeNull();
    if (!bridge) return;

    const models = JSON.parse(await readFile(path.join(bridge.env.PI_CODING_AGENT_DIR!, 'models.json'), 'utf8'));
    expect(models.providers.anthropic).toBeTruthy();
    expect(models.providers.nextore).toEqual({
      baseUrl: GATEWAY,
      api: 'openai-completions',
      apiKey: NEXTORE_PLATFORM_KEY_ENV,
      models: [{ id: 'fast', name: 'fast' }],
    });
    // Regression: pi 0.73.1 resolves the value with process.env[name] ?? name,
    // so a "$NAME" form would be sent verbatim as the bearer token.
    expect(models.providers.nextore.apiKey.startsWith('$')).toBe(false);
    // pi creates <agentDir>/sessions/<slug> without recursion.
    expect((await stat(path.join(bridge.env.PI_CODING_AGENT_DIR!, 'sessions'))).isDirectory()).toBe(true);
    expect(bridge.env[NEXTORE_PLATFORM_KEY_ENV]).toBe('member-token');
    expect(JSON.parse(await readFile(path.join(bridge.env.PI_CODING_AGENT_DIR!, 'mcp.json'), 'utf8')))
      .toEqual({ servers: { local: {} } });
    expect(await readFile(path.join(bridge.env.PI_CODING_AGENT_DIR!, 'models.json'), 'utf8'))
      .not.toContain('member-token');

    await bridge.cleanup();
    await expect(readFile(path.join(bridge.env.PI_CODING_AGENT_DIR!, 'models.json'), 'utf8'))
      .rejects.toThrow();
  });

  it('writes the provider under the id the model argument names', async () => {
    // Regression: the bridge always wrote `nextore`, so an external-channel run
    // that names `nextore-ext/<model>` made pi resolve a provider its own
    // models.json did not contain and fail before sending a request.
    const root = await scratch();
    const hostDir = path.join(root, 'pi-agent');
    await mkdir(hostDir, { recursive: true });
    await writeFile(path.join(hostDir, 'models.json'), JSON.stringify({
      providers: { anthropic: { baseUrl: 'https://api.anthropic.com', api: 'anthropic-messages' } },
    }));

    const bridge = await prepareNextoreProfilePlatformBridge({
      agentId: 'pi',
      providerId: NEXTORE_EXTERNAL_PROFILE_PROVIDER_ID,
      modelId: 'qwen3.6-flash',
      gatewayBaseUrl: GATEWAY,
      apiKey: 'provider-key',
      dataDir: root,
      runId: 'run-external',
      env: { PI_CODING_AGENT_DIR: hostDir },
    });
    expect(bridge).not.toBeNull();
    if (!bridge) return;

    const models = JSON.parse(await readFile(path.join(bridge.env.PI_CODING_AGENT_DIR!, 'models.json'), 'utf8'));
    expect(models.providers[NEXTORE_EXTERNAL_PROFILE_PROVIDER_ID]).toEqual({
      baseUrl: GATEWAY,
      api: 'openai-completions',
      apiKey: NEXTORE_PLATFORM_KEY_ENV,
      models: [{ id: 'qwen3.6-flash', name: 'qwen3.6-flash' }],
    });
    expect(models.providers.nextore).toBeUndefined();
    expect(models.providers.anthropic).toBeTruthy();
    await bridge.cleanup();
  });
});

describe('deepseek harness platform bridge', () => {
  it('asks dsh to apply the user patch layer at startup, not by watching it', async () => {
    const root = await scratch();
    expect(await ensureDshProfileStartupPatchReload({ DSH_HOME: root })).toBe('missing-profile');

    const profile = path.join(root, 'profiles', 'open-design');
    await mkdir(profile, { recursive: true });
    const manifestPath = path.join(profile, 'package.json');
    await writeFile(manifestPath, JSON.stringify({
      name: 'dsh-profile-open-design',
      dsh: { profile: { bundles: ['dsh-base', '@open-design/dsh-runtime'], patchReload: 'live' } },
      dependencies: { '@open-design/dsh-runtime': 'file:.open-design/x.tgz' },
    }, null, 2));

    expect(await ensureDshProfileStartupPatchReload({ DSH_HOME: root })).toBe('patched');
    const rewritten = JSON.parse(await readFile(manifestPath, 'utf8'));
    expect(rewritten.dsh.profile.patchReload).toBe('startup');
    expect(rewritten.dsh.profile.bundles).toEqual(['dsh-base', '@open-design/dsh-runtime']);
    expect(rewritten.dependencies['@open-design/dsh-runtime']).toBe('file:.open-design/x.tgz');
    expect(await ensureDshProfileStartupPatchReload({ DSH_HOME: root })).toBe('unchanged');
  });
  it('binds the Harness home only when an OpenDesign profile exists', async () => {
    const root = await scratch();
    // Crash guard: server.ts is @ts-nocheck, so this helper is the checked
    // boundary that decides whether a missing profile reaches bubblewrap.
    expect(resolveDshBindHome({ DSH_HOME: root })).toBeNull();

    const profile = path.join(root, 'profiles', 'open-design');
    await mkdir(profile, { recursive: true });
    expect(resolveDshBindHome({ DSH_HOME: root })).toBeNull();

    await writeFile(path.join(profile, 'package.json'), '{}');
    expect(resolveDshBindHome({ DSH_HOME: root })).toBe(root);
  });
  async function profile(root: string, patch: string): Promise<{ env: NodeJS.ProcessEnv; file: string }> {
    const home = path.join(root, 'dsh-home');
    const directory = path.join(home, 'profiles', 'open-design');
    await mkdir(directory, { recursive: true });
    await writeFile(path.join(directory, 'package.json'), JSON.stringify({ name: 'open-design-profile' }));
    const file = path.join(directory, 'cordis.patch.yml');
    if (patch) await writeFile(file, patch);
    return { env: { DSH_HOME: home }, file };
  }

  it('merges a provider into the existing llm-pi-ai entry without losing the host provider', async () => {
    const root = await scratch();
    const { env, file } = await profile(root, `- id: system-prompt
  config:
    persona: test

- id: llm-pi-ai
  config:
    providers:
      deepseek:
        apiKeyEnv: DEEPSEEK_API_KEY
        api: openai-completions
        baseURL: https://api.deepseek.com/v1
        models:
          - id: deepseek-chat
`);

    const bridge = await prepareNextoreProfilePlatformBridge({
      agentId: 'deepseek-harness',
      providerId: 'nextore-fast',
      modelId: 'fast',
      gatewayBaseUrl: GATEWAY,
      apiKey: 'member-token',
      dataDir: root,
      runId: 'run-2',
      env,
    });
    expect(bridge?.env[NEXTORE_PLATFORM_KEY_ENV]).toBe('member-token');
    expect(bridge?.env.DSH_HOME).toBe(env.DSH_HOME);
    expect(bridge?.writableDirectories).toEqual([env.DSH_HOME]);

    const parsed = parseYaml(await readFile(file, 'utf8')) as Array<Record<string, unknown>>;
    const llm = parsed.find((entry) => entry.id === 'llm-pi-ai') as {
      config: { providers: Record<string, Record<string, unknown>> };
    };
    expect(llm.config.providers.deepseek?.baseURL).toBe('https://api.deepseek.com/v1');
    expect(llm.config.providers['nextore-fast']).toEqual({
      apiKeyEnv: NEXTORE_PLATFORM_KEY_ENV,
      api: 'openai-completions',
      baseURL: GATEWAY,
      models: [{ id: 'fast', name: 'fast' }],
    });

    const first = await readFile(file, 'utf8');
    await prepareNextoreProfilePlatformBridge({
      agentId: 'deepseek-harness',
      providerId: 'nextore-fast',
      modelId: 'fast',
      gatewayBaseUrl: GATEWAY,
      apiKey: 'member-token',
      dataDir: root,
      runId: 'run-3',
      env,
    });
    expect(await readFile(file, 'utf8')).toBe(first);
  });

  it('refuses to touch an unreadable patch and explains why', async () => {
    const root = await scratch();
    const { env, file } = await profile(root, 'this: [is: not a list');
    const before = await readFile(file, 'utf8');
    await expect(prepareNextoreProfilePlatformBridge({
      agentId: 'deepseek-harness',
      providerId: 'nextore-fast',
      modelId: 'fast',
      gatewayBaseUrl: GATEWAY,
      apiKey: 'member-token',
      dataDir: root,
      runId: 'run-4',
      env,
    })).rejects.toThrow(/not valid YAML/);
    expect(await readFile(file, 'utf8')).toBe(before);
  });

  it('reports a missing profile instead of creating one', async () => {
    const root = await scratch();
    await expect(prepareNextoreProfilePlatformBridge({
      agentId: 'deepseek-harness',
      providerId: 'nextore-fast',
      modelId: 'fast',
      gatewayBaseUrl: GATEWAY,
      apiKey: 'member-token',
      dataDir: root,
      runId: 'run-5',
      env: { DSH_HOME: path.join(root, 'absent') },
    })).rejects.toThrow(/no open-design profile/);
  });

  it('keeps a second model on the same provider so a resumed session still resolves', async () => {
    const root = await scratch();
    const { env, file } = await profile(root, '');
    const run = (modelId: string, runId: string) => prepareNextoreProfilePlatformBridge({
      agentId: 'deepseek-harness',
      providerId: NEXTORE_EXTERNAL_PROFILE_PROVIDER_ID,
      modelId,
      gatewayBaseUrl: GATEWAY,
      apiKey: 'provider-key',
      dataDir: root,
      runId,
      env,
    });
    await run('qwen3.8-flash', 'run-6');
    await run('qwen3.7-max', 'run-7');

    const parsed = parseYaml(await readFile(file, 'utf8')) as Array<Record<string, unknown>>;
    const llm = parsed.find((entry) => entry.id === 'llm-pi-ai') as {
      config: { providers: Record<string, { models: Array<{ id: string }> }> };
    };
    expect(llm.config.providers[NEXTORE_EXTERNAL_PROFILE_PROVIDER_ID]?.models.map((model) => model.id))
      .toEqual(['qwen3.8-flash', 'qwen3.7-max']);
  });

  it('removes only the Designer-owned provider when the channel is cleared', async () => {
    const root = await scratch();
    const { env, file } = await profile(root, `- id: llm-pi-ai
  config:
    providers:
      deepseek:
        apiKeyEnv: DEEPSEEK_API_KEY
`);
    await prepareNextoreProfilePlatformBridge({
      agentId: 'deepseek-harness',
      providerId: NEXTORE_EXTERNAL_PROFILE_PROVIDER_ID,
      modelId: 'qwen3.8-flash',
      gatewayBaseUrl: GATEWAY,
      apiKey: 'provider-key',
      dataDir: root,
      runId: 'run-8',
      env,
    });
    await removeNextoreDshExternalProvider(env);

    const parsed = parseYaml(await readFile(file, 'utf8')) as Array<Record<string, unknown>>;
    const llm = parsed.find((entry) => entry.id === 'llm-pi-ai') as {
      config: { providers: Record<string, unknown> };
    };
    expect(Object.keys(llm.config.providers)).toEqual(['deepseek']);

    // Clearing twice is a no-op, and a host without a profile is silent.
    await removeNextoreDshExternalProvider(env);
    await removeNextoreDshExternalProvider({ DSH_HOME: path.join(root, 'absent') });
  });
});

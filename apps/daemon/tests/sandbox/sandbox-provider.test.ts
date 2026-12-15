import { describe, expect, it, vi } from 'vitest';

import { buildBwrapArgs, SANDBOX_HOME } from '../../src/sandbox/bwrap-provider.js';
import { scrubSandboxEnv } from '../../src/sandbox/env-scrub.js';
import { resolveSandboxProvider } from '../../src/sandbox/index.js';

const request = {
  command: '/opt/opencode/bin/opencode',
  args: ['run', '--dir', '/srv/projects/p1'],
  cwd: '/srv/projects/p1',
  env: {
    PATH: '/usr/bin',
    OD_PROJECT_ID: 'p1',
    OD_DATA_DIR: '/var/lib/designer',
    OD_API_TOKEN: 'secret',
    NEXTORE_API_KEY: 'secret',
    NEXTORE_CLIENT_SECRET: 'secret',
    DESIGNER_SECRET_FILE: '/run/secret',
    GITHUB_TOKEN: 'secret',
    AWS_SECRET_ACCESS_KEY: 'secret',
  },
};

describe('scrubSandboxEnv', () => {
  it('drops daemon paths, dataset credentials and the session secret', () => {
    const env = scrubSandboxEnv(request.env);
    expect(env).toEqual({ PATH: '/usr/bin', OD_PROJECT_ID: 'p1' });
  });

  it('keeps runtime variables the agent actually needs', () => {
    const env = scrubSandboxEnv({ OD_PROJECT_ID: 'p1', OD_VENDOR_BASE: '/vendor', HOME: '/home/u' });
    expect(env).toEqual({ OD_PROJECT_ID: 'p1', OD_VENDOR_BASE: '/vendor', HOME: '/home/u' });
  });
});

describe('resolveSandboxProvider', () => {
  it('keeps the direct spawn upstream', () => {
    const provider = resolveSandboxProvider({ edition: 'upstream', platform: 'linux' });
    expect(provider.id).toBe('noop');
    expect(provider.check).toEqual({ ok: true });
  });

  it('runs bubblewrap in the NexTore edition', () => {
    const provider = resolveSandboxProvider({
      edition: 'nextore',
      platform: 'linux',
      env: {},
      check: () => ({ ok: true }),
    });
    expect(provider.id).toBe('bwrap');
    const wrapped = provider.wrap(request);
    expect(wrapped.command).toBe('bwrap');
    expect(wrapped.args).toEqual(buildBwrapArgs(request));
    expect(wrapped.env).toEqual({ PATH: '/usr/bin', OD_PROJECT_ID: 'p1', HOME: SANDBOX_HOME });
  });

  it('fails closed on an unsupported platform in production', () => {
    const provider = resolveSandboxProvider({
      edition: 'nextore',
      platform: 'darwin',
      env: { NODE_ENV: 'production' },
    });
    expect(provider.id).toBe('bwrap');
    expect(provider.check).toMatchObject({ ok: false, reason: 'unsupported_platform' });
  });

  it('surfaces a failed probe in production so the run path can fail closed', () => {
    const provider = resolveSandboxProvider({
      edition: 'nextore',
      platform: 'linux',
      env: { NODE_ENV: 'production' },
      check: () => ({ ok: false, reason: 'not_found', detail: 'bwrap' }),
    });
    expect(provider.check).toEqual({ ok: false, reason: 'not_found', detail: 'bwrap' });
  });

  it('degrades to a direct spawn on a development host', () => {
    const provider = resolveSandboxProvider({
      edition: 'nextore',
      platform: 'darwin',
      env: { NODE_ENV: 'development' },
    });
    expect(provider.id).toBe('noop');
  });

  it('allows the documented development escape hatch', () => {
    const provider = resolveSandboxProvider({
      edition: 'nextore',
      platform: 'linux',
      env: { NODE_ENV: 'production', OD_SANDBOX: 'noop' },
      check: vi.fn(() => ({ ok: true })),
    });
    expect(provider.id).toBe('noop');
  });
});

describe('buildBwrapArgs', () => {
  it('mounts the host read-only and re-binds only the project writable', () => {
    const args = buildBwrapArgs(request);
    const roBind = args.indexOf('--ro-bind');
    expect(args.slice(roBind, roBind + 3)).toEqual(['--ro-bind', '/', '/']);
    const bind = args.indexOf('--bind');
    expect(args.slice(bind, bind + 3)).toEqual(['--bind', '/srv/projects/p1', '/srv/projects/p1']);
    expect(args).toContain('--chdir');
    expect(args.slice(args.indexOf('--'))).toEqual([
      '--',
      '/opt/opencode/bin/opencode',
      'run',
      '--dir',
      '/srv/projects/p1',
    ]);
  });

  it('binds daemon-provisioned runtime state writable exactly once', () => {
    const args = buildBwrapArgs({
      ...request,
      writableDirectories: [
        '/var/lib/od/nextore-profiles/pi/run-1',
        '/srv/projects/p1',
        '/var/lib/od/nextore-profiles/pi/run-1',
        'relative/path',
      ],
    });
    const bindAt = args.indexOf('/var/lib/od/nextore-profiles/pi/run-1');
    expect(bindAt).toBeGreaterThan(-1);
    expect(args.slice(bindAt - 1, bindAt + 2)).toEqual([
      '--bind',
      '/var/lib/od/nextore-profiles/pi/run-1',
      '/var/lib/od/nextore-profiles/pi/run-1',
    ]);
    expect(args.filter((arg) => arg === '/var/lib/od/nextore-profiles/pi/run-1')).toHaveLength(2);
    // The project cwd is already bound above; a list entry must not mount it twice.
    const bindTargets = args
      .map((arg, index) => (arg === '--bind' ? args[index + 2] : null))
      .filter((target): target is string => target !== null);
    expect(bindTargets.filter((target) => target === '/srv/projects/p1')).toHaveLength(1);
    expect(args).not.toContain('relative/path');
  });

  it('gives the sandbox a throwaway HOME', () => {
    const args = buildBwrapArgs(request);
    const home = args.indexOf(SANDBOX_HOME);
    expect(home).toBeGreaterThan(-1);
    expect(args[home - 1]).toBe('--tmpfs');
    expect(args[args.indexOf('--setenv') + 1]).toBe('HOME');
  });

  it('binds a prepared HOME when the run brings one', () => {
    const prepared = '/var/lib/od/nextore-gemini/run-1';
    const args = buildBwrapArgs({ ...request, home: prepared });
    const home = args.indexOf(SANDBOX_HOME);
    // The mount point is created inside the fresh /tmp, then replaced by the
    // prepared directory — no throwaway tmpfs is mounted over it.
    expect(args.slice(home - 1, home + 4)).toEqual([
      '--dir',
      SANDBOX_HOME,
      '--bind',
      prepared,
      SANDBOX_HOME,
    ]);
    // HOME still points at the sandbox path: the bind replaced its contents,
    // it did not move the home the child sees.
    expect(args[args.indexOf('--setenv') + 1]).toBe('HOME');
    expect(args[args.indexOf('--setenv') + 2]).toBe(SANDBOX_HOME);
  });

  it('makes /tmp writable before mounting the sandbox HOME inside it', () => {
    // bubblewrap processes mounts in order, and the host tree above is
    // read-only. Creating SANDBOX_HOME before /tmp is a tmpfs fails with
    // 'Can't mkdir /tmp/od-sandbox-home: Read-only file system'.
    const args = buildBwrapArgs(request);
    const tmpfsTmp = args.findIndex((arg, index) => arg === '--tmpfs' && args[index + 1] === '/tmp');
    const tmpfsHome = args.findIndex(
      (arg, index) => arg === '--tmpfs' && args[index + 1] === SANDBOX_HOME,
    );
    expect(tmpfsTmp).toBeGreaterThan(-1);
    expect(tmpfsHome).toBeGreaterThan(tmpfsTmp);
  });

  it('keeps the sandbox tied to the daemon and its own session', () => {
    const args = buildBwrapArgs(request);
    expect(args).toContain('--die-with-parent');
    expect(args).toContain('--new-session');
    expect(args).toContain('--unshare-pid');
  });
});

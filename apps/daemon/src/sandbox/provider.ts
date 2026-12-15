import type { Edition } from '@open-design/contracts';

/** A command line after the sandbox has rewritten it. */
export interface SandboxCommand {
  command: string;
  args: string[];
  env: Record<string, string>;
}

/** What a run asks the sandbox to execute. */
export interface SandboxRequest {
  command: string;
  args: readonly string[];
  cwd: string;
  env: Readonly<Record<string, string>>;
  /**
   * Daemon-provisioned directory to use as the run's HOME.
   *
   * The default HOME is a tmpfs that disappears with the run. A runtime that
   * reads its own settings from `~` (Gemini CLI picks its auth method from
   * `~/.gemini/settings.json`) needs that home to exist before the process
   * starts, so the caller prepares it and binds it here instead.
   */
  home?: string;
  /**
   * Daemon-provisioned directories this run must be able to write.
   * The host tree is mounted read-only, so a runtime that keeps its own
   * state (a pi agent home, a Harness profile) needs an explicit writable
   * bind or its first write fails inside the sandbox.
   */
  writableDirectories?: readonly string[];
}

export interface SandboxCheck {
  ok: boolean;
  /** Machine-readable reason when `ok` is false. */
  reason?: 'not_found' | 'probe_failed' | 'unsupported_platform' | 'disabled';
  detail?: string;
}

export interface SandboxProvider {
  readonly id: 'noop' | 'bwrap';
  readonly check: SandboxCheck;
  wrap(request: SandboxRequest): SandboxCommand;
}

/**
 * Thrown when a run cannot start because the edition requires a sandbox the
 * host cannot provide. Failing closed is the contract: a NexTore deployment
 * that cannot isolate the agent must not silently run it unsandboxed.
 */
export class SandboxUnavailableError extends Error {
  readonly code = 'SANDBOX_UNAVAILABLE';

  constructor(readonly check: SandboxCheck) {
    super(
      'The execution sandbox is unavailable on this host (' +
        (check.reason ?? 'unknown') +
        (check.detail ? ': ' + check.detail : '') +
        '). Install bubblewrap and retry, or set OD_SANDBOX=noop only for a development host.',
    );
    this.name = 'SandboxUnavailableError';
  }
}

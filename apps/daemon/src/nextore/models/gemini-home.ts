/** @module nextore/models/gemini-home */
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

/**
 * Settings the Gemini CLI must see before it starts on the platform gateway.
 *
 * The edition always authenticates it with the member's platform token
 * (`GEMINI_API_KEY`) against the module's surface (`GOOGLE_GEMINI_BASE_URL`).
 * The CLI, however, picks an auth method in this order:
 *
 * 1. `security.auth.selectedType` from its settings files;
 * 2. otherwise, environment detection — which sees the base URL first and
 *    resolves the `gateway` auth type.
 *
 * In non-interactive mode (`-p`, which is how the daemon runs it) the
 * pre-flight validator has no `gateway` branch and exits with
 * `Invalid auth method selected.` — observed in production the first time the
 * run gate actually started Gemini instead of the built-in runtime. Pinning
 * `gemini-api-key` is also the combination upstream documents for
 * `GOOGLE_GEMINI_BASE_URL`, so the request still goes to the gateway.
 *
 * The CLI reads user settings from `$HOME/.gemini/settings.json` only; its
 * `GEMINI_CLI_HOME` variable does not relocate them, and a system settings file
 * would have to be root-owned to pass its security check. So a run-scoped HOME
 * is the one lever that works for a daemon-owned configuration.
 */
const GEMINI_SETTINGS = `${JSON.stringify({
  security: { auth: { selectedType: 'gemini-api-key' } },
}, null, 2)}\n`;

export interface NextoreGeminiRunHome {
  /** Directory to use as the run's HOME (and to bind over the sandbox home). */
  home: string;
  /** Absolute path of the settings file, for diagnostics and tests. */
  settingsPath: string;
  /** Best-effort removal of the whole run-scoped home. */
  cleanup(): Promise<void>;
}

function safeRunSegment(runId: string): string {
  return runId.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 80) || 'run';
}

/**
 * Prepare the run-scoped HOME for a Gemini CLI run, or `null` when it cannot be
 * written.
 *
 * Failing soft is deliberate: the run still starts, and the CLI reports its own
 * error with better context than a daemon-side throw would.
 */
export async function prepareNextoreGeminiRunHome(input: {
  dataDir: string;
  runId: string;
}): Promise<NextoreGeminiRunHome | null> {
  const home = path.join(
    input.dataDir,
    'nextore-gemini',
    safeRunSegment(input.runId),
  );
  const settingsPath = path.join(home, '.gemini', 'settings.json');
  try {
    await mkdir(path.dirname(settingsPath), { recursive: true, mode: 0o700 });
    await writeFile(settingsPath, GEMINI_SETTINGS, { encoding: 'utf8', mode: 0o600 });
  } catch (error) {
    console.warn(
      '[nextore] gemini run home could not be prepared:',
      error instanceof Error ? error.message : String(error),
    );
    return null;
  }
  return {
    home,
    settingsPath,
    async cleanup() {
      await rm(home, { recursive: true, force: true }).catch(() => {});
    },
  };
}

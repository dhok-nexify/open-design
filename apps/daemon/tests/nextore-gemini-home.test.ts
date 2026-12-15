import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { prepareNextoreGeminiRunHome } from '../src/nextore/models/gemini-home.js';

const tempDirs: string[] = [];

function tempDataDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'od-gemini-home-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('prepareNextoreGeminiRunHome', () => {
  it('pins the auth method the non-interactive CLI accepts', async () => {
    const dataDir = tempDataDir();
    const home = await prepareNextoreGeminiRunHome({ dataDir, runId: 'run-1' });

    expect(home).not.toBeNull();
    expect(home!.home).toBe(path.join(dataDir, 'nextore-gemini', 'run-1'));
    const settings = JSON.parse(readFileSync(home!.settingsPath, 'utf8'));
    // Without this the CLI resolves `gateway` from the base URL and the
    // headless pre-flight rejects it before any model call is made.
    expect(settings).toEqual({ security: { auth: { selectedType: 'gemini-api-key' } } });
  });

  it('keeps the run segment filesystem-safe', async () => {
    const dataDir = tempDataDir();
    const home = await prepareNextoreGeminiRunHome({ dataDir, runId: '../escape/run 1' });

    expect(home).not.toBeNull();
    // One segment only: no separator survived, so the run id cannot climb out
    // of the daemon's own directory.
    expect(path.dirname(home!.home)).toBe(path.join(dataDir, 'nextore-gemini'));
  });

  it('removes the whole home on cleanup', async () => {
    const dataDir = tempDataDir();
    const home = await prepareNextoreGeminiRunHome({ dataDir, runId: 'run-2' });

    await home!.cleanup();
    expect(existsSync(home!.home)).toBe(false);
  });
});

/** @module nextore/agents/install */
import { execFile } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';

import { writeAppConfig } from '../../app-config.js';
import { agentBinEnvKey } from '../../runtimes/executables.js';

/**
 * Administrator-triggered runtime install.
 *
 * Three rules shape this file, and they are the reason it is not a general
 * package manager:
 *
 * 1. The package and its exact version come from the NexTore module's
 *    allowlist. The request carries only an agent id, so a browser can never
 *    name a package - which would turn a settings button into arbitrary
 *    supply-chain execution on a shared server.
 * 2. Only pinned versions are accepted. `latest`, ranges and dist-tags are
 *    rejected, because an install that silently moves changes what every
 *    member runs after the next restart.
 * 3. Everything lands in a service-user prefix under the daemon data root and
 *    is wired through the existing `*_BIN` override. No sudo, no system-wide
 *    mutation, and disabling a runtime again is just clearing that override.
 */

const PINNED_SPEC_RE = /^(?:@?[a-z0-9][a-z0-9._-]*(?:\/[a-z0-9][a-z0-9._-]*)?)@[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?$/;

export interface NextoreInstallable {
  agentId: string;
  packageSpec: string;
}

export type NextoreInstallStatus = 'running' | 'succeeded' | 'failed';

export interface NextoreInstallJob {
  id: string;
  agentId: string;
  packageSpec: string;
  status: NextoreInstallStatus;
  message: string;
  binaryPath: string | null;
  startedAt: number;
  finishedAt: number | null;
}

export function isPinnedPackageSpec(value: string): boolean {
  return PINNED_SPEC_RE.test(value.trim());
}

/** Read the administrator's allowlist from the module payload. */
export function parseNextoreInstallables(value: unknown): NextoreInstallable[] {
  if (!Array.isArray(value)) return [];
  const out: NextoreInstallable[] = [];
  const seen = new Set<string>();
  for (const entry of value) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const candidate = entry as Record<string, unknown>;
    const agentId = typeof candidate.agentId === 'string' ? candidate.agentId.trim() : '';
    const packageSpec = typeof candidate.packageSpec === 'string'
      ? candidate.packageSpec.trim()
      : typeof candidate.package === 'string' ? candidate.package.trim() : '';
    if (!agentId || !isPinnedPackageSpec(packageSpec) || seen.has(agentId)) continue;
    seen.add(agentId);
    out.push({ agentId, packageSpec });
  }
  return out;
}

export function nextoreInstallRoot(dataDir: string): string {
  return path.join(dataDir, 'agent-tools');
}

const jobs = new Map<string, NextoreInstallJob>();
const runningByAgent = new Map<string, string>();
let jobSequence = 0;

function forgetOldJobs(limit = 24): void {
  if (jobs.size <= limit) return;
  const finished = [...jobs.values()]
    .filter((job) => job.status !== 'running')
    .sort((a, b) => a.startedAt - b.startedAt);
  for (const job of finished.slice(0, finished.length - limit)) {
    jobs.delete(job.id);
  }
}

export function nextoreInstallJob(id: string): NextoreInstallJob | null {
  return jobs.get(id) ?? null;
}

/** The job an agent already owns, so a double click does not start a second install. */
export function nextoreActiveInstallJob(agentId: string): NextoreInstallJob | null {
  const id = runningByAgent.get(agentId);
  return id ? jobs.get(id) ?? null : null;
}

export interface StartInstallInput {
  dataDir: string;
  agentId: string;
  packageSpec: string;
  binName: string;
}

/**
 * Start an install and return its job immediately.
 *
 * `npm install` of these packages takes seconds to a couple of minutes, and an
 * HTTP request held open that long is a timeout lottery. The caller polls.
 */
export function startNextoreRuntimeInstall(input: StartInstallInput): NextoreInstallJob {
  const active = nextoreActiveInstallJob(input.agentId);
  if (active) return active;

  jobSequence += 1;
  const job: NextoreInstallJob = {
    id: `${input.agentId}-${Date.now()}-${jobSequence}`,
    agentId: input.agentId,
    packageSpec: input.packageSpec,
    status: 'running',
    message: 'Installing…',
    binaryPath: null,
    startedAt: Date.now(),
    finishedAt: null,
  };
  jobs.set(job.id, job);
  runningByAgent.set(input.agentId, job.id);
  forgetOldJobs();

  void runInstall(job, input).finally(() => {
    if (runningByAgent.get(input.agentId) === job.id) runningByAgent.delete(input.agentId);
  });
  return job;
}

async function runInstall(job: NextoreInstallJob, input: StartInstallInput): Promise<void> {
  const root = nextoreInstallRoot(input.dataDir);
  const envKey = agentBinEnvKey(input.agentId);
  try {
    if (!envKey) {
      throw new Error('This runtime has no executable override key, so an installed binary could not be wired to it.');
    }
    await mkdir(root, { recursive: true });
    await runNpm(root, input.packageSpec);
    const binaryPath = await resolveInstalledBin(root, input.binName);
    if (!binaryPath) {
      throw new Error(`npm finished but ${input.binName} was not found under ${root}.`);
    }
    await writeAppConfig(input.dataDir, {
      agentCliEnv: { [input.agentId]: { [envKey]: binaryPath } },
    });
    job.status = 'succeeded';
    job.message = `Installed ${input.packageSpec}.`;
    job.binaryPath = binaryPath;
  } catch (error) {
    job.status = 'failed';
    job.message = error instanceof Error ? error.message : String(error);
  } finally {
    job.finishedAt = Date.now();
  }
}

function runNpm(cwd: string, packageSpec: string): Promise<void> {
  // argv, never a shell string: the package spec is operator data but it still
  // must not be able to inject a command.
  const args = [
    'install',
    '--global-style',
    '--no-audit',
    '--no-fund',
    '--loglevel=error',
    packageSpec,
  ];
  return new Promise((resolve, reject) => {
    execFile(
      'npm',
      args,
      { cwd, timeout: 300_000, maxBuffer: 8 * 1024 * 1024, env: process.env },
      (error, stdout, stderr) => {
        if (error) {
          const detail = String(stderr || stdout || error.message).trim().slice(0, 600);
          reject(new Error(`npm install failed: ${detail}`));
          return;
        }
        resolve();
      },
    );
  });
}

async function resolveInstalledBin(root: string, binName: string): Promise<string | null> {
  const candidates = [
    path.join(root, 'node_modules', '.bin', binName),
    path.join(root, 'node_modules', '.bin', `${binName}.cmd`),
  ];
  const { access } = await import('node:fs/promises');
  for (const candidate of candidates) {
    try {
      await access(candidate);
      return candidate;
    } catch {
      // try the next candidate
    }
  }
  return null;
}

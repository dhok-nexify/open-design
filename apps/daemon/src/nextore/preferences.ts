/** @module nextore/preferences */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

import type { NextoreModelSource } from '@open-design/contracts';

import type { NextoreClient } from './client.js';

/**
 * Member and team defaults for how a run is executed.
 *
 * Three things are deliberately separate:
 *
 * - the *member* default follows the person, so a laptop and a workstation do
 *   not disagree about what "my Designer" runs;
 * - a *team workspace* default makes shared work reproducible for everyone in
 *   that workspace, and only its managers may set it;
 * - a *project* override stays where it already was, in the client, because it
 *   is a working choice, not an identity preference.
 *
 * Host CLI credentials are NOT here. They are installation-wide and belong to
 * the administrator's app config, never to a personal preference.
 */

export interface NextoreRunPreference {
  agentId?: string;
  modelSource?: NextoreModelSource;
  modelKey?: string;
  tier?: 'fast' | 'expert';
}

interface NextorePreferencesFile {
  version: 1;
  members: Record<string, NextoreRunPreference>;
  workspaces: Record<string, NextoreRunPreference>;
}

const EMPTY: NextorePreferencesFile = { version: 1, members: {}, workspaces: {} };

function preferencePath(dataDir: string): string {
  return path.join(dataDir, 'nextore-preferences.json');
}

function cleanPreference(value: unknown): NextoreRunPreference | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const out: NextoreRunPreference = {};
  if (typeof raw.agentId === 'string' && raw.agentId.trim()) out.agentId = raw.agentId.trim().slice(0, 64);
  if (raw.modelSource === 'platform' || raw.modelSource === 'external') out.modelSource = raw.modelSource;
  if (typeof raw.modelKey === 'string' && raw.modelKey.trim()) out.modelKey = raw.modelKey.trim().slice(0, 200);
  if (raw.tier === 'fast' || raw.tier === 'expert') out.tier = raw.tier;
  return Object.keys(out).length > 0 ? out : null;
}

async function read(dataDir: string): Promise<NextorePreferencesFile> {
  try {
    const parsed = JSON.parse(await readFile(preferencePath(dataDir), 'utf8')) as unknown;
    if (!parsed || typeof parsed !== 'object') return { ...EMPTY, members: {}, workspaces: {} };
    const file = parsed as Partial<NextorePreferencesFile>;
    return {
      version: 1,
      members: { ...(file.members ?? {}) },
      workspaces: { ...(file.workspaces ?? {}) },
    };
  } catch {
    return { ...EMPTY, members: {}, workspaces: {} };
  }
}

// One writer per file, so two members saving at once cannot interleave a
// partial JSON document.
let writeChain: Promise<unknown> = Promise.resolve();

async function mutate(
  dataDir: string,
  change: (file: NextorePreferencesFile) => void,
): Promise<NextorePreferencesFile> {
  const task = writeChain.catch(() => {}).then(async () => {
    const file = await read(dataDir);
    change(file);
    await mkdir(dataDir, { recursive: true });
    await writeFile(preferencePath(dataDir), JSON.stringify(file), 'utf8');
    return file;
  });
  writeChain = task;
  return task as Promise<NextorePreferencesFile>;
}

export async function readNextorePreferences(
  dataDir: string,
  memberId: number,
  workspaceId: number | null,
): Promise<{ personal: NextoreRunPreference | null; workspace: NextoreRunPreference | null }> {
  const file = await read(dataDir);
  return {
    personal: file.members[String(memberId)] ?? null,
    workspace: workspaceId === null ? null : file.workspaces[String(workspaceId)] ?? null,
  };
}

export async function writeNextoreMemberPreference(
  dataDir: string,
  memberId: number,
  preference: NextoreRunPreference | null,
): Promise<void> {
  const key = String(memberId);
  await mutate(dataDir, (file) => {
    const clean = cleanPreference(preference);
    if (clean) file.members[key] = clean;
    else delete file.members[key];
  });
}

export async function writeNextoreWorkspacePreference(
  dataDir: string,
  workspaceId: number,
  preference: NextoreRunPreference | null,
): Promise<void> {
  const key = String(workspaceId);
  await mutate(dataDir, (file) => {
    const clean = cleanPreference(preference);
    if (clean) file.workspaces[key] = clean;
    else delete file.workspaces[key];
  });
}

function flag(value: Record<string, unknown>, ...names: string[]): boolean {
  for (const name of names) {
    if (value[name] === true) return true;
  }
  return false;
}

/**
 * What the caller is allowed to know and do about one workspace's default.
 *
 * Both answers come from NexTore, not from the request and not from a browser
 * guess. A personal workspace has no team default to speak of, and only a
 * manager may change what every member of a team workspace starts with, so the
 * page renders exactly what the platform reports.
 */
export interface NextoreWorkspaceAccessInfo {
  canManage: boolean;
  /** False for the member's own workspace, which has no team default. */
  team: boolean;
}

export async function describeNextoreWorkspaceAccess(
  client: NextoreClient,
  accessToken: string,
  workspaceId: number,
): Promise<NextoreWorkspaceAccessInfo | null> {
  const body = await client.workspaces<{
    workspaces?: unknown;
    items?: unknown;
    data?: unknown;
  }>(accessToken).catch(() => null);
  const list = [body?.workspaces, body?.items, body?.data].find(Array.isArray) as
    | unknown[]
    | undefined;
  if (!list) return null;
  for (const entry of list) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const workspace = entry as Record<string, unknown>;
    const id = workspace.id ?? workspace.workspaceId ?? workspace.workspace_id;
    if (Number(id) !== workspaceId) continue;
    const access = workspace.access ?? workspace.Access;
    const type = String(
      workspace.workspaceType ?? workspace.workspace_type ?? workspace.type ?? '',
    ).toLowerCase();
    return {
      canManage: access && typeof access === 'object' && !Array.isArray(access)
        ? flag(access as Record<string, unknown>, 'canManage', 'CanManage')
        : false,
      team: type === 'team' || type === 'group',
    };
  }
  return null;
}

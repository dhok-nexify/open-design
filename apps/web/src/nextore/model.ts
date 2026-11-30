import { isNextoreTier } from '@open-design/contracts';

/**
 * Project-level model preference for the NexTore edition (P12).
 *
 * Project is the single source of truth. A one-time read of the legacy per-project
 * tier key migrates existing users; after that only the model key is written.
 */
export const NEXTORE_MODEL_STORAGE_KEY = 'open-design:nextore-model';
export const DEFAULT_NEXTORE_MODEL_KEY = 'expert';

type ModelStorage = Pick<Storage, 'getItem' | 'setItem'>;

function defaultStorage(): ModelStorage | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function nextoreModelStorageKeyForProject(projectId: string): string {
  return NEXTORE_MODEL_STORAGE_KEY + ':' + projectId;
}

/** New projects inherit this Home-level choice; an existing project keeps its own. */
export function readStoredNextoreModelKey(
  storage: ModelStorage | null = defaultStorage(),
): string {
  try {
    const stored = storage?.getItem(NEXTORE_MODEL_STORAGE_KEY);
    if (isValidNextoreModelKey(stored)) return stored;
    const legacy = storage?.getItem('open-design:nextore-tier');
    if (isNextoreTier(legacy)) return legacy;
  } catch {
    // Fall through to the default.
  }
  return DEFAULT_NEXTORE_MODEL_KEY;
}

export function writeStoredNextoreModelKey(
  modelKey: string,
  storage: ModelStorage | null = defaultStorage(),
): void {
  if (!isValidNextoreModelKey(modelKey)) return;
  let wrote = false;
  try {
    if (storage) {
      storage.setItem(NEXTORE_MODEL_STORAGE_KEY, modelKey);
      wrote = true;
    }
  } catch {
    // The caller keeps the optimistic in-page value; a failed persistence
    // write must not notify peers to re-read a stale value.
  }
  if (wrote) notifyNextoreModelKeyChange();
}

type ModelKeyListener = () => void;

const modelKeyListeners = new Set<ModelKeyListener>();

/**
 * Report model-key writes to every mounted composer.
 *
 * Settings can change the preference while a composer stays mounted, so a
 * one-shot read at mount would leave the composer chip showing a model the
 * next run no longer uses.
 */
export function subscribeNextoreModelKey(listener: ModelKeyListener): () => void {
  modelKeyListeners.add(listener);
  return () => {
    modelKeyListeners.delete(listener);
  };
}

function notifyNextoreModelKeyChange(): void {
  for (const listener of [...modelKeyListeners]) listener();
}

export function isValidNextoreModelKey(value: unknown): value is string {
  return typeof value === 'string'
    && (isNextoreTier(value) || /^model:\d+$/.test(value));
}

export function readStoredNextoreModelKeyForProject(
  projectId: string,
  storage: ModelStorage | null = defaultStorage(),
): string {
  try {
    const stored = storage?.getItem(nextoreModelStorageKeyForProject(projectId));
    if (isValidNextoreModelKey(stored)) return stored;

    // Preserve an existing project's legacy tier before applying the current
    // Home-level default to projects that never had an explicit choice.
    const legacyProject = storage?.getItem('open-design:nextore-tier:' + projectId);
    if (isNextoreTier(legacyProject)) {
      storage?.setItem(nextoreModelStorageKeyForProject(projectId), legacyProject);
      return legacyProject;
    }

    // A project without an explicit override inherits the current Home-level
    // choice. This keeps the "default for new projects" label honest and still
    // lets an existing project pin its own model or tier.
    const home = storage?.getItem(NEXTORE_MODEL_STORAGE_KEY);
    if (isValidNextoreModelKey(home)) return home;

    // Legacy global tier is the final migration fallback. Do not keep writing
    // the old key: two writable sources drift apart.
    const legacy = storage?.getItem('open-design:nextore-tier');
    if (isNextoreTier(legacy)) {
      storage?.setItem(nextoreModelStorageKeyForProject(projectId), legacy);
      return legacy;
    }
  } catch {
    // Private mode or a full quota: keep the in-memory default for this page.
  }
  return DEFAULT_NEXTORE_MODEL_KEY;
}

export function writeStoredNextoreModelKeyForProject(
  projectId: string,
  modelKey: string,
  storage: ModelStorage | null = defaultStorage(),
): void {
  if (!isValidNextoreModelKey(modelKey)) return;
  let wrote = false;
  try {
    if (storage) {
      storage.setItem(nextoreModelStorageKeyForProject(projectId), modelKey);
      wrote = true;
    }
  } catch {
    // The caller keeps the optimistic in-page value; a failed persistence
    // write must not notify peers to re-read a stale value.
  }
  if (wrote) notifyNextoreModelKeyChange();
}

import {
  isNextoreTier,
  parseNextoreModelSelection,
  type NextoreTier,
} from '@open-design/contracts';

import {
  NEXTORE_MODEL_STORAGE_KEY,
  nextoreModelStorageKeyForProject,
} from './model';

/**
 * The member's Fast/Expert choice (NXD-D14).
 *
 * The preference is per browser and survives reloads; the daemon never trusts
 * it, it only turns it into a module endpoint. An unknown or unreadable value
 * falls back to Expert, which is what a new project starts on.
 */
export const NEXTORE_TIER_STORAGE_KEY = 'open-design:nextore-tier';
export const DEFAULT_NEXTORE_TIER: NextoreTier = 'expert';

type TierStorage = Pick<Storage, 'getItem'>;

function defaultStorage(): TierStorage | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}
export function readStoredNextoreTier(storage: TierStorage | null = defaultStorage()): NextoreTier {
  try {
    const model = parseNextoreModelSelection(storage?.getItem(NEXTORE_MODEL_STORAGE_KEY));
    if (model?.source === 'platform' && isNextoreTier(model.modelKey)) return model.modelKey;
    const raw = storage?.getItem(NEXTORE_TIER_STORAGE_KEY);
    return isNextoreTier(raw) ? raw : DEFAULT_NEXTORE_TIER;
  } catch {
    return DEFAULT_NEXTORE_TIER;
  }
}

export function nextoreTierStorageKeyForProject(projectId: string): string {
  return NEXTORE_TIER_STORAGE_KEY + ':' + projectId;
}

/** A project's tier starts at Expert unless that project has its own saved choice. */
export function readStoredNextoreTierForProject(
  projectId: string,
  storage: TierStorage | null = defaultStorage(),
): NextoreTier {
  try {
    const projectModel = parseNextoreModelSelection(
      storage?.getItem(nextoreModelStorageKeyForProject(projectId)),
    );
    if (projectModel?.source === 'platform' && isNextoreTier(projectModel.modelKey)) {
      return projectModel.modelKey;
    }
    const raw = storage?.getItem(nextoreTierStorageKeyForProject(projectId));
    if (isNextoreTier(raw)) return raw;
    const homeModel = parseNextoreModelSelection(storage?.getItem(NEXTORE_MODEL_STORAGE_KEY));
    if (homeModel?.source === 'platform' && isNextoreTier(homeModel.modelKey)) {
      return homeModel.modelKey;
    }
    const legacyHome = storage?.getItem('open-design:nextore-tier');
    return isNextoreTier(legacyHome) ? legacyHome : DEFAULT_NEXTORE_TIER;
  } catch {
    return DEFAULT_NEXTORE_TIER;
  }
}

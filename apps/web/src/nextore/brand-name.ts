import { DEFAULT_PRODUCT_BRAND_NAME } from '@open-design/contracts';
import * as i18n from '../i18n';

/**
 * Resolve the product name for surfaces that render outside the i18n tree.
 *
 * Upstream component tests mock `../i18n` with a minimal surface
 * (`useI18n`/`useT`) and do not know about the edition's `getBrandName`
 * export. A Vitest module mock throws when an unknown export is read, so the
 * read is guarded; the bundled default keeps the real runtime identical
 * because the i18n module always exports `getBrandName` outside those mocks.
 */
export function resolveBrandName(): string {
  try {
    const resolved = i18n.getBrandName();
    return resolved?.trim() || DEFAULT_PRODUCT_BRAND_NAME;
  } catch {
    return DEFAULT_PRODUCT_BRAND_NAME;
  }
}

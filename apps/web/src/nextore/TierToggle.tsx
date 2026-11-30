'use client';

import { useId } from 'react';
import { NEXTORE_TIERS, type NextoreTier } from '@open-design/contracts';

import { useT } from '../i18n';

/**
 * Fast / Expert selector for the NexTore edition (NXD-D14).
 *
 * These are tier names, not model ids: the module resolves each tier to the
 * model configured on the site, so the UI never needs a model catalogue and the
 * identifier stays stable across deployments.
 */
const TIER_LABELS: Record<NextoreTier, string> = {
  fast: 'Fast',
  expert: 'Expert',
};

export function TierToggle({
  value,
  onChange,
  disabled = false,
}: {
  value: NextoreTier;
  onChange: (tier: NextoreTier) => void;
  disabled?: boolean;
}) {
  const t = useT();
  const groupName = useId();
  const titleFor = (tier: NextoreTier) => (
    tier === 'fast'
      ? t('nextoreExecution.tierFastHint')
      : t('nextoreExecution.tierExpertHint')
  );

  return (
    <fieldset className="nextore-tier-toggle">
      <legend className="nextore-tier-legend">{t('nextoreExecution.tierTitle')}</legend>
      {NEXTORE_TIERS.map((tier) => {
        const checked = tier === value;
        return (
          <label
            key={tier}
            className="nextore-tier-option"
            title={titleFor(tier)}
          >
            <input
              className="nextore-tier-input"
              type="radio"
              name={groupName}
              value={tier}
              checked={checked}
              disabled={disabled}
              data-testid={'nextore-tier-' + tier}
              onChange={() => onChange(tier)}
            />
            <span>{TIER_LABELS[tier]}</span>
          </label>
        );
      })}
    </fieldset>
  );
}

import type { NextoreTier } from '@open-design/contracts';

import { useT } from '../i18n';
import styles from './TierToggle.module.css';

/**
 * The NexTore edition's only model control.
 *
 * The platform owns models; a member chooses a response tier and nothing else.
 * A native radio group keeps arrow-key navigation, focus order and screen
 * reader semantics for free, so this stays a two-line component rather than a
 * custom listbox.
 */
export interface TierToggleProps {
  value: NextoreTier;
  onChange: (tier: NextoreTier) => void;
  disabled?: boolean;
}

const TIERS: readonly NextoreTier[] = ['fast', 'expert'];

export function TierToggle({ value, onChange, disabled = false }: TierToggleProps) {
  const t = useT();
  return (
    <div
      className={styles.group}
      role="radiogroup"
      aria-label={t('nextore.tier.label')}
      title={t('nextore.tier.hint')}
    >
      {TIERS.map((tier) => (
        <label
          key={tier}
          className={styles.option}
          data-active={tier === value ? 'true' : undefined}
          data-disabled={disabled ? 'true' : undefined}
          data-testid={'nextore-tier-' + tier}
        >
          <input
            className={styles.input}
            type="radio"
            name="nextore-tier"
            value={tier}
            checked={tier === value}
            disabled={disabled}
            onChange={() => onChange(tier)}
          />
          {/* Not aria-hidden: this text is the radio's accessible name, and
              hiding it left both options as unlabeled radios. */}
          <span>{tier === 'fast' ? t('nextore.tier.fast') : t('nextore.tier.expert')}</span>
        </label>
      ))}
    </div>
  );
}

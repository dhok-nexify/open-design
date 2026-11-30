'use client';

import { useId } from 'react';
import { Icon } from '../components/Icon';
import { Select, VisuallyHidden } from '@open-design/components';
import { useT } from '../i18n';
import { useNextoreModelCatalog, withSelectedModel } from './model-catalog';

export type { NextoreModelOption } from '@open-design/contracts';

/**
 * Platform-backed model picker for the NexTore edition (P12).
 *
 * A native select keeps keyboard, touch and screen-reader behavior without a
 * custom listbox. The daemon validates the selected key; this component never
 * edits credentials or endpoints. `onOpenSettings` adds the entry into the
 * Execution page, where the tier, the model and the runtime are explained
 * together instead of being reduced to one dropdown.
 */
export function ModelSelect({
  value,
  onChange,
  disabled = false,
  onOpenSettings,
}: {
  value: string;
  onChange: (modelKey: string) => void;
  disabled?: boolean;
  onOpenSettings?: () => void;
}) {
  const t = useT();
  const { models } = useNextoreModelCatalog();
  const visible = withSelectedModel(
    models,
    value,
    t('nextoreExecution.unavailable'),
  );
  const selectId = useId();

  return (
    <span className="nextore-model-select">
      <VisuallyHidden>
        <label htmlFor={selectId}>{t('nextoreExecution.modelTitle')}</label>
      </VisuallyHidden>
      <Select
        id={selectId}
        name="modelKey"
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
        data-testid="nextore-model-select"
      >
        {visible.map((model) => (
          <option key={model.modelKey} value={model.modelKey}>
            {model.name}
          </option>
        ))}
      </Select>
      {onOpenSettings ? (
        <button
          type="button"
          className="nextore-model-select__more"
          onClick={onOpenSettings}
          aria-label={t('nextoreExecution.openSettings')}
          title={t('nextoreExecution.openSettings')}
          data-testid="nextore-model-select-settings"
        >
          <Icon name="sliders" size={13} strokeWidth={2} />
        </button>
      ) : null}
    </span>
  );
}

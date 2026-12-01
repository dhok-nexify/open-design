'use client';

import { useId } from 'react';
import { Icon } from '../components/Icon';
import { AgentIcon } from '../components/AgentIcon';
import { nextoreAgentDisplayName } from '../components/agent-descriptions';
import { Select, VisuallyHidden } from '@open-design/components';
import {
  nextoreModelSelectionValue,
  parseNextoreModelSelection,
} from '@open-design/contracts';
import { useT } from '../i18n';
import { nextoreModelLabel, useNextoreModelCatalog, withSelectedModel } from './model-catalog';
import { nextoreSourceReasonText } from './source-reason';

export type { NextoreModelOption } from '@open-design/contracts';

/**
 * Composer model picker for the NexTore edition (P12).
 *
 * The runtime sits in front of the model because it changes the result more
 * than the model does: a chip that only ever says "Expert" cannot tell the
 * member which agent is about to run. It is context, not a control — the
 * runtime is chosen in Execution settings — so it renders as plain text while
 * only the model picker and the settings entry carry control affordances.
 * The native select keeps keyboard, touch and screen-reader behavior, and a
 * choice that cannot run is flagged in place instead of looking selectable
 * until the send fails.
 */
export function ModelSelect({
  value,
  onChange,
  agentId = null,
  agentName = null,
  disabled = false,
  onOpenSettings,
}: {
  value: string;
  onChange: (modelKey: string) => void;
  /** Agent whose model sources should be offered. */
  agentId?: string | null;
  /** Display name of that agent; the chip falls back to the id. */
  agentName?: string | null;
  disabled?: boolean;
  onOpenSettings?: () => void;
}) {
  const t = useT();
  const { models, sources } = useNextoreModelCatalog(agentId);
  const visible = withSelectedModel(
    models,
    value,
    t('nextoreExecution.unavailable'),
  );
  const grouped = sources.map((source) => ({
    ...source,
    models: visible.filter(
      (model) => (model.providerSource ?? 'platform') === source.source,
    ),
  }));
  const selected = parseNextoreModelSelection(value);
  const selectedSource = selected?.source ?? 'platform';
  const sourceOption = sources.find((source) => source.source === selectedSource);
  const selectedModel = sourceOption?.models.find(
    (model) => model.modelKey === selected?.modelKey,
  );
  const unavailableReason = !selected
    ? null
    : sourceOption && !sourceOption.available
      ? nextoreSourceReasonText(sourceOption.reason, t)
      : selectedModel?.available === false
        ? t('nextoreExecution.unavailable')
        : null;
  const runtimeLabel = agentId
    ? nextoreAgentDisplayName({ id: agentId, name: agentName })
    : t('nextoreExecution.runtimeTitle');
  const selectId = useId();
  const runtimeId = useId();

  return (
    <span className="nextore-model-select">
      <span
        className="nextore-model-select__runtime"
        id={runtimeId}
        title={runtimeLabel}
      >
        {agentId ? <AgentIcon id={agentId} size={14} /> : null}
        <span className="nextore-model-select__runtime-name">{runtimeLabel}</span>
      </span>
      <VisuallyHidden>
        <label htmlFor={selectId}>{t('nextoreExecution.modelTitle')}</label>
      </VisuallyHidden>
      <Select
        id={selectId}
        name="modelKey"
        // The visible runtime is the picker's context, so hand it to screen
        // readers as the control's description instead of dropping it.
        aria-describedby={agentId ? runtimeId : undefined}
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
        data-testid="nextore-model-select"
      >
        {grouped.map((source) => source.models.length > 0 ? (
          <optgroup
            key={source.source}
            label={source.source === 'platform'
              ? t('nextoreExecution.modePlatform')
              : 'External provider'}
            disabled={!source.available}
          >
            {!source.available ? (
              <option value="" disabled>
                {t('nextoreExecution.runtimeUnavailable')}
              </option>
            ) : null}
            {source.models.map((model) => (
              <option
                key={source.source + ':' + model.modelKey}
                value={nextoreModelSelectionValue(source.source, model.modelKey)}
                disabled={!source.available || model.available === false}
              >
                {nextoreModelLabel(model)}
              </option>
            ))}
          </optgroup>
        ) : null)}
      </Select>
      {unavailableReason ? (
        <span
          className="nextore-model-select__status"
          role="status"
          title={unavailableReason}
          data-testid="nextore-model-select-status"
        >
          <Icon name="alert-triangle" size={13} />
          <VisuallyHidden>{unavailableReason}</VisuallyHidden>
        </span>
      ) : null}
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

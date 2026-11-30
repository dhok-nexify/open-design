'use client';

import { useCallback, useEffect, useId, useMemo, useState } from 'react';
import { Select } from '@open-design/components';
import {
  isNextoreTier,
  nextoreModelSelectionValue,
  parseNextoreModelSelection,
  type AgentInfo,
  type NextoreTier,
} from '@open-design/contracts';

import { useT } from '../i18n';
import { useNextoreModelCatalog, withSelectedModel } from './model-catalog';
import {
  readStoredNextoreModelKey,
  readStoredNextoreModelKeyForProject,
  subscribeNextoreModelKey,
  writeStoredNextoreModelKey,
  writeStoredNextoreModelKeyForProject,
} from './model';
import {
  readStoredNextoreTier,
  readStoredNextoreTierForProject,
} from './tier';
import { TierToggle } from './TierToggle';
import styles from './ExecutionSettings.module.css';

function sourceReasonText(reason: string | undefined): string | null {
  switch (reason) {
    case 'endpoint_not_configured':
      return 'The Anthropic Messages gateway is not configured for this installation.';
    case 'external_provider_not_configured':
      return 'No external provider is configured for this agent.';
    case 'agent_unavailable':
      return 'This agent is not installed or not ready.';
    case 'bridge_unavailable':
      return 'This agent has no platform bridge yet.';
    case 'protocol_unsupported':
      return 'This agent speaks a protocol the platform cannot broker.';
    case 'agent_model_source_unsupported':
      return 'This agent has no external provider binding.';
    case 'catalog_unavailable':
      return 'The platform catalog is temporarily unavailable; tiers remain available.';
    case 'not_offered':
      return 'This source is not offered for the selected agent.';
    case 'source_not_enabled':
      return 'The administrator did not enable this source for the selected agent.';
    default:
      return reason ?? null;
  }
}

export interface NextoreExecutionSettingsProps {
  agents: readonly AgentInfo[];
  agentsLoading?: boolean;
  agentsRefreshing?: boolean;
  daemonLive: boolean;
  /** Project whose preference is edited; `null` edits the Home-level default. */
  projectId?: string | null;
  /** Runtime the daemon will actually spawn for a run. */
  activeAgentId?: string | null;
  /** Commit a member-selected runtime through the parent Settings draft. */
  onAgentChange?: (agentId: string) => void;
  onRefreshAgents?: () => void;
}

/**
 * Execution page for the NexTore edition.
 *
 * The upstream page offers three independent axes: where the run executes
 * (local CLI or BYOK API), which provider key signs the call, and which model
 * each agent uses. This edition collapses the provider key onto the signed-in
 * NexTore session, so the page keeps the member-facing tier and model choices
 * plus a runtime choice limited to administrator-approved, ready agents.
 * Nothing here accepts a key, an endpoint or an arbitrary upstream model string.
 */
export function NextoreExecutionSettings({
  agents,
  agentsLoading = false,
  agentsRefreshing = false,
  daemonLive,
  projectId = null,
  activeAgentId = null,
  onAgentChange,
  onRefreshAgents,
}: NextoreExecutionSettingsProps) {
  const t = useT();
  const { models, sources, status } = useNextoreModelCatalog(activeAgentId);
  const modelHintId = useId();
  const modelErrorId = useId();
  const runtimeHintId = useId();

  const [modelKey, setModelKey] = useState<string>(() =>
    projectId ? readStoredNextoreModelKeyForProject(projectId) : readStoredNextoreModelKey(),
  );
  const [needsReselect, setNeedsReselect] = useState(false);
  const [tier, setTier] = useState<NextoreTier>(() =>
    projectId ? readStoredNextoreTierForProject(projectId) : readStoredNextoreTier(),
  );

  // A composer or another settings surface may change the preference while this
  // page is open; follow it so the visible choice is the one the next run uses.
  // Re-reading on `projectId` also covers a dialog that stays mounted while the
  // route moves between Home and a project.
  useEffect(() => {
    const read = () => {
      setModelKey(projectId ? readStoredNextoreModelKeyForProject(projectId) : readStoredNextoreModelKey());
      setTier(projectId ? readStoredNextoreTierForProject(projectId) : readStoredNextoreTier());
    };
    read();
    return subscribeNextoreModelKey(read);
  }, [projectId]);

  const persistModel = useCallback((next: string) => {
    if (projectId) writeStoredNextoreModelKeyForProject(projectId, next);
    else writeStoredNextoreModelKey(next);
  }, [projectId]);

  const chooseModel = useCallback((next: string) => {
    const selected = parseNextoreModelSelection(next);
    if (!selected) return;
    setModelKey(next);
    persistModel(next);
    setNeedsReselect(false);
    if (selected.source === 'platform' && isNextoreTier(selected.modelKey)) {
      setTier(selected.modelKey);
    }
  }, [persistModel]);

  const chooseTier = useCallback((next: NextoreTier) => {
    setTier(next);
    const value = nextoreModelSelectionValue('platform', next);
    setModelKey(value);
    persistModel(value);
    setNeedsReselect(false);
  }, [persistModel]);

  // `amr` is the OpenDesign Cloud runtime; this edition has no cloud account to
  // sign into it with, so listing it would promise a choice that cannot happen.
  // Every other entry has already passed the administrator's runtime policy in
  // `/api/agents`; a missing vendor login is not a blocker here because the
  // daemon injects the platform endpoint and credential for brokered runtimes.
  const runtimes = useMemo(
    () => agents.filter((agent) => agent.available && agent.id !== 'amr'),
    [agents],
  );
  const activeRuntimeReady = activeAgentId
    ? runtimes.some((agent) => agent.id === activeAgentId)
    : false;
  const canSelectRuntime = Boolean(onAgentChange)
    && runtimes.length > 0
    && (runtimes.length > 1 || (Boolean(activeAgentId) && !activeRuntimeReady));
  const visibleModels = withSelectedModel(
    models,
    modelKey,
    t('nextoreExecution.unavailable'),
  );
  const selected = parseNextoreModelSelection(modelKey);
  const selectedSource = selected?.source ?? 'platform';
  const sourceOption = sources.find((source) => source.source === selectedSource);
  const sourceModels = visibleModels.filter(
    (model) => (model.providerSource ?? 'platform') === selectedSource,
  );
  const presets = sourceModels.filter((model) => model.source === 'preset');
  const catalog = sourceModels.filter((model) => model.source !== 'preset');
  const runtimeLoading = agentsLoading || agentsRefreshing;

  // A source or agent change can make the stored model illegal. Clearing the
  // value forces an explicit reselect instead of silently billing another model.
  useEffect(() => {
    if (status !== 'ready' || !modelKey) return;
    const current = parseNextoreModelSelection(modelKey);
    if (!current) return;
    const source = sources.find((entry) => entry.source === current.source);
    const exists = source?.models.some(
      (model) => model.modelKey === current.modelKey && model.available !== false,
    );
    if (!exists) {
      setModelKey('');
      setNeedsReselect(true);
    }
  }, [status, sources, modelKey]);

  const chooseSource = useCallback((next: string) => {
    const source = sources.find((entry) => entry.source === next);
    if (!source?.available) return;
    const first = source.models.find((model) => model.available !== false);
    if (!first) return;
    const value = nextoreModelSelectionValue(source.source, first.modelKey);
    setModelKey(value);
    persistModel(value);
    setNeedsReselect(false);
    if (source.source === 'platform' && isNextoreTier(first.modelKey)) {
      setTier(first.modelKey);
    }
  }, [persistModel, sources]);

  return (
    <div className={styles.panel} data-testid="nextore-execution">
      <p className={styles.scope} data-testid="nextore-execution-scope">
        {t(projectId ? 'nextoreExecution.scopeProject' : 'nextoreExecution.scopeDefault')}
      </p>
      {selectedSource === 'platform' ? (
        <section className={styles.section}>
          <div className={styles.head}>
            <h3 className={styles.title}>{t('nextoreExecution.tierTitle')}</h3>
            <p className={styles.hint}>
              {tier === 'fast'
                ? t('nextoreExecution.tierFastHint')
                : t('nextoreExecution.tierExpertHint')}
            </p>
          </div>
          <TierToggle value={tier} onChange={chooseTier} />
        </section>
      ) : null}

      <section className={styles.section}>
        <div className={styles.head}>
          <h3 className={styles.title}>{t('nextoreExecution.modeTitle')}</h3>
        </div>
        <Select
          name="nextoreExecutionSource"
          className={styles.modelSelect}
          aria-label={t('nextoreExecution.modeTitle')}
          value={selectedSource}
          onChange={(event) => chooseSource(event.target.value)}
          data-testid="nextore-execution-source"
        >
          {sources.map((source) => (
            <option
              key={source.source}
              value={source.source}
              disabled={!source.available}
            >
              {(source.source === 'platform'
                ? t('nextoreExecution.modePlatform')
                : 'External provider')
                + (source.available ? '' : ' — ' + t('nextoreExecution.unavailable'))}
            </option>
          ))}
        </Select>
        {sourceOption?.reason ? (
          <p className={styles.warning} role="status">
            {sourceReasonText(sourceOption.reason)}
          </p>
        ) : null}
        {needsReselect ? (
          <p className={styles.warning} role="status">
            The previous model is not available for this agent and source. Select a model.
          </p>
        ) : null}
      </section>

      <section className={styles.section}>
        <div className={styles.head}>
          <h3 className={styles.title}>{t('nextoreExecution.modelTitle')}</h3>
          <p id={modelHintId} className={styles.hint}>{t('nextoreExecution.modelHint')}</p>
        </div>
        <Select
          name="nextoreExecutionModel"
          className={styles.modelSelect}
          aria-label={t('nextoreExecution.modelTitle')}
          aria-describedby={
            status === 'error'
              ? modelHintId + ' ' + modelErrorId
              : modelHintId
          }
          value={modelKey}
          disabled={!sourceOption?.available}
          onChange={(event) => chooseModel(event.target.value)}
          data-testid="nextore-execution-model"
        >
          {modelKey ? null : <option value="" disabled>Select a model</option>}
          <optgroup label={t('nextoreExecution.modelPresets')}>
            {presets.map((model) => (
              <option
                key={model.modelKey}
                value={nextoreModelSelectionValue('platform', model.modelKey)}
              >
                {model.name}
              </option>
            ))}
          </optgroup>
          {catalog.length > 0 ? (
            <optgroup label={t('nextoreExecution.modelCatalog')}>
              {catalog.map((model) => (
                <option
                  key={model.modelKey}
                  value={nextoreModelSelectionValue(selectedSource, model.modelKey)}
                >
                  {model.name}
                </option>
              ))}
            </optgroup>
          ) : null}
        </Select>
        {status === 'error' ? (
          <p id={modelErrorId} className={styles.warning} role="status">{t('nextoreExecution.loadFailed')}</p>
        ) : null}
      </section>

      <section className={styles.section}>
        <div className={styles.head}>
          <div>
            <h3 className={styles.title}>{t('nextoreExecution.runtimeTitle')}</h3>
            <p id={runtimeHintId} className={styles.hint}>{t('nextoreExecution.runtimeNote')}</p>
          </div>
          {onRefreshAgents ? (
            <button
              type="button"
              className={styles.rescan}
              onClick={onRefreshAgents}
              disabled={!daemonLive || agentsRefreshing}
            >
              {agentsRefreshing ? t('settings.rescanRunning') : t('settings.rescan')}
            </button>
          ) : null}
        </div>
        {runtimeLoading && runtimes.length === 0 ? (
          <p className={styles.empty} role="status">{t('settings.rescanRunning')}</p>
        ) : runtimes.length === 0 ? (
          <p className={styles.empty}>{t('nextoreExecution.runtimeEmpty')}</p>
        ) : canSelectRuntime ? (
          <Select
            name="nextoreRuntime"
            className={styles.runtimeSelect}
            aria-label={t('nextoreExecution.runtimeTitle')}
            aria-describedby={runtimeHintId}
            value={activeAgentId ?? ''}
            onChange={(event) => onAgentChange?.(event.target.value)}
            data-testid="nextore-execution-runtime"
          >
            {activeAgentId ? null : <option value="" disabled>{t('nextoreExecution.runtimeTitle')}</option>}
            {activeAgentId && !activeRuntimeReady ? (
              <option value={activeAgentId} disabled>
                {activeAgentId + ' — ' + t('nextoreExecution.unavailable')}
              </option>
            ) : null}
            {runtimes.map((agent) => (
              <option key={agent.id} value={agent.id}>
                {agent.name || agent.id}
              </option>
            ))}
          </Select>
        ) : (
          <ul className={styles.runtimeList} role="list">
            {runtimes.map((agent) => {
              const inUse = activeAgentId ? agent.id === activeAgentId : false;
              return (
                <li
                  key={agent.id}
                  className={styles.runtimeRow}
                  data-testid={'nextore-execution-runtime-' + agent.id}
                >
                  <span className={styles.runtimeName}>{agent.name || agent.id}</span>
                  {agent.version ? (
                    <span className={styles.runtimeMeta}>{agent.version}</span>
                  ) : null}
                  {inUse ? (
                    <span className={styles.badgeInUse}>{t('nextoreExecution.runtimeInUse')}</span>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
        {activeAgentId && !activeRuntimeReady && !runtimeLoading ? (
          <p className={styles.warning} role="status">
            {t('nextoreExecution.runtimeUnavailable')}
          </p>
        ) : null}
      </section>

      <p className={styles.note}>{t('nextoreExecution.credentialsNote')}</p>
    </div>
  );
}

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
import { RuntimeCatalogue } from './RuntimeCatalogue';
import { loadNextorePreferences, saveNextoreMemberPreference } from './preferences';
import { nextoreSourceReasonText } from './source-reason';
import styles from './ExecutionSettings.module.css';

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
 * Runtime comes first because it decides which sources and models exist at all.
 * The tier stays the everyday choice and a concrete model is only offered when
 * the platform catalog actually has one to override with, so the page never
 * asks the member to reconcile two controls over the same decision. Nothing
 * here accepts a key, an endpoint or an arbitrary upstream model string.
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
    // A tier preset and a concrete override are the same decision; picking the
    // preset moves the tier, picking a model overrides it.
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
  const catalog = sourceModels.filter((model) => model.source !== 'preset');
  // A source the member can actually run with. The filter only appears when it
  // adds a decision: two usable sources, or the stored source is dead and
  // another one exists.
  const usableSources = sources.filter(
    (source) => source.available && source.models.length > 0,
  );
  const showSourceFilter = usableSources.length > 1
    || (usableSources.length > 0
      && !usableSources.some((source) => source.source === selectedSource));
  const sourceChoices = usableSources.length === 0
    ? sources
    : usableSources.some((source) => source.source === selectedSource)
      ? usableSources
      : [...usableSources, ...(sourceOption ? [sourceOption] : [])];
  const sourceReady = sourceOption?.available === true;
  const showTierToggle = selectedSource === 'platform' && sourceReady;
  // The dropdown earns its place only when there is something to override
  // with, or when the current choice has to be shown as unusable.
  const showModelSelect = catalog.length > 0
    || selectedSource !== 'platform'
    || !sourceReady;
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

  // The Home-level choice is the member's own, so it is mirrored to the daemon
  // and follows the person to another device. A project scope stays local: it
  // is a working decision, not an identity preference.
  useEffect(() => {
    if (projectId !== null || !modelKey) return;
    const parsed = parseNextoreModelSelection(modelKey);
    if (!parsed) return;
    void saveNextoreMemberPreference({
      ...(activeAgentId ? { agentId: activeAgentId } : {}),
      modelSource: parsed.source,
      modelKey: parsed.modelKey,
      ...(parsed.source === 'platform' && isNextoreTier(parsed.modelKey)
        ? { tier: parsed.modelKey }
        : {}),
    });
  }, [projectId, modelKey, activeAgentId]);

  // Adopt the member default from the daemon when it differs from this
  // browser's cache. Anything the current runtime cannot honour is then cleared
  // by the validity check above, which forces an explicit reselect instead of
  // silently running a stale choice.
  useEffect(() => {
    if (projectId !== null) return;
    let cancelled = false;
    void (async () => {
      const bundle = await loadNextorePreferences();
      if (cancelled) return;
      const personal = bundle?.personal;
      if (!personal?.modelSource || !personal.modelKey) return;
      const incoming = nextoreModelSelectionValue(personal.modelSource, personal.modelKey);
      if (incoming === readStoredNextoreModelKey()) return;
      setModelKey(incoming);
      writeStoredNextoreModelKey(incoming);
      if (personal.modelSource === 'platform' && isNextoreTier(personal.modelKey)) {
        setTier(personal.modelKey);
      }
    })();
    return () => { cancelled = true; };
  }, [projectId]);

  return (
    <div className={styles.panel} data-testid="nextore-execution">
      <p className={styles.scope} data-testid="nextore-execution-scope">
        {t(projectId ? 'nextoreExecution.scopeProject' : 'nextoreExecution.scopeDefault')}
      </p>
      {/* Runtime first: it decides which sources and models exist at all. */}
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

      <section className={styles.section}>
        <div className={styles.head}>
          <h3 className={styles.title}>{t('nextoreExecution.modelTitle')}</h3>
          <p id={modelHintId} className={styles.hint}>{t('nextoreExecution.modelHint')}</p>
        </div>
        {/* The source switch only appears when it is a real decision. */}
        {showSourceFilter ? (
          <Select
            name="nextoreExecutionSource"
            className={styles.modelSelect}
            aria-label={t('nextoreExecution.modeTitle')}
            value={selectedSource}
            onChange={(event) => chooseSource(event.target.value)}
            data-testid="nextore-execution-source"
          >
            {sourceChoices.map((source) => (
              <option key={source.source} value={source.source} disabled={!source.available}>
                {source.source === 'platform'
                  ? t('nextoreExecution.modePlatform')
                  : 'External provider'}
              </option>
            ))}
          </Select>
        ) : null}
        {showTierToggle ? <TierToggle value={tier} onChange={chooseTier} /> : null}
        {showModelSelect ? (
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
            disabled={!sourceReady || sourceModels.length === 0}
            onChange={(event) => chooseModel(event.target.value)}
            data-testid="nextore-execution-model"
          >
            {modelKey ? null : <option value="" disabled>Select a model</option>}
            {selectedSource === 'platform' && sourceReady ? (
              <option value={nextoreModelSelectionValue('platform', tier)}>
                {'Follow tier · ' + (tier === 'fast' ? 'Fast' : 'Expert')}
              </option>
            ) : null}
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
        ) : null}
        {/* One reason line per condition, never a dead control with no exit. */}
        {sourceOption && !sourceOption.available && sourceOption.reason ? (
          <p className={styles.warning} role="status">
            {nextoreSourceReasonText(sourceOption.reason)}
          </p>
        ) : null}
        {needsReselect ? (
          <p className={styles.warning} role="status">
            Select a model for this runtime and source.
          </p>
        ) : null}
        {status === 'error' ? (
          <p id={modelErrorId} className={styles.warning} role="status">{t('nextoreExecution.loadFailed')}</p>
        ) : null}
      </section>

      {/* Administrators need the whole inventory to decide what to grant;
          members get nothing, because the daemon refuses the read. */}
      <RuntimeCatalogue />

      <p className={styles.note}>{t('nextoreExecution.credentialsNote')}</p>
    </div>
  );
}

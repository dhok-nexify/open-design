'use client';

import { useCallback, useEffect, useId, useMemo, useState } from 'react';
import { Select } from '@open-design/components';
import { isNextoreTier, type AgentInfo, type NextoreTier } from '@open-design/contracts';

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
  const { models, status } = useNextoreModelCatalog();
  const modelHintId = useId();
  const modelErrorId = useId();
  const runtimeHintId = useId();

  const [modelKey, setModelKey] = useState<string>(() =>
    projectId ? readStoredNextoreModelKeyForProject(projectId) : readStoredNextoreModelKey(),
  );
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
    setModelKey(next);
    persistModel(next);
    if (isNextoreTier(next)) {
      setTier(next);
    }
  }, [persistModel]);

  const chooseTier = useCallback((next: NextoreTier) => {
    setTier(next);
    setModelKey(next);
    persistModel(next);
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
  const presets = visibleModels.filter((model) => model.source === 'preset');
  const catalog = visibleModels.filter((model) => model.source !== 'preset');
  const runtimeLoading = agentsLoading || agentsRefreshing;

  return (
    <div className={styles.panel} data-testid="nextore-execution">
      <p className={styles.scope} data-testid="nextore-execution-scope">
        {t(projectId ? 'nextoreExecution.scopeProject' : 'nextoreExecution.scopeDefault')}
      </p>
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
          onChange={(event) => chooseModel(event.target.value)}
          data-testid="nextore-execution-model"
        >
          <optgroup label={t('nextoreExecution.modelPresets')}>
            {presets.map((model) => (
              <option key={model.modelKey} value={model.modelKey}>{model.name}</option>
            ))}
          </optgroup>
          {catalog.length > 0 ? (
            <optgroup label={t('nextoreExecution.modelCatalog')}>
              {catalog.map((model) => (
                <option key={model.modelKey} value={model.modelKey}>{model.name}</option>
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

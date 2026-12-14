'use client';

import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  isNextoreTier,
  nextoreModelSelectionValue,
  parseNextoreModelSelection,
  type AgentInfo,
  type NextoreTier,
} from '@open-design/contracts';

import { useT } from '../i18n';
import { AgentIcon } from '../components/AgentIcon';
import { Icon } from '../components/Icon';
import {
  AGENT_SHORT_DESCRIPTIONS,
  cleanAgentVersionLabel,
  nextoreAgentDisplayName,
} from '../components/agent-descriptions';
import { nextoreModelLabel, useNextoreModelCatalog, withSelectedModel } from './model-catalog';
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
import {
  loadNextorePreferences,
  saveNextoreMemberPreference,
  saveNextoreWorkspacePreference,
  type NextoreRunPreference,
} from './preferences';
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
  /**
   * Workspace the Home default would be read for, and its display name. The
   * caller supplies them: this page stays testable and does not reach into a
   * global store for an identity it is only showing.
   */
  workspaceId?: number | null;
  workspaceName?: string | null;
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
  workspaceId = null,
  workspaceName = null,
}: NextoreExecutionSettingsProps) {
  const t = useT();
  const { models, status } = useNextoreModelCatalog(activeAgentId);
  const modelHintId = useId();
  const modelErrorId = useId();
  const runtimeHintId = useId();
  const runtimeGroupLabelId = useId();

  const [modelKey, setModelKey] = useState<string>(() =>
    projectId ? readStoredNextoreModelKeyForProject(projectId) : readStoredNextoreModelKey(),
  );
  const [needsReselect, setNeedsReselect] = useState(false);
  const [tier, setTier] = useState<NextoreTier>(() =>
    projectId ? readStoredNextoreTierForProject(projectId) : readStoredNextoreTier(),
  );
  // Only a member action pins a personal default. Hydrating from the daemon
  // must not count, or the first visit would outrank the workspace default for
  // everyone who has never chosen.
  const memberTouched = useRef(false);
  const [workspaceDefault, setWorkspaceDefault] = useState<{
    exists: boolean;
    canManage: boolean;
    isTeam: boolean;
  }>({ exists: false, canManage: false, isTeam: false });
  const [teamSave, setTeamSave] = useState<{
    state: 'idle' | 'saving' | 'saved' | 'failed';
    message?: string;
  }>({ state: 'idle' });

  // A composer or another settings surface may change the preference while this
  // page is open; follow it so the visible choice is the one the next run uses.
  // Re-reading on `projectId` also covers a dialog that stays mounted while the
  // route moves between Home and a project.
  useEffect(() => {
    const read = () => {
      const storedTier = projectId
        ? readStoredNextoreTierForProject(projectId)
        : readStoredNextoreTier();
      const storedModel = projectId
        ? readStoredNextoreModelKeyForProject(projectId)
        : readStoredNextoreModelKey();
      const parsed = parseNextoreModelSelection(storedModel);
      // This page has no source choice any more. A preference saved while the
      // edition still offered external providers falls back to the tier on the
      // platform, so no run keeps pointing at a provider that no longer exists.
      if (parsed?.source === 'platform') {
        setModelKey(storedModel);
        setTier(isNextoreTier(parsed.modelKey) ? parsed.modelKey : storedTier);
        return;
      }
      const normalized = nextoreModelSelectionValue('platform', storedTier);
      setModelKey(storedModel ? normalized : '');
      setTier(storedTier);
      if (storedModel) {
        if (projectId) writeStoredNextoreModelKeyForProject(projectId, normalized);
        else writeStoredNextoreModelKey(normalized);
      }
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
    memberTouched.current = true;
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
    memberTouched.current = true;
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
  const inactiveRuntimes = useMemo(
    () => agents.filter((agent) => !agent.available && agent.id !== 'amr'),
    [agents],
  );
  const activeRuntimeReady = activeAgentId
    ? runtimes.some((agent) => agent.id === activeAgentId)
    : false;
  const visibleModels = withSelectedModel(
    models,
    modelKey,
    t('nextoreExecution.unavailable'),
  );
  const catalog = visibleModels.filter(
    (model) => model.source !== 'preset'
      && (model.providerSource ?? 'platform') === 'platform',
  );
  const platformModels = models.filter(
    (model) => model.source !== 'preset'
      && (model.providerSource ?? 'platform') === 'platform',
  );
  // Every run here is platform-funded, so a source picker only restated the
  // single option. The model dropdown earns its place only when the platform
  // offers a concrete model beyond the two tiers, or when a stored choice has
  // to be shown as no longer available.
  const showModelSelect = platformModels.length > 0 || needsReselect;
  const runtimeLoading = agentsLoading || agentsRefreshing;
  // What the two presets actually run on this installation. The server resolves
  // a tier to its configured model, so the page can name it instead of leaving
  // "Fast" as an unverifiable promise.
  // The line only earns its place when the platform can name a model the tier
  // resolves to. While the catalog only echoes the tier key back ("Fast ·
  // fast"), printing it would restate the label the member just read.
  const resolvedTiers = (() => {
    const named = models
      .filter((model) => model.modelKey === 'fast' || model.modelKey === 'expert')
      .map((model) => ({ model, label: nextoreModelLabel(model) }))
      .filter(({ model, label }) => label !== model.name.trim());
    if (named.length === 0) return null;
    return named.map(({ label }) => label).join('  ·  ');
  })();

  // A runtime change still decides which concrete models exist. A stored choice
  // the platform no longer offers is cleared, so the member picks again instead
  // of silently running something else.
  useEffect(() => {
    if (status !== 'ready' || !modelKey) return;
    const current = parseNextoreModelSelection(modelKey);
    if (!current) return;
    if (current.source !== 'platform' || isNextoreTier(current.modelKey)) return;
    const exists = models.some(
      (model) => model.modelKey === current.modelKey && model.available !== false,
    );
    if (!exists) {
      setModelKey('');
      setNeedsReselect(true);
    }
  }, [status, models, modelKey]);

  const currentPreference = useCallback((): NextoreRunPreference | null => {
    const parsed = parseNextoreModelSelection(modelKey);
    if (!parsed) return null;
    return {
      ...(activeAgentId ? { agentId: activeAgentId } : {}),
      modelSource: parsed.source,
      modelKey: parsed.modelKey,
      ...(parsed.source === 'platform' && isNextoreTier(parsed.modelKey)
        ? { tier: parsed.modelKey }
        : {}),
    };
  }, [activeAgentId, modelKey]);

  // A member choice is mirrored to the daemon so it follows the person to
  // another device. Only a choice counts: writing on every read would leave the
  // workspace default with nobody ever inheriting it.
  useEffect(() => {
    if (projectId !== null || !memberTouched.current) return;
    const preference = currentPreference();
    if (!preference) return;
    void saveNextoreMemberPreference(preference);
  }, [projectId, modelKey, currentPreference]);

  // Adopt the member default, or the workspace default when this member has
  // never chosen. Anything the current runtime cannot honour is then cleared by
  // the validity check above, which forces an explicit reselect instead of
  // silently running a stale choice.
  useEffect(() => {
    if (projectId !== null) return;
    let cancelled = false;
    void (async () => {
      const bundle = await loadNextorePreferences(workspaceId);
      if (cancelled || !bundle) return;
      setWorkspaceDefault({
        exists: Boolean(bundle.workspace?.modelKey),
        canManage: bundle.canManageWorkspace === true,
        isTeam: bundle.workspaceIsTeam === true,
      });
      const effective = bundle.personal ?? bundle.workspace;
      if (!effective?.modelSource || !effective.modelKey) return;
      const incoming = nextoreModelSelectionValue(effective.modelSource, effective.modelKey);
      if (incoming === readStoredNextoreModelKey()) return;
      setModelKey(incoming);
      writeStoredNextoreModelKey(incoming);
      if (effective.modelSource === 'platform' && isNextoreTier(effective.modelKey)) {
        setTier(effective.modelKey);
      }
    })();
    return () => { cancelled = true; };
  }, [projectId, workspaceId]);

  const publishTeamDefault = useCallback(async () => {
    if (workspaceId === null) return;
    const preference = currentPreference();
    if (!preference) return;
    setTeamSave({ state: 'saving' });
    const result = await saveNextoreWorkspacePreference(workspaceId, preference);
    setTeamSave(result.ok
      ? { state: 'saved' }
      : { state: 'failed', message: result.message });
    if (result.ok) setWorkspaceDefault((current) => ({ ...current, exists: true }));
  }, [currentPreference, workspaceId]);

  return (
    <div className={styles.panel} data-testid="nextore-execution">
      <p className={styles.scope} data-testid="nextore-execution-scope">
        {t(projectId ? 'nextoreExecution.scopeProject' : 'nextoreExecution.scopeDefault')}
      </p>
      {/* Runtime first: it decides which sources and models exist at all. The
          card grammar is the upstream one and the selected card opens the same
          model config strip, so this page reads as the same product rather than
          a parallel design that happens to share a shell. */}
      <section className={styles.section}>
        <div className="agent-group">
          <div className="agent-group-head">
            <h4 id={runtimeGroupLabelId}>
              {t('settings.agentInstalledGroup', { count: runtimes.length })}
            </h4>
            <div className="agent-group-head-actions">
              {onRefreshAgents ? (
                <button
                  type="button"
                  className={
                    'ghost icon-btn settings-rescan-btn agent-group-rescan-btn'
                    + (agentsRefreshing ? ' loading' : '')
                  }
                  onClick={onRefreshAgents}
                  disabled={!daemonLive || agentsRefreshing}
                >
                  {agentsRefreshing ? t('settings.rescanRunning') : t('settings.rescan')}
                </button>
              ) : null}
            </div>
          </div>
          <p id={runtimeHintId} className={styles.hint}>{t('nextoreExecution.runtimeNote')}</p>
          {runtimeLoading && runtimes.length === 0 ? (
            <p className={styles.empty} role="status">{t('settings.rescanRunning')}</p>
          ) : runtimes.length === 0 ? (
            <p className={styles.empty}>{t('nextoreExecution.runtimeEmpty')}</p>
          ) : (
            <div
              className="agent-grid agent-grid-installed"
              role="group"
              aria-labelledby={runtimeGroupLabelId}
              aria-describedby={runtimeHintId}
            >
              {runtimes.map((agent) => {
                const active = agent.id === activeAgentId;
                const name = nextoreAgentDisplayName(agent);
                const tagline = AGENT_SHORT_DESCRIPTIONS[agent.id];
                const versionLabel = cleanAgentVersionLabel(agent.name || agent.id, agent.version);
                return (
                  <div
                    key={agent.id}
                    className={'agent-card agent-card-installed' + (active ? ' active' : '')}
                    role="group"
                    aria-label={name}
                    data-testid={'nextore-execution-runtime-' + agent.id}
                  >
                    <div className="agent-card-main">
                      <button
                        type="button"
                        className="agent-card-select"
                        onClick={() => onAgentChange?.(agent.id)}
                        disabled={!onAgentChange}
                        aria-pressed={active}
                        data-testid={'nextore-execution-runtime-select-' + agent.id}
                      >
                        <AgentIcon id={agent.id} size={30} />
                        <div className="agent-card-body">
                          <div className="agent-card-name">
                            <span className="agent-card-title">{name}</span>
                            {tagline ? (
                              <>
                                <span className="agent-card-name-divider" aria-hidden="true">
                                  ·
                                </span>
                                <span className="agent-card-tagline">{tagline}</span>
                              </>
                            ) : null}
                          </div>
                          {versionLabel ? (
                            <div className="agent-card-meta">{versionLabel}</div>
                          ) : null}
                        </div>
                        {/* One control per card: the row itself is the button, so
                            the affordance is a label, not a nested button. */}
                        <span
                          className="agent-card-state"
                          data-active={active ? 'true' : 'false'}
                          aria-hidden="true"
                        >
                          {active ? t('nextoreExecution.runtimeInUse') : t('nextoreExecution.cardUse')}
                        </span>
                      </button>
                    </div>
                    {active ? (
                      <div className="agent-card-config">
                        <div className={styles.configRow}>
                          <div className="field">
                            {/* The fieldset's legend already names this group
                                for assistive tech. */}
                            <span className="field-label" aria-hidden="true">
                              {t('nextoreExecution.tierTitle')}
                            </span>
                            <TierToggle value={tier} onChange={chooseTier} />
                          </div>
                        </div>
                        {showModelSelect ? (
                          <label className="field">
                            <span className="field-label">
                              {t('nextoreExecution.modelTitle')}
                            </span>
                            <div className="agent-model-select-wrap">
                              <select
                                value={modelKey}
                                aria-describedby={
                                  status === 'error'
                                    ? modelHintId + ' ' + modelErrorId
                                    : modelHintId
                                }
                                disabled={visibleModels.length === 0}
                                onChange={(event) => chooseModel(event.target.value)}
                                data-testid="nextore-execution-model"
                              >
                                <option value="" disabled>{t('nextoreExecution.selectModel')}</option>
                                <option value={nextoreModelSelectionValue('platform', tier)}>
                                  {t('nextoreExecution.followTier', {
                                    tier: tier === 'fast' ? 'Fast' : 'Expert',
                                  })}
                                </option>
                                {catalog.length > 0 ? (
                                  <optgroup label={t('nextoreExecution.modelCatalog')}>
                                    {catalog.map((model) => (
                                      <option
                                        key={model.modelKey}
                                        value={nextoreModelSelectionValue('platform', model.modelKey)}
                                      >
                                        {nextoreModelLabel(model)}
                                      </option>
                                    ))}
                                  </optgroup>
                                ) : null}
                              </select>
                              <Icon name="chevron-down" size={12} className="agent-model-select-chevron" />
                            </div>
                          </label>
                        ) : null}
                        {resolvedTiers ? (
                          <p className={styles.hint}>
                            {t('nextoreExecution.resolvedTiers', { tiers: resolvedTiers })}
                          </p>
                        ) : null}
                        <p id={modelHintId} className={styles.hint}>{t('nextoreExecution.modelHint')}</p>
                        {needsReselect ? (
                          <p className={styles.warning} role="status">
                            {t('nextoreExecution.reselect')}
                          </p>
                        ) : null}
                        {status === 'error' ? (
                          <p id={modelErrorId} className={styles.warning} role="status">
                            {t('nextoreExecution.loadFailed')}
                          </p>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          )}
          {/* Declared but not ready runtimes stay reachable, the way upstream
              keeps them under a collapsed group: an administrator needs to see
              what is missing, a member should not be offered it. */}
          {inactiveRuntimes.length > 0 ? (
            <details className={styles.moreRuntimes}>
              <summary>
                {t('settings.agentInstallGroup', { count: inactiveRuntimes.length })}
              </summary>
              <ul className={styles.runtimeList} role="list">
                {inactiveRuntimes.map((agent) => (
                  <li key={agent.id} className={styles.runtimeRow}>
                    <span className={styles.runtimeName}>{agent.name || agent.id}</span>
                    <span className={styles.runtimeMeta}>
                      {agent.diagnostics?.[0]?.message ?? t('nextoreExecution.unavailable')}
                    </span>
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
          {activeAgentId && !activeRuntimeReady && !runtimeLoading ? (
            <p className={styles.warning} role="status">
              {t('nextoreExecution.runtimeUnavailable')}
            </p>
          ) : null}
        </div>
      </section>

      {/* The team default is a shared object, so it is named as one: whose
          workspace it is, who may change it, and that a member choice wins over
          it for that member. */}
      {projectId === null && workspaceId !== null && workspaceDefault.isTeam ? (
        <section className="settings-section-card">
          <h3 className={styles.title}>{t('nextoreExecution.workspaceDefaultTitle')}</h3>
          <p className={styles.hint}>
            {workspaceDefault.exists
              ? t('nextoreExecution.workspaceDefaultBody', { name: workspaceName ?? '' })
              : t('nextoreExecution.workspaceDefaultNone', { name: workspaceName ?? '' })}
          </p>
          {workspaceDefault.canManage ? (
            <>
              <button
                type="button"
                className={styles.rescan}
                onClick={() => void publishTeamDefault()}
                disabled={teamSave.state === 'saving' || !modelKey}
                data-testid="nextore-team-default-save"
              >
                {teamSave.state === 'saving'
                  ? t('settings.rescanRunning')
                  : t('nextoreExecution.workspaceDefaultSave')}
              </button>
              {teamSave.state === 'saved' ? (
                <p className={styles.hint} role="status">
                  {t('nextoreExecution.workspaceDefaultSaved')}
                </p>
              ) : null}
              {teamSave.state === 'failed' ? (
                <p className={styles.warning} role="status">
                  {teamSave.message ?? t('nextoreExecution.workspaceDefaultFailed')}
                </p>
              ) : null}
            </>
          ) : (
            <p className={styles.hint}>{t('nextoreExecution.workspaceDefaultManagerOnly')}</p>
          )}
        </section>
      ) : null}

      {/* Administrators need the whole inventory to decide what to grant;
          members get nothing, because the daemon refuses the read. */}
      <RuntimeCatalogue />

      <p className={styles.note}>{t('nextoreExecution.credentialsNote')}</p>
    </div>
  );
}

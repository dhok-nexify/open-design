'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

import { Icon } from '../components/Icon';
import { nextoreAgentDisplayName } from '../components/agent-descriptions';
import { useT } from '../i18n';
import { nextoreSourceReasonText } from './source-reason';
import styles from './RuntimeCatalogue.module.css';

interface SourceSupport {
  available: boolean;
  reason?: string;
}

interface RuntimeRow {
  agentId: string;
  name: string;
  bin: string;
  exposed: boolean;
  protocol: string | null;
  grantedSources: string[];
  capability: { platform: SourceSupport; external: SourceSupport };
  blockers: string[];
  installed: boolean | null;
  version: string | null;
  installable: { packageSpec: string } | null;
}

interface InstallJob {
  id: string;
  agentId: string;
  packageSpec: string;
  status: 'running' | 'succeeded' | 'failed';
  message: string;
  binaryPath: string | null;
}

type CatalogueState = 'loading' | 'ready' | 'hidden' | 'error';

const POLL_MS = 1500;
const POLL_LIMIT_MS = 6 * 60_000;

/**
 * Administrator view of every upstream CLI.
 *
 * The picker answers "what can I run"; an administrator needs the opposite
 * question - what exists, what has been granted, what would actually work if
 * it were granted, and what is installed right now. Installed state costs a
 * subprocess per CLI, so it is opt-in rather than paid on every page load, and
 * an install is only offered for a package the administrator pinned in policy.
 */
export function RuntimeCatalogue() {
  const t = useT();
  const [rows, setRows] = useState<readonly RuntimeRow[]>([]);
  const [state, setState] = useState<CatalogueState>('loading');
  const [probed, setProbed] = useState(false);
  const [jobs, setJobs] = useState<Record<string, InstallJob>>({});
  const pollTimers = useRef<Record<string, number>>({});

  const load = useCallback(async (withProbe: boolean) => {
    setState('loading');
    try {
      const response = await fetch(
        '/api/designer/runtimes' + (withProbe ? '?probe=1' : ''),
        { headers: { accept: 'application/json' } },
      );
      // A refusal means this viewer is not a Designer administrator. The block
      // is theirs to act on, so it is absent rather than an error they cannot fix.
      if (response.status === 401 || response.status === 403) {
        setState('hidden');
        return;
      }
      if (!response.ok) {
        setState('error');
        return;
      }
      const body = await response.json() as { rows?: unknown; probed?: boolean };
      setRows(Array.isArray(body.rows) ? body.rows as RuntimeRow[] : []);
      setProbed(body.probed === true);
      setState('ready');
    } catch {
      setState('error');
    }
  }, []);

  useEffect(() => {
    void load(false);
    const timers = pollTimers.current;
    return () => {
      Object.values(timers).forEach((id) => window.clearInterval(id));
    };
  }, [load]);

  const trackJob = useCallback((job: InstallJob) => {
    setJobs((current) => ({ ...current, [job.agentId]: job }));
    if (job.status !== 'running' || pollTimers.current[job.agentId]) return;
    const started = Date.now();
    const timer = window.setInterval(async () => {
      if (Date.now() - started > POLL_LIMIT_MS) {
        window.clearInterval(timer);
        delete pollTimers.current[job.agentId];
        setJobs((current) => ({
          ...current,
          [job.agentId]: { ...job, status: 'failed', message: 'The install stopped reporting. Check the host, then retry.' },
        }));
        return;
      }
      try {
        const response = await fetch('/api/designer/runtimes/install/' + encodeURIComponent(job.id));
        if (!response.ok) return;
        const body = await response.json() as { job?: InstallJob };
        if (!body.job) return;
        setJobs((current) => ({ ...current, [job.agentId]: body.job as InstallJob }));
        if (body.job.status !== 'running') {
          window.clearInterval(timer);
          delete pollTimers.current[job.agentId];
          void load(true);
        }
      } catch {
        // A transient poll failure keeps the job running; the next tick retries.
      }
    }, POLL_MS);
    pollTimers.current[job.agentId] = timer;
  }, [load]);

  const install = useCallback(async (row: RuntimeRow) => {
    const packageSpec = row.installable?.packageSpec;
    if (!packageSpec) return;
    setJobs((current) => ({
      ...current,
      [row.agentId]: {
        id: 'pending',
        agentId: row.agentId,
        packageSpec,
        status: 'running',
        message: 'Starting…',
        binaryPath: null,
      },
    }));
    try {
      const response = await fetch(
        '/api/designer/runtimes/' + encodeURIComponent(row.agentId) + '/install',
        { method: 'POST', headers: { accept: 'application/json' } },
      );
      const body = await response.json() as { job?: InstallJob; message?: string };
      if (!response.ok || !body.job) {
        setJobs((current) => ({
          ...current,
          [row.agentId]: {
            id: 'failed',
            agentId: row.agentId,
          packageSpec,
            status: 'failed',
            message: body.message ?? 'The install could not be started.',
            binaryPath: null,
          },
        }));
        return;
      }
      trackJob(body.job);
    } catch {
      setJobs((current) => ({
        ...current,
        [row.agentId]: {
          id: 'failed',
          agentId: row.agentId,
        packageSpec,
          status: 'failed',
          message: 'The install could not be started.',
          binaryPath: null,
        },
      }));
    }
  }, [trackJob]);

  if (state === 'hidden') return null;

  const exposedCount = rows.filter((row) => row.exposed).length;
  const readyCount = rows.filter(
    (row) => row.capability.platform.available || row.capability.external.available,
  ).length;

  return (
    /* Secondary information for the one role that can act on it, folded away
       so the member's runtime and model choice stays the page's subject. The
       installed state costs a subprocess per CLI, so it is probed when an
       administrator opens the block rather than on every page load. */
    <details
      className="agent-install-collapse"
      data-testid="nextore-runtime-catalogue"
      onToggle={(event) => {
        if (!event.currentTarget.open || probed || state === 'loading') return;
        void load(true);
      }}
    >
      <summary className="agent-install-collapse-summary">
        <span>{t('nextoreExecution.runtimeInventory')}</span>
        <span className={styles.summaryMeta}>
          {t('nextoreExecution.runtimeInventoryMeta', {
            exposed: exposedCount,
            total: rows.length,
            ready: readyCount,
          })}
        </span>
      </summary>
      <div className={styles.body}>
        <p className={styles.hint}>{t('nextoreExecution.runtimeInventoryHint')}</p>
        <div className={styles.actions}>
          <button
            type="button"
            className={styles.refresh}
            onClick={() => void load(true)}
            disabled={state === 'loading'}
          >
            {state === 'loading'
              ? t('nextoreExecution.runtimeCheckRunning')
              : t('nextoreExecution.runtimeCheckInstalled')}
          </button>
        </div>

        {state === 'loading' && rows.length === 0 ? (
          <p className={styles.state} role="status">{t('common.loading')}</p>
        ) : state === 'error' ? (
          <p className={styles.state} role="status">{t('nextoreExecution.loadFailed')}</p>
        ) : (
          <ul className={styles.list} role="list">
            {rows.map((row) => (
              <li
                key={row.agentId}
                className={styles.row}
                data-testid={'nextore-runtime-row-' + row.agentId}
              >
                <span className={styles.identity}>
                  <span className={styles.runtime}>{nextoreAgentDisplayName({ id: row.agentId, name: row.name })}</span>
                  <span className={styles.runtimeMeta}>{row.bin}</span>
                </span>
                <span className={styles.badges}>
                  <span
                    className={styles.badge}
                    data-tone={row.exposed ? 'on' : 'off'}
                    title={
                      row.exposed
                        ? undefined
                        : nextoreSourceReasonText('not_granted', t) ?? undefined
                    }
                  >
                    {row.exposed
                      ? t('nextoreExecution.runtimeExposed')
                      : t('nextoreExecution.runtimeNotExposed')}
                  </span>
                  <SourceBadge support={row.capability.platform} label={t('nextoreExecution.modePlatform')} />
                  <SourceBadge
                    support={row.capability.external}
                    label={t('nextoreExecution.externalProvider')}
                  />
                  <InstalledCell row={row} job={jobs[row.agentId]} onInstall={() => void install(row)} />
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </details>
  );
}

function SourceBadge({ support, label }: { support: SourceSupport | undefined; label: string }) {
  const t = useT();
  const available = support?.available === true;
  const reason = support?.reason
    ? nextoreSourceReasonText(support.reason, t) ?? undefined
    : undefined;
  return (
    <span
      className={styles.badge}
      data-tone={available ? 'on' : 'off'}
      title={reason}
    >
      {available ? null : <Icon name="minus" size={11} />}
      {label}
    </span>
  );
}

function InstalledCell({
  row,
  job,
  onInstall,
}: {
  row: RuntimeRow;
  job: InstallJob | undefined;
  onInstall: () => void;
}) {
  const t = useT();
  if (job && job.status === 'running') {
    return <span className={styles.stateInline}>{job.message}</span>;
  }
  if (job && job.status === 'failed') {
    return (
      <span className={styles.badge} data-tone="warn" title={job.message}>
        <Icon name="alert-triangle" size={11} />
        {t('nextoreExecution.runtimeInstallFailed')}
      </span>
    );
  }
  if (row.installed === null) {
    return (
      <span className={styles.badge} data-tone="unknown">
        {t('nextoreExecution.runtimeInstallUnknown')}
      </span>
    );
  }
  if (row.installed) {
    return (
      <span className={styles.badge} data-tone="on">
        {row.version
          ? t('nextoreExecution.runtimeInstalledVersion', { version: row.version })
          : t('nextoreExecution.runtimeInstalled')}
      </span>
    );
  }
  if (!row.installable) {
    return (
      <span
        className={styles.badge}
        data-tone="off"
        title={t('nextoreExecution.runtimeNoPinnedPackage')}
      >
        {t('nextoreExecution.runtimeNotInstalled')}
      </span>
    );
  }
  return (
    <span className={styles.installCell}>
      <button type="button" className={styles.install} onClick={onInstall}>
        {t('nextoreExecution.runtimeInstall')}
      </button>
      <span className={styles.runtimeMeta}>{row.installable.packageSpec}</span>
    </span>
  );
}

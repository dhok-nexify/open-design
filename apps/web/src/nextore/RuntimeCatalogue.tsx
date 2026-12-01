'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

import { Icon } from '../components/Icon';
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

  return (
    <section className={styles.panel} data-testid="nextore-runtime-catalogue">
      <div className={styles.head}>
        <div>
          <h3 className={styles.title}>Runtime inventory</h3>
          <p className={styles.hint}>
            Every CLI this Designer build knows about, with the grant and the source that
            would serve it. Enabling a runtime happens on the NexTore Designer settings Agent
            tab; installing is offered only for a package the administrator pinned there.
          </p>
        </div>
        <div className={styles.actions}>
          <button
            type="button"
            className={styles.secondary}
            onClick={() => void load(true)}
            disabled={state === 'loading'}
          >
            Check installed
          </button>
          <button
            type="button"
            className={styles.refresh}
            onClick={() => void load(probed)}
            disabled={state === 'loading'}
          >
            {state === 'loading' ? 'Loading…' : t('settings.rescan')}
          </button>
        </div>
      </div>

      {state === 'loading' && rows.length === 0 ? (
        <p className={styles.state} role="status">Loading the runtime inventory…</p>
      ) : state === 'error' ? (
        <p className={styles.state} role="status">{t('nextoreExecution.loadFailed')}</p>
      ) : (
        <table className={styles.table} aria-label="Runtime inventory">
          <thead>
            <tr>
              <th scope="col">CLI</th>
              <th scope="col">Exposed</th>
              <th scope="col">Platform models</th>
              <th scope="col">External provider</th>
              <th scope="col">Installed</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.agentId} data-testid={'nextore-runtime-row-' + row.agentId}>
                <td>
                  <div className={styles.runtime}>{row.name}</div>
                  <div className={styles.runtimeMeta}>
                    {row.bin}{row.protocol ? ' / ' + row.protocol : ''}
                  </div>
                </td>
                <td>
                  {row.exposed ? t('nextoreExecution.runtimeInUse') : 'no'}
                  {!row.exposed && row.blockers.includes('not_granted') ? (
                    <span className={styles.reason}>{nextoreSourceReasonText('not_granted')}</span>
                  ) : null}
                </td>
                <td><SourceCell support={row.capability.platform} /></td>
                <td><SourceCell support={row.capability.external} /></td>
                <td>
                  <InstalledCell row={row} job={jobs[row.agentId]} onInstall={() => void install(row)} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

function SourceCell({ support }: { support: SourceSupport | undefined }) {
  const available = support?.available === true;
  const reason = support?.reason;
  return (
    <span className={available ? styles.yes : styles.no}>
      {available ? 'yes' : 'no'}
      {!available && reason ? (
        <span className={styles.reason}>
          <Icon name="alert-triangle" size={11} /> {nextoreSourceReasonText(reason)}
        </span>
      ) : null}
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
  if (job && job.status === 'running') {
    return <span className={styles.stateInline}>{job.message}</span>;
  }
  if (job && job.status === 'failed') {
    return (
      <span className={styles.reason}>
        <Icon name="alert-triangle" size={11} /> {job.message}
      </span>
    );
  }
  if (row.installed === null) {
    return <span className={styles.no}>unknown — check installed</span>;
  }
  if (row.installed) {
    return <span className={styles.yes}>yes{row.version ? ' · ' + row.version : ''}</span>;
  }
  if (!row.installable) {
    return (
      <span className={styles.no}>
        no
        <span className={styles.reason}>
          No pinned package is allowed for this runtime. Add one on the NexTore Designer
          settings Agent tab, or install it on the host.
        </span>
      </span>
    );
  }
  return (
    <span className={styles.installCell}>
      <button type="button" className={styles.install} onClick={onInstall}>
        Install
      </button>
      <span className={styles.runtimeMeta}>{row.installable.packageSpec}</span>
    </span>
  );
}

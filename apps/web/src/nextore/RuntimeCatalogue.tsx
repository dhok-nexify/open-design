'use client';

import { useCallback, useEffect, useState } from 'react';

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
  docsUrl?: string;
  exposed: boolean;
  protocol: string | null;
  grantedSources: string[];
  capability: { platform: SourceSupport; external: SourceSupport };
  blockers: string[];
}

type CatalogueState = 'loading' | 'ready' | 'hidden' | 'error';

/**
 * Administrator view of every upstream CLI.
 *
 * The picker answers "what can I run"; an administrator needs the opposite
 * question - what exists, what has been granted, and what would actually work
 * if it were granted. The daemon answers that, and a non-administrator gets a
 * refusal that hides this block instead of an error they cannot act on.
 */
export function RuntimeCatalogue() {
  const t = useT();
  const [rows, setRows] = useState<readonly RuntimeRow[]>([]);
  const [state, setState] = useState<CatalogueState>('loading');

  const load = useCallback(async () => {
    setState('loading');
    try {
      const response = await fetch('/api/designer/runtimes', {
        headers: { accept: 'application/json' },
      });
      if (response.status === 401 || response.status === 403) {
        setState('hidden');
        return;
      }
      if (!response.ok) {
        setState('error');
        return;
      }
      const body = await response.json() as { rows?: unknown };
      setRows(Array.isArray(body.rows) ? body.rows as RuntimeRow[] : []);
      setState('ready');
    } catch {
      setState('error');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  if (state === 'hidden') return null;

  return (
    <section className={styles.panel} data-testid="nextore-runtime-catalogue">
      <div className={styles.head}>
        <div>
          <h3 className={styles.title}>Runtime inventory</h3>
          <p className={styles.hint}>
            Every CLI this Designer build knows about, with the grant and the
            source that would serve it. Enabling a runtime happens on the
            NexTore Designer settings Agent tab; this page says what that grant
            would actually buy.
          </p>
        </div>
        <button
          type="button"
          className={styles.refresh}
          onClick={() => void load()}
          disabled={state === 'loading'}
        >
          {state === 'loading' ? 'Loading…' : t('settings.rescan')}
        </button>
      </div>

      {state === 'loading' && rows.length === 0 ? (
        // Reading the inventory spawns nothing, so it must not borrow the
        // wording of a PATH scan that does.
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
                    <span className={styles.reason}>
                      {nextoreSourceReasonText('not_granted')}
                    </span>
                  ) : null}
                </td>
                <td>
                  <SourceCell support={row.capability.platform} />
                </td>
                <td>
                  <SourceCell support={row.capability.external} />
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

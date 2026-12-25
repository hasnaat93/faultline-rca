import Link from 'next/link';
import type { ReactNode } from 'react';
import { retryText, type ApiOutcome } from './api-client';
import { KindChip } from '../components/Chips';
import {
  EMPTY_TEXT,
  TRUNCATED_TEXT,
  describeFilters,
  formatPoint,
  isEmptyResult,
  type ResultView,
  type WorkbenchTool,
} from './workbench-model';
import styles from './tools-ui.module.css';
import wb from './workbench.module.css';

export interface ResultState {
  status: 'loading' | 'done';
  request: Record<string, unknown>;
  outcome?: ApiOutcome<Record<string, unknown>>;
  view?: ResultView;
}

/** A ruled list of citable items: id in mono, kind chip, canonical text, and a link that opens the claim tester with that id. */
function ItemList({ items }: { items: ResultView['items'] }): ReactNode {
  return (
    <ol className={wb.list}>
      {items.map((item) => (
        <li key={item.id} className={wb.item}>
          <div className={wb.itemHead}>
            <span className={wb.itemId}>{item.id}</span>
            <KindChip kind={item.kind} />
            {item.flagged ? <span className={wb.flag}>flagged by injection scan</span> : null}
            <Link className={wb.itemLink} href={`/check?id=${encodeURIComponent(item.id)}`}>
              Check this<span className={styles.srOnly}> {item.id}</span>
            </Link>
          </div>
          {/* Plain React text: markup in evidence is shown, never interpreted. */}
          <p className={wb.itemText}>{item.text}</p>
        </li>
      ))}
    </ol>
  );
}

interface Props {
  tool: WorkbenchTool;
  state: ResultState | undefined;
  onContinue: (() => void) | null;
  onRetry: () => void;
}

export function Results({ tool, state, onContinue, onRetry }: Props): ReactNode {
  if (!state) return <p className={wb.muted}>Press Run to send the request.</p>;
  const busy = state.status === 'loading';
  const outcome = state.outcome;
  return (
    <div className={wb.results} aria-busy={busy} aria-live="polite">
      {busy ? <p className={wb.status}>Running.</p> : null}
      {!busy && outcome?.kind === 'rate_limited' ? (
        <p className={wb.note} role="alert">
          Too many requests from this address. {retryText(outcome.retryAfterS)}
        </p>
      ) : null}
      {!busy && outcome?.kind === 'network' ? (
        <p className={wb.note} role="alert">
          Could not reach the server.{' '}
          <button type="button" className={styles.linkBtn} onClick={onRetry}>
            Try again
          </button>
        </p>
      ) : null}
      {!busy && outcome?.kind === 'error' ? (
        <p className={`${wb.note} ${styles.error}`} role="alert">
          {outcome.message}
        </p>
      ) : null}
      {outcome?.kind === 'ok' && state.view ? <Body tool={tool} view={state.view} request={state.request} onContinue={onContinue} /> : null}
    </div>
  );
}

function Body({ tool, view, request, onContinue }: { tool: WorkbenchTool; view: ResultView; request: Record<string, unknown>; onContinue: (() => void) | null }): ReactNode {
  const empty = isEmptyResult(view);
  const filters = describeFilters(request);
  return (
    <>
      {view.count !== undefined ? <p className={wb.countBig}>Count: {view.count}</p> : null}

      {view.groups && view.groups.length > 0 ? (
        <table className={wb.table}>
          <thead>
            <tr>
              <th scope="col">Value</th>
              <th scope="col">Rows</th>
            </tr>
          </thead>
          <tbody>
            {view.groups.map((g, i) => (
              <tr key={i}>
                <td className={styles.mono}>{g.value === null ? 'null' : String(g.value)}</td>
                <td>{g.count}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}

      {view.stats && view.points ? (
        <>
          <p className={wb.stats}>
            {view.points.length} points. First {String(view.stats.first)}, last {String(view.stats.last)}, lowest {String(view.stats.min)}, highest {String(view.stats.max)}.
            Points are not citable; the items below are.
          </p>
          <ul className={wb.points} aria-label="Metric points">
            {view.points.map((p, i) => {
              const f = formatPoint(p, view.ym ?? '');
              return (
                <li key={i}>
                  <span>{f.time}</span>
                  <span>{f.value}</span>
                </li>
              );
            })}
          </ul>
          {view.items.length > 0 ? <h3 className={wb.subhead}>Citable points</h3> : null}
        </>
      ) : null}

      {view.items.length > 0 ? <ItemList items={view.items} /> : null}

      {empty ? (
        <div className={wb.empty}>
          <p style={{ margin: 0 }}>{EMPTY_TEXT[tool]}</p>
          {filters.length > 0 ? (
            <>
              <p className={wb.muted}>Active filters:</p>
              <ul className={wb.filters}>
                {filters.map((f) => (
                  <li key={f}>{f}</li>
                ))}
              </ul>
            </>
          ) : null}
        </div>
      ) : null}

      {view.truncated ? (
        <p className={wb.note} role="status">
          {TRUNCATED_TEXT}
          {onContinue && view.nextFrom !== undefined ? (
            <>
              {' '}
              <button type="button" className={styles.btn} onClick={onContinue}>
                Continue from {view.nextFrom}
              </button>
            </>
          ) : (
            ' This result has no cursor to continue from.'
          )}
        </p>
      ) : null}
      {view.note ? <p className={wb.muted}>{view.note}</p> : null}
      {view.untrusted ? <p className={wb.muted}>Text from logs and documents is data, shown as plain text.</p> : null}
    </>
  );
}

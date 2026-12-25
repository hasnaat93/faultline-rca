'use client';

import { useId, useRef, useState } from 'react';
import type { RunSummary } from '../api-types';
import { formatCost, formatTokens } from '../ui-lib/format';
import { useOverflow } from '../ui-lib/hooks';
import { ReplayWithout } from './ReplayWithout';
import { runOptionText } from '../ui-lib/runs';

export interface IncidentBarProps {
  runs: readonly RunSummary[];
  runId: string;
  incidentId: string;
  title: string;
  /** The reporter's message, or null if the id is unknown. */
  message: string | null;
  onSelectRun: (id: string) => void;
  onReplay: (drop?: readonly string[]) => void;
  /** Evidence ids the RCA of this run cites; offered for "Replay without some evidence". */
  citedIds?: readonly string[];
  replaying: boolean;
  /** Result of the last replay, announced politely. */
  replayNote: string | null;
}

/** Incident id and title, the reporter's message (two lines, expandable), the run selector and the provenance line with the Replay button. */
export function IncidentBar({ runs, runId, incidentId, title, message, onSelectRun, onReplay, citedIds = [], replaying, replayNote }: IncidentBarProps) {
  const [open, setOpen] = useState(false);
  const msgRef = useRef<HTMLParagraphElement>(null);
  const overflow = useOverflow(msgRef, message);
  const msgId = useId();
  const selectId = useId();
  const meta = runs.find((r) => r.run_id === runId)?.meta;
  return (
    <section className="incident" aria-label="Incident">
      <div className="incident-head">
        <span className="incident-id">{incidentId}</span>
        <h1 className="incident-title">{title}</h1>
      </div>
      {message && (
        <div className="reporter">
          <p ref={msgRef} id={msgId} className={`reporter-message${open ? '' : ' clamp-2'}`}>
            {message}
          </p>
          {(overflow || open) && (
            <button type="button" className="link-button" aria-expanded={open} aria-controls={msgId} onClick={() => setOpen((v) => !v)}>
              {open ? 'Show less' : 'Show the full message'}
            </button>
          )}
        </div>
      )}
      <div className="run-controls">
        <label htmlFor={selectId} className="run-label">
          Run
        </label>
        <select id={selectId} className="select" value={runId} onChange={(e) => onSelectRun(e.target.value)}>
          {runs.map((r) => (
            <option key={r.run_id} value={r.run_id}>
              {runOptionText(r)}
            </option>
          ))}
        </select>
        <button type="button" className="button primary" onClick={() => onReplay()} disabled={replaying} aria-busy={replaying}>
          {replaying ? 'Replaying' : 'Replay'}
        </button>
      </div>
      <div className="provenance">
        <p className="provenance-label">Recorded model decisions, live tools</p>
        {meta && (
          <dl className="provenance-facts">
            <div>
              <dt>Model</dt>
              <dd>{meta.model}</dd>
            </div>
            <div>
              <dt>Driver</dt>
              <dd>{meta.driver}</dd>
            </div>
            <div>
              <dt>Recorded</dt>
              <dd>{meta.recorded_at}</dd>
            </div>
            <div>
              <dt>Steps</dt>
              <dd>{meta.steps}</dd>
            </div>
            <div>
              <dt>Tokens</dt>
              <dd>
                {formatTokens(meta.tokens.input)} in, {formatTokens(meta.tokens.output)} out
              </dd>
            </div>
            <div>
              <dt>Cost</dt>
              <dd>{formatCost(meta.cost_usd)}</dd>
            </div>
          </dl>
        )}
        <p className="small muted provenance-note">The tools and the checker run again on every replay. Only the model's decisions are recorded.</p>
        <ReplayWithout key={runId} ids={citedIds} busy={replaying} onReplay={onReplay} />
        <p className="small replay-note" role="status" aria-live="polite">
          {replayNote}
        </p>
      </div>
    </section>
  );
}

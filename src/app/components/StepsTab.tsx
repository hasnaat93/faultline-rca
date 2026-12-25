import type { TraceCall, TraceStep } from '@/agent/types';
import { compactJson, prettyJson, shortHash } from '../ui-lib/format';

function hashStatus(call: TraceCall, step: TraceStep): string {
  if (call.diverged) return 'differs from recording';
  if (step.afterDivergence) return 'matches recording (after the first divergence)';
  return 'matches recording';
}

function CallRow({ call, step }: { call: TraceCall; step: TraceStep }) {
  const input = compactJson(call.input);
  return (
    <li className={`call decision-${call.decision}`}>
      <div className="call-head">
        <code className="tool-name">{call.name}</code>
        <span className={`chip decision-chip is-${call.decision}`}>{call.decision}</span>
        {call.isError && <span className="chip status-chip is-unaddressed">error result</span>}
      </div>
      <dl className="call-facts">
        <dt>Input</dt>
        <dd>
          <code className="input-json">{input.text}</code>
          {input.cut && (
            <details>
              <summary>Full input</summary>
              <pre className="evidence-text">{prettyJson(call.input)}</pre>
            </details>
          )}
        </dd>
        <dt>Result size</dt>
        <dd>{call.resultChars} characters</dd>
        <dt>Hash</dt>
        <dd>
          <code>{shortHash(call.resultHash)}</code> {hashStatus(call, step)}
        </dd>
      </dl>
    </li>
  );
}

/** The ordered steps of the run: role, the model's one-sentence note, and each tool call with its decision, result size and hash status. Step numbers are 1-based. */
export function StepsTab({ trace }: { trace: readonly TraceStep[] }) {
  if (trace.length === 0) return <p className="muted">The trace is empty: no step ran.</p>;
  return (
    <ol className="steps">
      {trace.map((s) => (
        <li key={s.seq} className={`step role-${s.role}${s.afterDivergence ? ' is-after-divergence' : ''}`}>
          <div className="step-head">
            <strong>Step {s.seq + 1}</strong>
            <span className="chip role-chip">{s.role}</span>
            <span className="muted small">{s.phase}</span>
            {s.afterDivergence && <span className="chip status-chip is-unaddressed">after divergence</span>}
          </div>
          <p className="step-note">{s.note}</p>
          {s.calls.length === 0 ? <p className="small muted">No tool call in this step.</p> : <ul className="calls">{s.calls.map((c) => <CallRow key={c.id} call={c} step={s} />)}</ul>}
        </li>
      ))}
    </ol>
  );
}

import type { ObjectionStatus, Review } from '@/rca/model';
import type { ViewClaim } from '../ui-lib/claims';
import { OBJECTION_TYPE_TEXT } from '../ui-lib/labels';

export interface ReviewerTabProps {
  review: Review | null;
  objections: readonly ObjectionStatus[];
  claims: readonly ViewClaim[];
  /** Why there is no review, when the run ended before it. */
  missingReason?: string;
  onSelectClaim?: (id: string, trigger: HTMLElement) => void;
}

/** The reviewer's verdict and each objection: its type, the claim it targets, its evidence ids, and whether the revision addressed it. */
export function ReviewerTab({ review, objections, claims, missingReason, onSelectClaim }: ReviewerTabProps) {
  if (!review) {
    return <p className="muted">{missingReason ?? 'No review was submitted in this run.'}</p>;
  }
  const unaddressed = objections.filter((o) => o.status === 'unaddressed').length;
  return (
    <div className="reviewer">
      <p className="verdict">
        Verdict: <strong>{review.verdict}</strong>. {objections.length === 0 ? 'No objections.' : `${objections.length} ${objections.length === 1 ? 'objection' : 'objections'}, ${unaddressed} unaddressed.`}
      </p>
      {objections.length > 0 && (
        <ol className="objections">
          {objections.map((o) => {
            const target = claims.find((c) => c.id === o.claim_id);
            return (
              <li key={o.id} className="objection">
                <div className="objection-head">
                  <strong>{o.id}</strong>
                  <span className="chip type-chip">{OBJECTION_TYPE_TEXT[o.type]}</span>
                  <span className={`chip status-chip is-${o.status}`}>{o.status}</span>
                </div>
                <p>{o.text}</p>
                <p className="small">
                  <span className="muted">Targets </span>
                  {onSelectClaim && target ? (
                    <button type="button" className="link-button" onClick={(e) => onSelectClaim(o.claim_id, e.currentTarget)}>
                      {o.claim_id}
                    </button>
                  ) : (
                    <strong>{o.claim_id}</strong>
                  )}
                  {target ? <span className="muted">: {target.text}</span> : null}
                </p>
                {o.evidence_ids.length > 0 && (
                  <p className="small">
                    <span className="muted">Evidence: </span>
                    {o.evidence_ids.map((id, i) => (
                      <span key={id}>
                        {i > 0 ? ' ' : ''}
                        <code className="evid-id">{id}</code>
                      </span>
                    ))}
                  </p>
                )}
              </li>
            );
          })}
        </ol>
      )}
      <p className="small muted">The reviewer tried to falsify: {review.checked.length > 0 ? review.checked.join(', ') : 'no sentences listed'}.</p>
    </div>
  );
}

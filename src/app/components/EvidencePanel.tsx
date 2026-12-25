import type { HistoryEntry, ObjectionStatus } from '@/rca/model';
import { CITATION_STATUS_TEXT, RULE_TEXT } from '@/rca/model';
import type { PanelCitation, ViewClaim } from '../ui-lib/claims';
import { highlightSegments } from '../ui-lib/highlight';
import { OBJECTION_TYPE_TEXT, ROLE_TEXT, labelText } from '../ui-lib/labels';
import { KindChip, LabelChip, ShapeIcon } from './Chips';

/** The canonical text of an evidence item with the quoted spans in <mark>. Plain React text: markup in the evidence is shown, never run. */
export function EvidenceText({ text, spans }: { text: string; spans: ReadonlyArray<readonly [number, number]> }) {
  const segments = highlightSegments(text, spans);
  return (
    <pre className="evidence-text">
      {segments.map((s, i) => (s.marked ? <mark key={i}>{s.text}</mark> : <span key={i}>{s.text}</span>))}
    </pre>
  );
}

function CitationView({ c }: { c: PanelCitation }) {
  const ok = c.status === 'ok';
  return (
    <li className="citation" data-status={c.status ?? 'unchecked'}>
      <div className="citation-head">
        <code className="evid-id">{c.evidence_id}</code>
        <KindChip kind={c.kind} />
        <span className={`cit-status ${ok ? 'is-ok' : 'is-bad'}`}>
          <ShapeIcon shape={ok ? 'square' : 'cross'} />
          <span>{c.status ? CITATION_STATUS_TEXT[c.status] : 'not checked in this view'}</span>
        </span>
      </div>
      {c.text !== null ? <EvidenceText text={c.text} spans={c.spans} /> : <p className="muted small">{c.status === 'unknown_id' ? 'No evidence item has this id.' : 'The checker ran on the revised version; this draft citation is not in it, so its text is not shown here.'}</p>}
      <p className="quote-line small">
        <span className="muted">Quote cited: </span>
        <q>{c.quote}</q>
      </p>
      <p className="small muted">Read by reviewer: {c.read_by_reviewer === null ? 'unknown' : c.read_by_reviewer ? 'yes' : 'no'}</p>
    </li>
  );
}

function stepName(h: HistoryEntry): string {
  if (h.step === 'draft') return 'Draft';
  if (h.step === 'review') return 'Reviewer';
  if (h.step === 'revision') return 'Revision';
  return 'Checker';
}

function HistoryView({ claim, objections }: { claim: ViewClaim; objections: readonly ObjectionStatus[] }) {
  const mine = objections.filter((o) => o.claim_id === claim.id);
  const byId = new Map(mine.map((o) => [o.id, o]));
  const shown = new Set<string>();
  return (
    <ol className="history">
      {claim.history.map((h, i) => {
        const o = h.objectionId ? byId.get(h.objectionId) : undefined;
        if (o) shown.add(o.id);
        return (
          <li key={i} className={`history-item step-${h.step}`}>
            <div>
              <strong>{stepName(h)}</strong>
              <span className="muted"> ({h.actor}): </span>
              {h.from === null ? <>{labelText(h.to)}</> : h.from === h.to ? <>{labelText(h.to)}, unchanged</> : <>{labelText(h.from)} to {labelText(h.to)}</>}
            </div>
            {o ? (
              <p className="small">
                Objection {o.id} ({OBJECTION_TYPE_TEXT[o.type]}): {o.text} <span className={`chip status-chip is-${o.status}`}>{o.status}</span>
              </p>
            ) : (
              <p className="small">{h.reason}</p>
            )}
            {h.rule && <p className="rule-quote small">Rule: {RULE_TEXT[h.rule]}</p>}
          </li>
        );
      })}
      {mine
        .filter((o) => !shown.has(o.id))
        .map((o) => (
          <li key={o.id} className="history-item step-review">
            <div>
              <strong>Reviewer</strong>
              <span className="muted"> (reviewer): objection {o.id}</span>
            </div>
            <p className="small">
              {OBJECTION_TYPE_TEXT[o.type]}: {o.text} <span className={`chip status-chip is-${o.status}`}>{o.status}</span>
            </p>
          </li>
        ))}
    </ol>
  );
}

export interface EvidencePanelProps {
  claim: ViewClaim | null;
  objections: readonly ObjectionStatus[];
  /** Id of the heading, so a container can label itself with it. */
  headingId: string;
}

/** The evidence for one sentence: each citation with its canonical text and the checker's verdict, then what happened to the sentence. */
export function EvidencePanel({ claim, objections, headingId }: EvidencePanelProps) {
  if (!claim) {
    return (
      <div className="evidence-body">
        <h2 id={headingId} className="panel-title">
          Evidence
        </h2>
        <p className="muted">Choose a sentence to see the evidence behind it, what the checker found and what happened to it.</p>
      </div>
    );
  }
  return (
    <div className="evidence-body">
      <h2 id={headingId} className="panel-title">
        Evidence for {claim.id}
      </h2>
      <p className="panel-sentence">{claim.struck ? <del>{claim.text}</del> : claim.text}</p>
      <p className="claim-meta">
        <LabelChip label={claim.label} />
        <span className="claim-role">{ROLE_TEXT[claim.role]}</span>
        {claim.source === 'draft' && <span className="claim-note">draft version, not checked as shown</span>}
      </p>
      <h3 className="panel-sub">Citations</h3>
      {claim.citations.length === 0 ? (
        <p className="muted">This sentence cites no evidence.</p>
      ) : (
        <ul className="citations">
          {claim.citations.map((c, i) => (
            <CitationView key={`${c.evidence_id}-${i}`} c={c} />
          ))}
        </ul>
      )}
      <h3 className="panel-sub">What happened to this sentence</h3>
      <HistoryView claim={claim} objections={objections} />
    </div>
  );
}

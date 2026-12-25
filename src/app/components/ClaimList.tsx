import { groupClaims, type ViewClaim } from '../ui-lib/claims';
import { ROLE_TEXT, labelText } from '../ui-lib/labels';
import { LabelChip } from './Chips';
import { FaultRule } from './FaultRule';

export interface ClaimListProps {
  claims: readonly ViewClaim[];
  /** Show removed sentences (struck through). Off hides them. */
  showStruck: boolean;
  selectedId: string | null;
  /** Called with the claim id and the button that was activated, so focus can return to it. */
  onSelect?: (id: string, trigger: HTMLElement) => void;
}

function statusNote(c: ViewClaim): string | null {
  if (c.status === 'downgraded') return `downgraded from ${labelText(c.givenLabel).toLowerCase()}`;
  if (c.status === 'removed') return `given as ${labelText(c.givenLabel).toLowerCase()}, struck by the checker`;
  return null;
}

/**
 * Claims as clickable sentences grouped by role. Every sentence is a button, in reading order, so
 * Tab and Enter reach the evidence. Text is always rendered as React text.
 */
export function ClaimList({ claims, showStruck, selectedId, onSelect }: ClaimListProps) {
  const groups = groupClaims(claims, showStruck);
  if (groups.length === 0) return <p className="muted">No sentences to show.</p>;
  return (
    <div className="claims">
      {groups.map((g) => (
        <section key={g.key} className="claim-group" aria-labelledby={`grp-${g.key}`}>
          <h3 id={`grp-${g.key}`} className="group-title">
            {g.title}
          </h3>
          <ul className="claim-items">
            {g.claims.map((c) => {
              const note = statusNote(c);
              const selected = selectedId === c.id;
              return (
                <li key={c.id} className={`claim${c.struck ? ' is-struck' : ''}${selected ? ' is-selected' : ''}`} data-claim-id={c.id}>
                  <FaultRule label={c.label} />
                  <button
                    type="button"
                    className="sentence"
                    aria-current={selected ? 'true' : undefined}
                    data-claim-id={c.id}
                    onClick={(e) => onSelect?.(c.id, e.currentTarget)}
                  >
                    {c.struck ? <del className="sentence-text">{c.text}</del> : <span className="sentence-text">{c.text}</span>}
                    <span className="claim-meta">
                      <LabelChip label={c.label} />
                      <span className="claim-id">{c.id}</span>
                      <span className="claim-role">{ROLE_TEXT[c.role]}</span>
                      {note && <span className="claim-note">{note}</span>}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
}

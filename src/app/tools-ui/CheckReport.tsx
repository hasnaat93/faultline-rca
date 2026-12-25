import type { ReactNode, Ref } from 'react';
import type { CheckResponse } from '@/app/api-types';
import { kindOfId } from '@/evidence/ids';
import { CITATION_STATUS_TEXT } from '@/rca/model';
import { claimOutcome, discardedCitationNote, hasNotSeen, isCitationStatus, STATUS_RULE } from './check-model';
import { FaultRule } from '../components/FaultRule';
import { KindChip, LabelChip } from '../components/Chips';
import { Highlighted } from './ui-bits';
import styles from './tools-ui.module.css';
import ck from './check.module.css';

export const FIXED_NOTE = 'The checker proves a quote exists in an item the orchestrator saw. It does not prove the claim follows.';

interface Props {
  response: CheckResponse;
  sentence: string;
  ignoreSeen: boolean;
  headingRef: Ref<HTMLHeadingElement>;
}

/** The checker's answer for one claim: result, rule, history, then each citation with its status and the matched text. */
export function CheckReport({ response, sentence, ignoreSeen, headingRef }: Props): ReactNode {
  const outcome = claimOutcome(response);
  const removed = outcome.to === 'removed';
  const discarded = discardedCitationNote(response);
  return (
    <div className={ck.reportBody}>
      <h2 ref={headingRef} tabIndex={-1} className={ck.reportHeading} id="check-report-heading">
        Checker report
      </h2>
      <p className={styles.srOnly} role="status">
        Result: {outcome.line}
      </p>

      <div className={`claim ${ck.result}`} key={`${outcome.from}-${outcome.to}`}>
        <FaultRule label={outcome.to} />
        <div className={ck.resultText}>
          <p className={ck.arrow}>
            <LabelChip label={outcome.from} />
            <span>to</span>
            <LabelChip label={outcome.to} />
          </p>
          <p className={ck.outcomeLine}>{outcome.line}</p>
          <p className={`${ck.sentence} ${removed ? ck.struck : ''}`}>{sentence.trim() === '' ? '(no sentence typed: the checker does not read it)' : sentence}</p>
        </div>
      </div>

      {response.rules.length > 0 ? (
        <>
          <p className={ck.rule}>Rule that applied:</p>
          <ul className={ck.rules}>
            {response.rules.map((r) => (
              <li key={r.id}>{r.text}</li>
            ))}
          </ul>
        </>
      ) : (
        <p className={ck.rule}>No claim rule changed this claim.</p>
      )}

      {discarded ? <p className={ck.rule}>{discarded}</p> : null}

      {response.claim.history.length > 0 ? (
        <>
          <h3 className={styles.label} style={{ margin: '12px 0 0' }}>
            What happened to this sentence
          </h3>
          <ul className={ck.history}>
            {response.claim.history.map((h, i) => (
              <li key={i}>
                {h.step}, {h.actor}: {h.from ?? 'new'} to {h.to}. {h.reason}
              </li>
            ))}
          </ul>
        </>
      ) : null}

      <p className={ck.muted}>
        {response.ledger_applied
          ? 'The seen-in-run rule used the ledger of the recorded R1 orchestrator run, held on the server.'
          : 'The seen-in-run rule was ignored. A real run does not accept an id its orchestrator never read.'}
      </p>

      <h3 className={styles.label} style={{ margin: '16px 0 0' }}>
        Citations ({response.claim.citations.length})
      </h3>
      {response.claim.citations.length === 0 ? <p className={ck.muted}>No citations. Only an unverified claim survives without one.</p> : null}
      <ol className={ck.cites}>
        {response.claim.citations.map((c, i) => {
          const ok = c.status === 'ok';
          return (
            <li key={i} className={ck.cite}>
              <div className={ck.citeHead}>
                <span className={ck.citeId}>{c.evidence_id}</span>
                <KindChip kind={c.kind ?? kindOfId(c.evidence_id)} />
                <span className={`${ck.status} ${ok ? ck.statusOk : ck.statusBad}`}>
                  {ok ? 'Pass: ' : 'Fail: '}
                  {isCitationStatus(c.status) ? CITATION_STATUS_TEXT[c.status] : c.status}
                </span>
              </div>
              <p className={ck.rule}>{isCitationStatus(c.status) ? STATUS_RULE[c.status] : ''}</p>
              {c.text !== null ? (
                <p className={ck.evidence} aria-label={`Text of ${c.evidence_id}`}>
                  <Highlighted text={c.text} spans={c.spans} />
                </p>
              ) : null}
            </li>
          );
        })}
      </ol>

      {hasNotSeen(response) && !ignoreSeen ? (
        <p className={ck.muted}>
          A citation was rejected because the R1 run never read that item. Tick &ldquo;Ignore the seen-in-run rule&rdquo; to see the quote check on its own.
        </p>
      ) : null}

      <p className={ck.note}>{FIXED_NOTE}</p>
    </div>
  );
}

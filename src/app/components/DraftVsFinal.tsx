import type { PipelineResult } from '@/agent/types';
import { buildStrip, CLEAN_TEXT, FIXTURE_PHRASE, type StripModel, type StripReason } from '../ui-lib/strip';
import { labelText, OBJECTION_TYPE_TEXT } from '../ui-lib/labels';
import { LabelChip } from './Chips';

function ReasonLine({ reason }: { reason: StripReason }) {
  if (reason.kind === 'checker') {
    return (
      <>
        <strong>Checker:</strong> {reason.rule} <span className="muted">{reason.detail}</span>
      </>
    );
  }
  if (reason.kind === 'reviewer') {
    return (
      <>
        <strong>Reviewer objection {reason.objectionId} ({reason.type}, {reason.status}):</strong> {reason.text}
      </>
    );
  }
  if (reason.kind === 'revision') {
    return (
      <>
        <strong>Revised after review:</strong> {reason.detail}
      </>
    );
  }
  return <>{reason.text}</>;
}

function StripBody({ strip, onShowEvidence, evidenceLabel }: { strip: StripModel; onShowEvidence?: (id: string, trigger: HTMLElement) => void; evidenceLabel: string }) {
  if (strip.kind === 'no_draft') return <p className="muted">No draft was submitted, so there is nothing to compare.</p>;
  if (strip.kind === 'clean') return <p className="strip-clean">{CLEAN_TEXT}</p>;
  const { draft, final, reason } = strip;
  return (
    <>
      <dl className="strip-rows">
        <div className="strip-row">
          <dt>Draft</dt>
          <dd>{draft ? <><span>{draft.text}</span> <LabelChip label={draft.label} /></> : <span className="muted">The draft names no primary cause.</span>}</dd>
        </div>
        <div className="strip-row">
          <dt>Final</dt>
          <dd>
            {final ? (
              <>
                {final.struck ? <del>{final.text}</del> : <span>{final.text}</span>} <LabelChip label={final.label} />
                {final.relabelled && draft && <span className="muted small"> (was {draft.label})</span>}
                {!final.relabelled && !final.reworded && !final.struck && <span className="muted small"> (unchanged)</span>}
              </>
            ) : (
              <span className="muted">{draft ? 'This sentence is not in the final version.' : 'No primary cause in the final version.'}</span>
            )}
          </dd>
        </div>
        {reason && (
          <div className="strip-row">
            <dt>Why</dt>
            <dd>
              <ReasonLine reason={reason} />
            </dd>
          </div>
        )}
        {final && !final.struck && reason?.kind === 'reviewer' && reason.type === OBJECTION_TYPE_TEXT.contradicted && reason.status === 'unaddressed' && (
          <div className="strip-row">
            <dt>Note</dt>
            <dd className="strip-marker">
              {labelText(final.label)} by the checker, contradicted by the reviewer. The checker proves that a quote exists, not that the sentence follows from it.
            </dd>
          </div>
        )}
      </dl>
      <p className="strip-foot small">
        {strip.otherChanged > 0 && <span className="muted">{strip.otherChanged} other {strip.otherChanged === 1 ? 'sentence was' : 'sentences were'} downgraded or removed. </span>}
        {strip.claimId && onShowEvidence && (
          <button type="button" className="link-button" onClick={(e) => onShowEvidence(strip.claimId as string, e.currentTarget)}>
            {evidenceLabel}
          </button>
        )}
      </p>
    </>
  );
}

export type ExampleState =
  | { status: 'none' }
  | { status: 'loading' }
  | { status: 'error'; code: string }
  | { status: 'ready'; runId: string; result: PipelineResult };

export interface DraftVsFinalProps {
  result: PipelineResult;
  onShowEvidence?: (id: string, trigger: HTMLElement) => void;
}

/**
 * The strip above the fold: the draft's primary-cause sentence, the same sentence after review
 * and checking, and one line saying why. For a clean run it says so.
 */
export function DraftVsFinal({ result, onShowEvidence }: DraftVsFinalProps) {
  const strip = buildStrip(result);
  return (
    <section className="strip" aria-labelledby="strip-title">
      <h2 id="strip-title" className="strip-title">
        Draft versus final
      </h2>
      <StripBody strip={strip} onShowEvidence={onShowEvidence} evidenceLabel={`Show the evidence for ${strip.claimId ?? ''}`} />
    </section>
  );
}

/**
 * For a clean run: the strike from the fixture-draft run as a second example, labelled as such.
 * It sits below the RCA so that a sentence the reviewer contradicted is not the first thing read.
 */
export function SecondExample({ example, onOpenRun }: { example: ExampleState; onOpenRun?: (runId: string) => void }) {
  if (example.status === 'none') return null;
  return (
    <section className="strip-example" aria-labelledby="example-title">
      <h2 id="example-title" className="strip-title">
        Second example: what a change looks like
      </h2>
      <p className="example-label">{FIXTURE_PHRASE_SENTENCE}</p>
      {example.status === 'loading' && <p className="muted small">Loading the example.</p>}
      {example.status === 'error' && <p className="muted small">The example could not be loaded (code {example.code}).</p>}
      {example.status === 'ready' && (
        <>
          <StripBody strip={buildStrip(example.result)} evidenceLabel="" />
          {onOpenRun && (
            <p className="small">
              <button type="button" className="link-button" onClick={() => onOpenRun(example.runId)}>
                Open the fixture-draft run
              </button>
            </p>
          )}
        </>
      )}
    </section>
  );
}

const FIXTURE_PHRASE_SENTENCE = `This is a ${FIXTURE_PHRASE}.`;

'use client';

import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import type { PipelineResult } from '@/agent/types';
import type { CheckedRca, Rca } from '@/rca/model';
import type { RunSummary } from '../api-types';
import { findClaim, struckCount, viewClaimsFromDraft, viewClaimsFromFinal } from '../ui-lib/claims';
import { useMediaQuery, WIDE_QUERY } from '../ui-lib/hooks';
import { FIXTURE_LABEL, isCleanRun } from '../ui-lib/strip';
import { ClaimList } from './ClaimList';
import { DivergedBanner } from './DivergedBanner';
import { DraftVsFinal, SecondExample, type ExampleState } from './DraftVsFinal';
import { EvidencePanel } from './EvidencePanel';
import { IncidentBar } from './IncidentBar';
import { OutcomeLine } from './OutcomeLine';
import { ReplayWithout } from './ReplayWithout';
import { ReviewerTab } from './ReviewerTab';
import { StepsTab } from './StepsTab';

type Tab = 'rca' | 'reviewer' | 'steps';
const TABS: ReadonlyArray<{ id: Tab; text: string }> = [
  { id: 'rca', text: 'RCA' },
  { id: 'reviewer', text: 'Reviewer' },
  { id: 'steps', text: 'Steps' },
];

export interface InvestigationViewProps {
  runs: readonly RunSummary[];
  runId: string;
  result: PipelineResult;
  title: string;
  example: ExampleState;
  onSelectRun: (id: string) => void;
  onReplay: (drop?: readonly string[]) => void;
  replaying: boolean;
  replayNote: string | null;
}

/** Ids whose citations the injection scan flagged, in order of first use. */
function taintedIds(final: CheckedRca | null): string[] {
  const out: string[] = [];
  for (const c of final?.claims ?? []) for (const ct of c.citations) if (ct.status === 'tainted' && !out.includes(ct.evidence_id)) out.push(ct.evidence_id);
  return out;
}

/** Ids the RCA of a run cites (the checked one, else the draft), in order of first use. */
function citedIds(result: PipelineResult): string[] {
  const out: string[] = [];
  for (const c of (result.final ?? result.draft)?.claims ?? []) for (const ct of c.citations) if (!out.includes(ct.evidence_id)) out.push(ct.evidence_id);
  return out;
}

function RcaTab({
  rca,
  scanIds,
  emphasiseQuestions,
}: {
  rca: Rca | CheckedRca;
  scanIds: readonly string[];
  emphasiseQuestions: boolean;
}) {
  return (
    <>
      {rca.next_steps.length > 0 && (
        <section className="rca-block" aria-labelledby="next-steps-h">
          <h3 id="next-steps-h" className="group-title">
            Next steps
          </h3>
          <ul className="plain-list">
            {rca.next_steps.map((s, i) => (
              <li key={i}>
                {s.text} <span className="chip approval-chip">needs human approval</span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {rca.open_questions.length > 0 && (
        <section className={`rca-block${emphasiseQuestions ? ' is-emphasised' : ''}`} aria-labelledby="questions-h">
          <h3 id="questions-h" className="group-title">
            Open questions
          </h3>
          <ul className="plain-list">
            {rca.open_questions.map((q, i) => (
              <li key={i}>
                {q.text}
                {q.evidence_ids && q.evidence_ids.length > 0 && (
                  <>
                    {' '}
                    {q.evidence_ids.map((id) => (
                      <code key={id} className="evid-id">
                        {id}
                      </code>
                    ))}
                  </>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
      <p className="scan-note small">
        {rca.flags.length === 0 && scanIds.length === 0 ? (
          <span className="muted">Scan flags: none raised by the run, and no cited item was flagged by the injection scan.</span>
        ) : (
          <>
            <strong>Scan flags: </strong>
            {rca.flags.map((f) => (
              <span key={f.evidence_id + f.kind}>
                <code className="evid-id">{f.evidence_id}</code> {f.kind.replace('_', ' ')}: {f.note}{' '}
              </span>
            ))}
            {scanIds.length > 0 && (
              <span>
                Flagged by the injection scan and not counted as support: {scanIds.map((id) => (
                  <code key={id} className="evid-id">
                    {id}
                  </code>
                ))}
                .
              </span>
            )}
          </>
        )}
      </p>
    </>
  );
}

/**
 * The investigation screen for one run: banners, the draft-versus-final strip, the outcome line,
 * tabs (RCA, Reviewer, Steps) and the evidence panel. At 640 px and wider the panel is a sticky
 * column; below that it opens as a modal dialog and returns focus to the sentence on close.
 */
export function InvestigationView(props: InvestigationViewProps) {
  const { runs, runId, result, title, example, onSelectRun, onReplay, replaying, replayNote } = props;
  const [tab, setTab] = useState<Tab>('rca');
  const [showStruck, setShowStruck] = useState(true);
  const [showDraft, setShowDraft] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const wide = useMediaQuery(WIDE_QUERY);
  const triggerRef = useRef<HTMLElement | null>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const asideRef = useRef<HTMLElement>(null);
  const focusPanelNext = useRef(false);
  const tabsId = useId();

  const finalClaims = useMemo(() => viewClaimsFromFinal(result.final), [result.final]);
  const draftClaims = useMemo(() => viewClaimsFromDraft(result.draft, result.final, result.ledgers.reviewer), [result.draft, result.final, result.ledgers.reviewer]);
  const draftAvailable = result.draft !== null;
  const drafting = showDraft && draftAvailable;
  const claims = drafting ? draftClaims : finalClaims;
  const selected = findClaim(claims, selectedId);
  const shownRca: Rca | CheckedRca | null = drafting ? result.draft : result.final;
  const struck = struckCount(finalClaims);
  const incidentMessage = runs.find((r) => r.run_id === runId)?.reporter_message ?? null;
  const fixture = result.mode === 'review-fixture';

  const ids = useMemo(() => citedIds(result), [result]);

  /** The evidence panel belongs to the sentence list, so changing tab clears the choice. */
  const changeTab = useCallback(
    (next: Tab) => {
      if (next === tab) return;
      setTab(next);
      setSelectedId(null);
    },
    [tab],
  );

  const select = useCallback(
    (id: string, trigger: HTMLElement) => {
      triggerRef.current = trigger;
      setSelectedId(id);
      if (wide) {
        focusPanelNext.current = true;
      } else {
        const d = dialogRef.current;
        if (d && !d.open) d.showModal();
      }
    },
    [wide],
  );

  // After a selection in the two-column layout, move focus into the panel so a keyboard user can read it.
  useEffect(() => {
    if (focusPanelNext.current && selectedId !== null) {
      focusPanelNext.current = false;
      asideRef.current?.focus({ preventScroll: true });
    }
  }, [selectedId]);

  // Switching the dialog and column layouts must not leave a stale modal open.
  useEffect(() => {
    if (wide) dialogRef.current?.close();
  }, [wide]);

  const returnFocus = useCallback(() => {
    const t = triggerRef.current;
    if (t && t.isConnected) t.focus();
  }, []);

  const onTabKey = (e: KeyboardEvent<HTMLButtonElement>, i: number) => {
    let next = -1;
    if (e.key === 'ArrowRight') next = (i + 1) % TABS.length;
    else if (e.key === 'ArrowLeft') next = (i + TABS.length - 1) % TABS.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = TABS.length - 1;
    if (next < 0) return;
    e.preventDefault();
    changeTab(TABS[next]!.id);
    document.getElementById(`${tabsId}-tab-${TABS[next]!.id}`)?.focus();
  };

  const onAsideKey = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      returnFocus();
    }
  };

  const panel = <EvidencePanel claim={selected} objections={result.objections} headingId={wide ? 'ev-title-aside' : 'ev-title-dialog'} />;
  const reviewMissing = result.state.startsWith('aborted_') || result.state === 'diverged_unrecoverable' ? 'The run ended before the review was submitted.' : undefined;

  return (
    <>
      <IncidentBar
        runs={runs}
        runId={runId}
        incidentId={result.incidentId}
        title={title}
        message={incidentMessage}
        onSelectRun={onSelectRun}
        onReplay={onReplay}
        replaying={replaying}
        replayNote={replayNote}
      />
      {fixture && (
        <div className="banner is-fixture" role="note">
          {FIXTURE_LABEL}
        </div>
      )}
      {result.diverged && <DivergedBanner divergence={result.diverged} />}
      <DraftVsFinal result={result} onShowEvidence={select} />
      <OutcomeLine result={result} />

      <div className="split">
        <div className="main-col">
          <div className="tabs" role="tablist" aria-label="Investigation views">
            {TABS.map((t, i) => (
              <button
                key={t.id}
                type="button"
                role="tab"
                id={`${tabsId}-tab-${t.id}`}
                aria-selected={tab === t.id}
                aria-controls={`${tabsId}-panel-${t.id}`}
                tabIndex={tab === t.id ? 0 : -1}
                className="tab"
                onClick={() => changeTab(t.id)}
                onKeyDown={(e) => onTabKey(e, i)}
              >
                {t.text}
              </button>
            ))}
          </div>

          <div role="tabpanel" id={`${tabsId}-panel-rca`} aria-labelledby={`${tabsId}-tab-rca`} hidden={tab !== 'rca'} className="tabpanel">
            {tab === 'rca' &&
              (shownRca ? (
                <>
                  <p className="summary">{shownRca.summary}</p>
                  <div className="toolbar">
                    <label className="switch">
                      <input type="checkbox" role="switch" checked={showStruck} disabled={drafting} onChange={(e) => setShowStruck(e.target.checked)} />
                      <span>Show struck sentences{!drafting && struck > 0 ? ` (${struck})` : ''}</span>
                    </label>
                    <label className="switch">
                      <input
                        type="checkbox"
                        role="switch"
                        checked={drafting}
                        disabled={!draftAvailable}
                        onChange={(e) => {
                          setShowDraft(e.target.checked);
                        }}
                      />
                      <span>Show draft</span>
                    </label>
                  </div>
                  {drafting && <p className="small muted draft-note">Showing the first draft as the orchestrator submitted it. The checker's verdicts apply to the revised version, so only citations that survived unchanged show one.</p>}
                  <ClaimList claims={claims} showStruck={showStruck || drafting} selectedId={selectedId} onSelect={select} />
                  <RcaTab rca={shownRca} scanIds={drafting ? [] : taintedIds(result.final)} emphasiseQuestions={shownRca.outcome === 'insufficient_evidence'} />
                </>
              ) : (
                <p className="muted">No RCA was submitted in this run. The Steps tab shows how far it got.</p>
              ))}
          </div>

          <div role="tabpanel" id={`${tabsId}-panel-reviewer`} aria-labelledby={`${tabsId}-tab-reviewer`} hidden={tab !== 'reviewer'} className="tabpanel">
            {tab === 'reviewer' && <ReviewerTab review={result.review} objections={result.objections} claims={finalClaims.length > 0 ? finalClaims : draftClaims} missingReason={reviewMissing} onSelectClaim={select} />}
          </div>

          <div role="tabpanel" id={`${tabsId}-panel-steps`} aria-labelledby={`${tabsId}-tab-steps`} hidden={tab !== 'steps'} className="tabpanel">
            {tab === 'steps' && <StepsTab trace={result.trace} />}
          </div>
        </div>

        {wide ? (
          <aside ref={asideRef} className="evidence-aside" tabIndex={-1} aria-labelledby="ev-title-aside" onKeyDown={onAsideKey}>
            {panel}
            {selected && (
              <p className="small">
                <button type="button" className="link-button" onClick={returnFocus}>
                  Back to sentence {selected.id}
                </button>
              </p>
            )}
          </aside>
        ) : (
          <dialog
            ref={dialogRef}
            className="evidence-dialog"
            aria-labelledby="ev-title-dialog"
            onClose={returnFocus}
            onClick={(e) => {
              if (e.target === e.currentTarget) e.currentTarget.close();
            }}
          >
            <div className="dialog-bar">
              <button type="button" className="button" onClick={() => dialogRef.current?.close()}>
                Close
              </button>
            </div>
            {panel}
          </dialog>
        )}
      </div>
      {isCleanRun(result) && <SecondExample example={example} onOpenRun={onSelectRun} />}
      <ReplayWithout key={runId} ids={ids} busy={replaying} onReplay={onReplay} />
    </>
  );
}

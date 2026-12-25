'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import type { CheckResponse } from '@/app/api-types';
import { F1_CLAIM, UNSEEN_CANDIDATES } from '../check/presets.generated';
import { LABELS, type Label } from '@/rca/model';
import { callTool, getReplay, postCheck, retryText } from './api-client';
import { CheckReport } from './CheckReport';
import {
  EMPTY_ROW,
  MAX_ROWS,
  addRow,
  buildCheckRequest,
  buildPresets,
  canRemoveCitation,
  canSwapQuote,
  markConfirmed,
  removeOneCitation,
  removeRow,
  requestKey,
  r1ClaimFromReplay,
  startOfText,
  swapInFabricatedQuote,
  updateRow,
  type ClaimDraft,
  type PresetId,
  type R1Claim,
} from './check-model';
import { LiveBadge } from './ui-bits';
import styles from './tools-ui.module.css';
import ck from './check.module.css';

const DEBOUNCE_MS = 400;
const PHONE_QUERY = '(max-width: 899px)';

type ReplayState =
  | { status: 'loading' }
  | { status: 'ready'; r1: R1Claim }
  | { status: 'no_claim' }
  | { status: 'missing' }
  | { status: 'rate_limited'; retryAfterS: number }
  | { status: 'error' };

type ReportState =
  | { status: 'idle' }
  | { status: 'invalid' }
  | { status: 'loading'; previous?: CheckResponse; previousSentence?: string }
  | { status: 'ok'; response: CheckResponse }
  | { status: 'unavailable' }
  | { status: 'rate_limited'; retryAfterS: number }
  | { status: 'error'; message: string }
  | { status: 'network' };

const BLANK: ClaimDraft = { sentence: '', label: 'likely', citations: [{ ...EMPTY_ROW }] };

export function CheckClaim(): ReactNode {
  const [claim, setClaim] = useState<ClaimDraft>(BLANK);
  const [ignoreSeen, setIgnoreSeen] = useState(false);
  const [origin, setOrigin] = useState('');
  const [replay, setReplay] = useState<ReplayState>({ status: 'loading' });
  const [report, setReport] = useState<ReportState>({ status: 'idle' });
  const [nonce, setNonce] = useState(0);
  const [presetId, setPresetId] = useState<PresetId>('valid');
  const [touched, setTouched] = useState(false);

  const dirty = useRef(false);
  /** Set by a button: the next check runs at once and, on a phone, moves focus to the report heading. */
  const pending = useRef({ immediate: false, focus: false });
  const lastDone = useRef<{ key: string; response: CheckResponse } | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const requestRef = useRef<ReturnType<typeof buildCheckRequest> | null>(null);

  // ---- load: ?id=, and the R1 claim ----
  useEffect(() => {
    const ac = new AbortController();
    const rawId = new URLSearchParams(window.location.search).get('id')?.trim() ?? '';
    const id = rawId.length > 0 && rawId.length <= 80 ? rawId : '';
    if (id) {
      dirty.current = true;
      setTouched(true);
      setClaim({ sentence: '', label: 'likely', citations: [{ evidence_id: id, quote: '' }] });
      setOrigin(`Opened from the workbench with the id ${id}. Paste the text you want to check as the quote.`);
      void callTool('get_evidence', { id }, ac.signal).then((out) => {
        if (ac.signal.aborted || out.kind !== 'ok' || typeof out.body.text !== 'string') return;
        const quote = startOfText(out.body.text);
        setClaim((c) =>
          c.citations.length === 1 && c.citations[0]!.evidence_id === id && c.citations[0]!.quote === ''
            ? { ...c, citations: [{ evidence_id: id, quote }] }
            : c,
        );
        setOrigin(`Opened from the workbench with the id ${id}. The quote is the start of that item's text.`);
      });
    }
    void getReplay('R1', ac.signal).then((out) => {
      if (ac.signal.aborted) return;
      if (out.kind === 'ok') {
        const r1 = r1ClaimFromReplay(out.body);
        if (!r1) {
          setReplay({ status: 'no_claim' });
          return;
        }
        setReplay({ status: 'ready', r1 });
        if (!dirty.current) {
          setClaim(r1.claim);
          setOrigin('The primary-cause claim from recorded run R1, as the model drafted it before review.');
        }
      } else if (out.kind === 'rate_limited') setReplay({ status: 'rate_limited', retryAfterS: out.retryAfterS });
      else if (out.kind === 'error' && out.status === 404) setReplay({ status: 'missing' });
      else setReplay({ status: 'error' });
    });
    return () => ac.abort();
  }, []);

  const r1 = replay.status === 'ready' ? replay.r1 : null;
  const presets = useMemo(() => buildPresets(r1, F1_CLAIM, UNSEEN_CANDIDATES), [r1]);

  // ---- edits ----
  /** A typed edit: checked after a short pause, focus stays where it is. */
  const edit = useCallback((next: ClaimDraft) => {
    dirty.current = true;
    setTouched(true);
    pending.current = { immediate: false, focus: false };
    setClaim(next);
    // The line under the buttons describes the last button edit; a typed change makes it untrue.
    setOrigin('');
  }, []);
  /** A button edit: checked at once, and on a phone the report heading gets focus. */
  const act = useCallback((next: ClaimDraft, why: string) => {
    dirty.current = true;
    setTouched(true);
    pending.current = { immediate: true, focus: true };
    setClaim(next);
    setOrigin(why);
  }, []);

  // ---- the check ----
  const built = useMemo(() => buildCheckRequest(claim, ignoreSeen), [claim, ignoreSeen]);
  requestRef.current = built;
  const key = built.ok ? requestKey(built.request) : null;
  // Nothing is sent until the R1 claim has loaded (or failed to) or the visitor has edited, and an untouched empty claim is not sent at all.
  const armed = (replay.status !== 'loading' || touched) && !(built.ok && built.request.citations.length === 0 && !touched);

  useEffect(() => {
    const b = requestRef.current;
    if (!armed) return;
    if (!b || !b.ok || key === null) {
      setReport((r) => (r.status === 'idle' ? r : { status: 'invalid' }));
      return;
    }
    const { immediate, focus } = pending.current;
    pending.current = { immediate: false, focus: false };
    const ac = new AbortController();

    const finish = (next: ReportState) => {
      setReport(next);
      if (focus && window.matchMedia(PHONE_QUERY).matches) requestAnimationFrame(() => headingRef.current?.focus());
    };

    if (!immediate && lastDone.current?.key === key) {
      setReport({ status: 'ok', response: lastDone.current.response });
      return;
    }

    const timer = setTimeout(
      async () => {
        setReport((r) => ({
          status: 'loading',
          ...(r.status === 'ok' ? { previous: r.response } : r.status === 'loading' && r.previous ? { previous: r.previous } : {}),
        }));
        const out = await postCheck(b.request, ac.signal);
        if (ac.signal.aborted) return;
        if (out.kind === 'ok') {
          lastDone.current = { key, response: out.body };
          finish({ status: 'ok', response: out.body });
        } else if (out.kind === 'rate_limited') finish({ status: 'rate_limited', retryAfterS: out.retryAfterS });
        else if (out.kind === 'network') finish({ status: 'network' });
        else if (out.status === 503) finish({ status: 'unavailable' });
        else finish({ status: 'error', message: out.message });
      },
      immediate ? 0 : DEBOUNCE_MS,
    );
    return () => {
      clearTimeout(timer);
      ac.abort();
    };
  }, [key, nonce, armed]);

  const checkNow = () => {
    pending.current = { immediate: true, focus: true };
    setTouched(true);
    lastDone.current = null;
    setNonce((n) => n + 1);
  };

  const errors: Record<string, string> = built.ok ? {} : built.errors;
  const loadPreset = () => {
    const p = presets.find((x) => x.id === presetId);
    if (!p?.claim) return;
    const why =
      p.id === 'blame_inventory_sync'
        ? 'Hand-written fixture draft F1, not an investigation. Its quotes are real and its conclusion is the red herring.'
        : `Example: ${p.title.toLowerCase()}. ${p.expect}`;
    act(p.claim, why);
  };

  const limited = replay.status === 'ready' && replay.r1.citedInDraft > MAX_ROWS;

  return (
    <div>
      <div className={styles.head}>
        <h1>Check a claim</h1>
        <LiveBadge />
        <p className={styles.lede}>
          Edit one thing in a claim and watch the real citation checker decide. No model is called. The checker looks at the label and the quotes, not at the sentence.
        </p>
      </div>

      {replay.status === 'missing' || replay.status === 'no_claim' ? (
        <p className={`${styles.callout} ${styles.calloutWarn}`} role="status">
          {replay.status === 'missing'
            ? 'The R1 recording is not available, so there is no claim to start from and the checker has no ledger to use. You can still type a claim by hand and load the fixture example.'
            : 'The R1 draft has no primary-cause claim to start from. Type a claim by hand or load an example.'}
        </p>
      ) : null}
      {replay.status === 'rate_limited' ? (
        <p className={`${styles.callout} ${styles.calloutWarn}`} role="status">
          Could not load the R1 claim: too many requests from this address. {retryText(replay.retryAfterS)} You can still type a claim by hand.
        </p>
      ) : null}
      {replay.status === 'error' ? (
        <p className={`${styles.callout} ${styles.calloutWarn}`} role="status">
          Could not load the R1 claim. You can still type a claim by hand.
        </p>
      ) : null}

      <div className={ck.layout}>
        <form
          className={ck.editor}
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            checkNow();
          }}
        >
          <fieldset className={ck.section}>
            <legend>Try one edit</legend>
            <div className={ck.buttons}>
              <button type="button" className={styles.btn} disabled={!canSwapQuote(claim)} onClick={() => act(swapInFabricatedQuote(claim), 'The first quote was swapped for text that is not in any item.')}>
                Swap in a fabricated quote
              </button>
              <button type="button" className={styles.btn} disabled={!canRemoveCitation(claim)} onClick={() => act(removeOneCitation(claim), 'The last citation was removed.')}>
                Remove one citation
              </button>
              <button type="button" className={styles.btn} onClick={() => act(markConfirmed(claim), 'The label was set to confirmed.')}>
                Mark confirmed
              </button>
              <button
                type="button"
                className={styles.btn}
                onClick={() => {
                  setPresetId('blame_inventory_sync');
                  act(
                    { sentence: F1_CLAIM.sentence, label: F1_CLAIM.label, citations: F1_CLAIM.citations.map((c) => ({ ...c })) },
                    'Hand-written fixture draft F1, not an investigation. Its quotes are real and its conclusion is the red herring.',
                  );
                }}
              >
                Blame inventory-sync with real quotes
              </button>
            </div>
          </fieldset>

          <div className={ck.presets}>
            <div className={styles.field}>
              <label className={styles.label} htmlFor="ck-preset">
                Load an example
              </label>
              <select id="ck-preset" className={styles.select} value={presetId} onChange={(e) => setPresetId(e.target.value as PresetId)}>
                {presets.map((p) => (
                  <option key={p.id} value={p.id} disabled={p.claim === null}>
                    {p.title}
                    {p.claim === null ? ' (not available)' : ''}
                  </option>
                ))}
              </select>
            </div>
            <button type="button" className={styles.btn} disabled={!presets.find((p) => p.id === presetId)?.claim} onClick={loadPreset}>
              Load
            </button>
          </div>
          <p className={styles.hint}>{presets.find((p) => p.id === presetId)?.unavailable ?? presets.find((p) => p.id === presetId)?.expect}</p>

          <div className={styles.field}>
            <label className={styles.label} htmlFor="ck-sentence">
              Sentence
            </label>
            <textarea
              id="ck-sentence"
              className={styles.textarea}
              rows={3}
              maxLength={280}
              value={claim.sentence}
              onChange={(e) => edit({ ...claim, sentence: e.target.value })}
              aria-describedby="ck-sentence-hint"
            />
            <p className={styles.hint} id="ck-sentence-hint">
              For you to read. It is not sent to the checker.
            </p>
          </div>

          <div className={styles.field}>
            <label className={styles.label} htmlFor="ck-label">
              Label
            </label>
            <select id="ck-label" className={styles.select} value={claim.label} onChange={(e) => edit({ ...claim, label: e.target.value as Label })}>
              {LABELS.map((l) => (
                <option key={l} value={l}>
                  {l}
                </option>
              ))}
            </select>
          </div>

          <fieldset className={ck.section}>
            <legend>Citations (up to {MAX_ROWS})</legend>
            {claim.citations.map((row, i) => {
              const idErr = errors[`citations[${i}].evidence_id`];
              const qErr = errors[`citations[${i}].quote`];
              return (
                <div key={i} className={ck.row}>
                  <div className={ck.rowHead}>
                    <p className={ck.rowTitle}>Citation {i + 1}</p>
                    <button type="button" className={styles.btn} aria-label={`Remove citation ${i + 1}`} onClick={() => edit(removeRow(claim, i))}>
                      Remove
                    </button>
                  </div>
                  <div className={styles.field}>
                    <label className={styles.label} htmlFor={`ck-id-${i}`}>
                      Evidence id
                    </label>
                    <input
                      id={`ck-id-${i}`}
                      className={`${styles.input} ${styles.mono}`}
                      value={row.evidence_id}
                      autoComplete="off"
                      spellCheck={false}
                      aria-invalid={idErr ? true : undefined}
                      aria-describedby={idErr ? `ck-id-${i}-err` : undefined}
                      onChange={(e) => edit(updateRow(claim, i, { evidence_id: e.target.value }))}
                    />
                    {idErr ? (
                      <p className={styles.error} id={`ck-id-${i}-err`}>
                        {idErr}
                      </p>
                    ) : null}
                  </div>
                  <div className={styles.field}>
                    <label className={styles.label} htmlFor={`ck-quote-${i}`}>
                      Quote
                    </label>
                    <textarea
                      id={`ck-quote-${i}`}
                      className={`${styles.textarea} ${styles.mono}`}
                      rows={3}
                      value={row.quote}
                      spellCheck={false}
                      aria-invalid={qErr ? true : undefined}
                      aria-describedby={qErr ? `ck-quote-${i}-err` : undefined}
                      onChange={(e) => edit(updateRow(claim, i, { quote: e.target.value }))}
                    />
                    {qErr ? (
                      <p className={styles.error} id={`ck-quote-${i}-err`}>
                        {qErr}
                      </p>
                    ) : null}
                  </div>
                </div>
              );
            })}
            <div>
              <button type="button" className={styles.btn} disabled={claim.citations.length >= MAX_ROWS} onClick={() => edit(addRow(claim))}>
                Add a citation
              </button>
            </div>
            {limited && replay.status === 'ready' ? (
              <p className={styles.hint}>The R1 draft cited {replay.r1.citedInDraft} items. The tester takes {MAX_ROWS}, so the first {MAX_ROWS} are loaded.</p>
            ) : null}
          </fieldset>

          <label className={ck.checkbox}>
            <input type="checkbox" checked={ignoreSeen} onChange={(e) => setIgnoreSeen(e.target.checked)} />
            <span>Ignore the seen-in-run rule (check the quote even if the R1 run never read the item)</span>
          </label>

          {origin ? <p className={ck.origin}>{origin}</p> : null}

          <div>
            <button type="submit" className={`${styles.btn} ${styles.btnPrimary}`}>
              Check now
            </button>
          </div>
        </form>

        <section className={ck.report} aria-labelledby="check-report-heading" aria-busy={report.status === 'loading'}>
          <ReportPane report={report} sentence={claim.sentence} ignoreSeen={ignoreSeen} headingRef={headingRef} onRetry={checkNow} />
        </section>
      </div>
    </div>
  );
}

function ReportPane({
  report,
  sentence,
  ignoreSeen,
  headingRef,
  onRetry,
}: {
  report: ReportState;
  sentence: string;
  ignoreSeen: boolean;
  headingRef: RefObject<HTMLHeadingElement | null>;
  onRetry: () => void;
}): ReactNode {
  const heading = (
    <h2 ref={headingRef} tabIndex={-1} className={ck.reportHeading} id="check-report-heading">
      Checker report
    </h2>
  );
  switch (report.status) {
    case 'ok':
      return <CheckReport response={report.response} sentence={sentence} ignoreSeen={ignoreSeen} headingRef={headingRef} />;
    case 'loading':
      return report.previous ? (
        <>
          <CheckReport response={report.previous} sentence={sentence} ignoreSeen={ignoreSeen} headingRef={headingRef} />
          <p className={ck.muted} role="status">
            Checking.
          </p>
        </>
      ) : (
        <>
          {heading}
          <p role="status">Checking.</p>
        </>
      );
    case 'invalid':
      return (
        <>
          {heading}
          <p>Fix the marked fields to see the report.</p>
        </>
      );
    case 'unavailable':
      return (
        <>
          {heading}
          <p role="alert">The checker is unavailable: the R1 recording it takes its ledger from is missing. Nothing was checked.</p>
        </>
      );
    case 'rate_limited':
      return (
        <>
          {heading}
          <p role="alert">Too many checks from this address. {retryText(report.retryAfterS)}</p>
          <button type="button" className={styles.btn} onClick={onRetry}>
            Check again
          </button>
        </>
      );
    case 'network':
      return (
        <>
          {heading}
          <p role="alert">Could not reach the server.</p>
          <button type="button" className={styles.btn} onClick={onRetry}>
            Try again
          </button>
        </>
      );
    case 'error':
      return (
        <>
          {heading}
          <p role="alert">The check did not run: {report.message}</p>
        </>
      );
    case 'idle':
      return (
        <>
          {heading}
          <p>Enter a citation to see the report.</p>
        </>
      );
  }
}

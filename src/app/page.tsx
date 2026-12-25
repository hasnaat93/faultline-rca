'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { PipelineResult } from '@/agent/types';
import type { RunSummary } from './api-types';
import type { ExampleState } from './components/DraftVsFinal';
import { InvestigationView } from './components/InvestigationView';
import { EmptyState, ErrorState, LoadingState } from './components/States';
import { loadReplay, loadRuns, UiError } from './ui-lib/api';
import { INTRO, replayNoteText, runOptionText } from './ui-lib/runs';
import { useAfter } from './ui-lib/hooks';
import { isCleanRun } from './ui-lib/strip';

type Runs = { status: 'loading' } | { status: 'error'; code: string; message: string } | { status: 'ready'; runs: RunSummary[] };
type Replay = { status: 'loading' } | { status: 'error'; code: string; message: string } | { status: 'ready'; result: PipelineResult };

const FIRST_RUN = 'R1';
const EXAMPLE_RUN = 'R5';

function describe(e: unknown): { code: string; message: string } {
  if (e instanceof UiError) {
    if (e.code === 'rate_limited') {
      return { code: e.code, message: `Too many replays from this address. ${e.retryAfterS ? `Try again in ${e.retryAfterS} seconds.` : 'Try again shortly.'}` };
    }
    return { code: e.code, message: e.code === 'network' ? 'The server could not be reached.' : 'The server could not return this run.' };
  }
  return { code: 'unexpected', message: 'Something went wrong while loading this run.' };
}

function initialRun(runs: readonly RunSummary[]): string | null {
  if (runs.length === 0) return null;
  const wanted = typeof window === 'undefined' ? null : new URLSearchParams(window.location.search).get('run');
  if (wanted && runs.some((r) => r.run_id === wanted)) return wanted;
  return runs.find((r) => r.run_id === FIRST_RUN)?.run_id ?? runs[0]!.run_id;
}

/** One plain sentence on what the tool does and for whom, then the investigation. */
export default function InvestigationPage() {
  return (
    <>
      <p className="intro">{INTRO}</p>
      <Investigation />
    </>
  );
}

/** The investigation screen: loads the run list and one replay, with its loading, empty and error states. */
function Investigation() {
  const [runs, setRuns] = useState<Runs>({ status: 'loading' });
  const [runId, setRunId] = useState<string | null>(null);
  const [replay, setReplay] = useState<Replay>({ status: 'loading' });
  const [example, setExample] = useState<ExampleState>({ status: 'none' });
  const [replaying, setReplaying] = useState(false);
  const [replayNote, setReplayNote] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const serial = useRef(0);

  // The run list.
  useEffect(() => {
    const ac = new AbortController();
    setRuns({ status: 'loading' });
    loadRuns(ac.signal)
      .then((r) => {
        setRuns({ status: 'ready', runs: r.runs });
        setRunId((cur) => cur ?? initialRun(r.runs));
      })
      .catch((e: unknown) => {
        if (ac.signal.aborted) return;
        setRuns({ status: 'error', ...describe(e) });
      });
    return () => ac.abort();
  }, [attempt]);

  // The replay of the selected run.
  useEffect(() => {
    if (runId === null) return;
    const mine = ++serial.current;
    setReplay({ status: 'loading' });
    setReplayNote(null);
    setExample({ status: 'none' });
    loadReplay(runId)
      .then((result) => {
        if (mine === serial.current) setReplay({ status: 'ready', result });
      })
      .catch((e: unknown) => {
        if (mine === serial.current) setReplay({ status: 'error', ...describe(e) });
      });
  }, [runId, attempt]);

  // A clean run shows the fixture-draft run as its second example.
  const result = replay.status === 'ready' ? replay.result : null;
  const hasExample = runs.status === 'ready' && runs.runs.some((r) => r.run_id === EXAMPLE_RUN);
  useEffect(() => {
    if (!result || !hasExample || runId === EXAMPLE_RUN || !isCleanRun(result)) {
      setExample({ status: 'none' });
      return;
    }
    let live = true;
    setExample({ status: 'loading' });
    loadReplay(EXAMPLE_RUN)
      .then((r) => live && setExample({ status: 'ready', runId: EXAMPLE_RUN, result: r }))
      .catch((e: unknown) => live && setExample({ status: 'error', code: describe(e).code }));
    return () => {
      live = false;
    };
  }, [result, hasExample, runId]);

  const selectRun = useCallback((id: string) => {
    setRunId(id);
    const url = new URL(window.location.href);
    url.searchParams.set('run', id);
    window.history.replaceState(null, '', url);
  }, []);

  const onReplay = useCallback(
    (drop: readonly string[] = []) => {
      if (runId === null) return;
      const mine = ++serial.current;
      setReplaying(true);
      setReplayNote(null);
      loadReplay(runId, { fresh: true, drop })
        .then((r) => {
          if (mine !== serial.current) return;
          setReplay({ status: 'ready', result: r });
          setReplayNote(replayNoteText(r, drop));
          // The divergence banner and the note are at the top of the page, and the control that asked is at the bottom.
          if (drop.length > 0) window.scrollTo({ top: 0 });
        })
        .catch((e: unknown) => {
          if (mine === serial.current) setReplayNote(`Replay failed (code ${describe(e).code}). ${describe(e).message}`);
        })
        .finally(() => {
          if (mine === serial.current) setReplaying(false);
        });
    },
    [runId],
  );

  const loading = runs.status === 'loading' || (runs.status === 'ready' && runs.runs.length > 0 && replay.status === 'loading');
  const still = useAfter(3000, loading);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  if (runs.status === 'error') return <ErrorState code={runs.code} message={runs.message} onRetry={retry} />;
  if (runs.status === 'loading') return <LoadingState stillRunning={still} />;
  if (runs.runs.length === 0) return <EmptyState />;
  const summary = runs.runs.find((r) => r.run_id === runId) ?? runs.runs[0]!;
  const chosen = runId ?? summary.run_id;

  if (replay.status === 'error') {
    return (
      <>
        <RunPicker runs={runs.runs} runId={chosen} onSelect={selectRun} />
        <ErrorState code={replay.code} message={replay.message} onRetry={retry} />
      </>
    );
  }
  if (replay.status === 'loading') {
    return (
      <>
        <RunPicker runs={runs.runs} runId={chosen} onSelect={selectRun} />
        <LoadingState stillRunning={still} />
      </>
    );
  }
  return (
    <InvestigationView
      key={chosen}
      runs={runs.runs}
      runId={chosen}
      result={replay.result}
      title={summary.title}
      example={example}
      onSelectRun={selectRun}
      onReplay={onReplay}
      replaying={replaying}
      replayNote={replayNote}
    />
  );
}

/** While a run loads, the selector stays usable so a failed run can be left. */
function RunPicker({ runs, runId, onSelect }: { runs: readonly RunSummary[]; runId: string; onSelect: (id: string) => void }) {
  return (
    <div className="run-controls loading-picker">
      <label htmlFor="run-loading" className="run-label">
        Run
      </label>
      <select id="run-loading" className="select" value={runId} onChange={(e) => onSelect(e.target.value)}>
        {runs.map((r) => (
          <option key={r.run_id} value={r.run_id}>
            {runOptionText(r)}
          </option>
        ))}
      </select>
    </div>
  );
}

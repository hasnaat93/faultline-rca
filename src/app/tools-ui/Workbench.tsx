'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { callTool } from './api-client';
import { LiveBadge } from './ui-bits';
import {
  ChangesFields,
  DocsFields,
  LogContextFields,
  MetricFields,
  RowsFields,
  SearchLogsFields,
  fieldId,
} from './workbench-fields';
import {
  TAB_IDS,
  TAB_TITLES,
  buildRequest,
  continueForm,
  defaultForm,
  placeServerError,
  requestJson,
  stripFieldPrefix,
  toResultView,
  type FieldErrors,
  type LogsMode,
  type TabId,
  type ToolForm,
  type WorkbenchTool,
} from './workbench-model';
import { Results, type ResultState } from './workbench-results';
import styles from './tools-ui.module.css';
import wb from './workbench.module.css';

function toolOf(tab: TabId, logsMode: LogsMode): WorkbenchTool {
  switch (tab) {
    case 'rows':
      return 'query_rows';
    case 'logs':
      return logsMode === 'search' ? 'search_logs' : 'get_log_context';
    case 'metrics':
      return 'get_metric';
    case 'changes':
      return 'list_changes';
    case 'docs':
      return 'search_docs';
  }
}

type Forms = Record<WorkbenchTool, ToolForm>;
const initialForms = (): Forms => ({
  query_rows: defaultForm('query_rows'),
  search_logs: defaultForm('search_logs'),
  get_log_context: defaultForm('get_log_context'),
  get_metric: defaultForm('get_metric'),
  list_changes: defaultForm('list_changes'),
  search_docs: defaultForm('search_docs'),
});

export function Workbench(): ReactNode {
  const [tab, setTab] = useState<TabId>('rows');
  const [logsMode, setLogsMode] = useState<LogsMode>('search');
  const [forms, setForms] = useState<Forms>(initialForms);
  const [results, setResults] = useState<Partial<Record<WorkbenchTool, ResultState>>>({});
  /** The form each result answered, to tell whether a server message still describes what is on screen. */
  const [ranWith, setRanWith] = useState<Partial<Record<WorkbenchTool, ToolForm>>>({});
  const [showErrors, setShowErrors] = useState<Partial<Record<WorkbenchTool, boolean>>>({});
  const aborts = useRef<Partial<Record<WorkbenchTool, AbortController>>>({});
  const started = useRef(false);

  const tool = toolOf(tab, logsMode);
  const form = forms[tool];

  const run = useCallback(async (t: WorkbenchTool, f: ToolForm) => {
    const built = buildRequest(f);
    if (!built.ok) {
      setShowErrors((s) => ({ ...s, [t]: true }));
      const first = Object.keys(built.errors)[0];
      if (first && first !== '_form') requestAnimationFrame(() => document.getElementById(fieldId(t, first))?.focus());
      return;
    }
    aborts.current[t]?.abort();
    const ac = new AbortController();
    aborts.current[t] = ac;
    setShowErrors((s) => ({ ...s, [t]: false }));
    setRanWith((r) => ({ ...r, [t]: f }));
    setResults((r) => ({ ...r, [t]: { status: 'loading', request: built.request } }));
    const outcome = await callTool(t, built.request, ac.signal);
    if (ac.signal.aborted) return;
    const state: ResultState = { status: 'done', request: built.request, outcome };
    if (outcome.kind === 'ok') state.view = toResultView(outcome.body);
    setResults((r) => ({ ...r, [t]: state }));
  }, []);

  // The first tab opens on a real example: send it once.
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void run('query_rows', forms.query_rows);
    const pending = aborts.current;
    return () => {
      for (const ac of Object.values(pending)) ac?.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const setForm = (next: ToolForm) => setForms((f) => ({ ...f, [next.tool]: next }));

  const built = useMemo(() => buildRequest(form), [form]);
  const clientErrors: FieldErrors = showErrors[tool] && !built.ok ? built.errors : {};
  const result = results[tool];

  // A server message belongs under its field only while the form is the one that was sent.
  let serverField: { field: string; message: string } | null = null;
  if (result?.outcome?.kind === 'error' && ranWith[tool] === form) {
    const placed = placeServerError(form, result.outcome);
    if (placed.field) serverField = { field: placed.field, message: stripFieldPrefix(placed.message, result.outcome.field) };
  }
  const errors: FieldErrors = serverField ? { [serverField.field]: serverField.message, ...clientErrors } : clientErrors;

  const view = result?.view;
  const next = view ? continueForm(form, view) : null;

  const onTabKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    const i = TAB_IDS.indexOf(tab);
    let to: number | null = null;
    if (e.key === 'ArrowRight') to = (i + 1) % TAB_IDS.length;
    else if (e.key === 'ArrowLeft') to = (i - 1 + TAB_IDS.length) % TAB_IDS.length;
    else if (e.key === 'Home') to = 0;
    else if (e.key === 'End') to = TAB_IDS.length - 1;
    if (to === null) return;
    e.preventDefault();
    const id = TAB_IDS[to]!;
    setTab(id);
    document.getElementById(`wb-tab-${id}`)?.focus();
  };

  return (
    <div>
      <div className={styles.head}>
        <h1>Workbench</h1>
        <LiveBadge />
        <p className={styles.lede}>
          Run the same evidence queries the agent uses, on the synthetic Northfield Fresh data. Same schemas, same limits, same read-only policy. No model is called.
        </p>
      </div>

      <div className={wb.tabs} role="tablist" aria-label="Evidence queries">
        {TAB_IDS.map((id) => (
          <button
            key={id}
            id={`wb-tab-${id}`}
            type="button"
            role="tab"
            className={wb.tab}
            aria-selected={tab === id}
            aria-controls="wb-panel"
            tabIndex={tab === id ? 0 : -1}
            onClick={() => setTab(id)}
            onKeyDown={onTabKey}
          >
            {TAB_TITLES[id]}
          </button>
        ))}
      </div>

      <div id="wb-panel" role="tabpanel" aria-labelledby={`wb-tab-${tab}`} className={wb.layout}>
        <form
          className={wb.form}
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            void run(tool, form);
          }}
        >
          {tab === 'logs' ? (
            <fieldset className={wb.group}>
              <legend className={styles.label}>Query</legend>
              <div className={wb.checks}>
                {(
                  [
                    ['search', 'Search lines'],
                    ['context', 'Lines around an id'],
                  ] as const
                ).map(([v, text]) => (
                  <label key={v} className={wb.check}>
                    <input type="radio" name="wb-logs-mode" checked={logsMode === v} onChange={() => setLogsMode(v)} />
                    <span>{text}</span>
                  </label>
                ))}
              </div>
            </fieldset>
          ) : null}

          {form.tool === 'query_rows' ? <RowsFields form={form} errors={errors} onChange={setForm} /> : null}
          {form.tool === 'search_logs' ? <SearchLogsFields form={form} errors={errors} onChange={setForm} /> : null}
          {form.tool === 'get_log_context' ? <LogContextFields form={form} errors={errors} onChange={setForm} /> : null}
          {form.tool === 'get_metric' ? <MetricFields form={form} errors={errors} onChange={setForm} /> : null}
          {form.tool === 'list_changes' ? <ChangesFields form={form} errors={errors} onChange={setForm} /> : null}
          {form.tool === 'search_docs' ? <DocsFields form={form} errors={errors} onChange={setForm} /> : null}

          {clientErrors._form ? (
            <p className={styles.error} role="alert">
              {clientErrors._form}
            </p>
          ) : null}
          {result?.outcome?.kind === 'error' && ranWith[tool] === form && !serverField ? (
            <p className={styles.error} role="alert">
              {result.outcome.message}
            </p>
          ) : null}

          <div className={wb.actions}>
            <button type="submit" className={`${styles.btn} ${styles.btnPrimary}`} disabled={result?.status === 'loading'}>
              {result?.status === 'loading' ? 'Running' : 'Run'}
            </button>
            <button
              type="button"
              className={styles.btn}
              onClick={() => {
                setShowErrors((s) => ({ ...s, [tool]: false }));
                setForm(defaultForm(tool));
              }}
            >
              Reset example
            </button>
          </div>

          <RequestBlock tool={tool} request={built.ok ? built.request : null} />
        </form>

        <section aria-label="Result">
          <h2>Result</h2>
          <Results
            tool={tool}
            state={result}
            onRetry={() => void run(tool, form)}
            onContinue={
              next
                ? () => {
                    setForm(next);
                    void run(tool, next);
                  }
                : null
            }
          />
        </section>
      </div>
    </div>
  );
}

function RequestBlock({ tool, request }: { tool: WorkbenchTool; request: Record<string, unknown> | null }): ReactNode {
  const [copied, setCopied] = useState<'idle' | 'ok' | 'failed'>('idle');
  const text = request ? requestJson(tool, request) : null;
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const copy = async () => {
    if (!text) return;
    let ok = false;
    try {
      await navigator.clipboard.writeText(text);
      ok = true;
    } catch {
      ok = false;
    }
    setCopied(ok ? 'ok' : 'failed');
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied('idle'), 3000);
  };

  return (
    <details className={wb.request}>
      <summary>Request as the agent would send it</summary>
      {text ? (
        <>
          <pre className={styles.mono} aria-label="Request JSON">
            {text}
          </pre>
          <div className={wb.requestBar}>
            <button type="button" className={styles.btn} onClick={() => void copy()}>
              Copy
            </button>
            <span role="status" className={styles.hint}>
              {copied === 'ok' ? 'Copied.' : copied === 'failed' ? 'Copy failed. Select the text and copy it.' : 'The body of POST /api/tool/' + tool + ' is the arguments.'}
            </span>
          </div>
        </>
      ) : (
        <pre className={styles.mono}>Fix the marked fields to see the request.</pre>
      )}
    </details>
  );
}

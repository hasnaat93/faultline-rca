import { describe, expect, it } from 'vitest';
import { specsForRole } from '@/contract/registry';
import type { EvidenceCallOutcome, EvidenceClient } from '@/mcp/client';
import { REVIEWER_PROMPT, buildReviewerPrompt } from '@/agent/prompts/reviewer';
import { buildRevisionPrompt } from '@/agent/prompts/orchestrator';
import { createScriptedDriver, type ScriptedEntry } from './helpers/scripted-driver';
import { IDS, MINI_INCIDENT, makeMiniStore, makeToolClient, runScriptedPipeline, scriptedDraft, scriptedEntries, scriptedRevised } from './helpers/make-scripted-recording';

/** AC11: the reviewer's model input is the incident report, the draft and its own tool results. */
const MARK_NOTE = 'ORCH-NOTE-MARKER-7f3a';
const MARK_TEXT = 'ORCH-TEXT-MARKER-91bc';
const MARK_TOOL = 'ORCH-TOOL-MARKER-c20d';
const MARK_REVIEWER_NOTE = 'REV-NOTE-MARKER-44e1';
const MARK_REVIEWER_TOOL = 'REV-TOOL-MARKER-b8a6';

/** The tools the orchestrator alone calls (list_sources, list_changes) and the reviewer alone calls (search_docs) carry a marker in their results. */
function markedClient(inner: EvidenceClient): EvidenceClient {
  return {
    listTools: () => inner.listTools(),
    get callCount() {
      return inner.callCount;
    },
    close: () => inner.close(),
    async callTool(name: string, args: unknown): Promise<EvidenceCallOutcome> {
      const r = await inner.callTool(name, args);
      if (r.isError) return r;
      const body = JSON.parse(r.text) as Record<string, unknown>;
      if (name === 'list_sources') body.marker = MARK_TOOL;
      if (name === 'search_docs') body.marker = MARK_REVIEWER_TOOL;
      return { isError: false, text: JSON.stringify(body) };
    },
  };
}

function markNotes(entries: ScriptedEntry[]): ScriptedEntry[] {
  return entries.map((e, i): ScriptedEntry => {
    if (!('toolCalls' in e)) return e;
    const reviewer = i === 4 || i === 5;
    return { ...e, note: `${e.note} ${reviewer ? MARK_REVIEWER_NOTE : MARK_NOTE}`, ...(reviewer ? {} : { text: MARK_TEXT }) };
  });
}

async function run(extra: { separateReviewerDriver?: boolean } = {}) {
  const store = makeMiniStore();
  const client = markedClient(makeToolClient(store));
  const entries = markNotes(scriptedEntries());
  const single = createScriptedDriver(entries);
  const orchestrator = extra.separateReviewerDriver ? createScriptedDriver([...entries.slice(0, 4), ...entries.slice(6)]) : single;
  const reviewer = extra.separateReviewerDriver ? createScriptedDriver(entries.slice(4, 6)) : single;
  const { result } = await runScriptedPipeline({ store, client, driver: orchestrator, reviewerDriver: reviewer });
  return { result, orchestrator, reviewer, entries };
}

describe('reviewer independence (AC11)', () => {
  it('no marker from the orchestrator ever reaches a reviewer request', async () => {
    const { result, orchestrator } = await run();
    expect(result.state).toBe('completed');
    const reviewerRequests = orchestrator.requests.filter((r) => r.role === 'reviewer');
    expect(reviewerRequests.map((r) => r.seq)).toEqual([4, 5]);
    for (const req of reviewerRequests) {
      const wire = JSON.stringify(req);
      for (const m of [MARK_NOTE, MARK_TEXT, MARK_TOOL]) expect(wire).not.toContain(m);
    }
    // The test is meaningful: the markers are really in the orchestrator's own context.
    const revise = JSON.stringify(orchestrator.requests.find((r) => r.phase === 'revise'));
    for (const m of [MARK_NOTE, MARK_TEXT, MARK_TOOL]) expect(revise).toContain(m);
  });

  it('with a separate reviewer driver the same holds, and that driver sees nothing but reviewer requests', async () => {
    const { reviewer, orchestrator } = await run({ separateReviewerDriver: true });
    expect(reviewer.requests.map((r) => r.role)).toEqual(['reviewer', 'reviewer']);
    for (const req of reviewer.requests) {
      const wire = JSON.stringify(req);
      for (const m of [MARK_NOTE, MARK_TEXT, MARK_TOOL]) expect(wire).not.toContain(m);
    }
    expect(JSON.stringify(orchestrator.requests)).toContain(MARK_NOTE);
  });

  it('the first reviewer message is exactly the incident report and the draft, and its system prompt is the reviewer prompt', async () => {
    const { reviewer } = await run({ separateReviewerDriver: true });
    const first = reviewer.requests[0]!;
    expect(first.transcript).toEqual([{ kind: 'user', text: buildReviewerPrompt(MINI_INCIDENT, scriptedDraft()) }]);
    expect(first.system).toBe(REVIEWER_PROMPT);
    expect(first.tools.map((t) => t.name)).toEqual(specsForRole('reviewer').map((t) => t.name));
    // The second request adds only the reviewer's own step and its own tool results.
    const second = reviewer.requests[1]!;
    expect(second.transcript.map((m) => m.kind)).toEqual(['user', 'assistant', 'tool_results']);
    expect(JSON.stringify(second.transcript.slice(1))).toContain(MARK_REVIEWER_NOTE);
  });

  it('nothing of the reviewer but its verdict and objections reaches the orchestrator revision', async () => {
    const { orchestrator, result } = await run();
    const revise = orchestrator.requests.find((r) => r.phase === 'revise')!;
    const wire = JSON.stringify(revise);
    expect(wire).not.toContain(MARK_REVIEWER_NOTE);
    expect(wire).not.toContain(MARK_REVIEWER_TOOL);
    expect(revise.transcript.at(-1)).toEqual({ kind: 'user', text: buildRevisionPrompt(result.review!) });
    // The reviewer's objections do reach it (that is the point of the revision).
    expect(wire).toContain('O1 on C2');
  });

  it('the checker ledger is the orchestrator ledger only; the reviewer ledger is separate and shown per citation', async () => {
    const revised = scriptedRevised();
    // A citation to an item only the reviewer read (a doc), and one to an item only the orchestrator read.
    revised.claims.push({
      id: 'C6',
      text: 'The runbook says a zone with no capacity profile offers no slots.',
      role: 'fact',
      label: 'likely',
      citations: [{ evidence_id: IDS.doc, quote: 'A zone with no capacity profile offers no slots' }],
    });
    const { result } = await runScriptedPipeline({ entries: scriptedEntries({ revised }) });
    expect(result.ledgers.reviewer).toEqual(expect.arrayContaining([IDS.doc, IDS.auditRow]));
    expect(result.ledgers.reviewer).not.toContain(IDS.log);
    expect(result.ledgers.orchestrator).not.toContain(IDS.doc);
    expect(result.ledgers.orchestrator).toContain(IDS.log);
    expect(new Set(result.ledgers.orchestrator)).not.toEqual(new Set(result.ledgers.reviewer));

    const c6 = result.final!.claims.find((c) => c.id === 'C6')!;
    expect(c6.citations[0]).toMatchObject({ evidence_id: IDS.doc, status: 'not_seen', read_by_reviewer: true });
    expect(c6.label).toBe('removed'); // the reviewer's reading does not count for the checker
    const c1 = result.final!.claims.find((c) => c.id === 'C1')!;
    expect(c1.citations.map((c) => [c.status, c.read_by_reviewer])).toEqual([
      ['ok', false],
      ['ok', false],
    ]);
  });

  it('in fixture mode the reviewer is just as isolated: first message and system prompt only', async () => {
    const reviewerOnly = scriptedEntries().slice(4, 6);
    const driver = createScriptedDriver(reviewerOnly);
    const fixtureDraft = scriptedDraft();
    await runScriptedPipeline({ mode: 'review-fixture', fixtureDraft, driver });
    expect(driver.requests[0]!.transcript).toEqual([{ kind: 'user', text: buildReviewerPrompt(MINI_INCIDENT, fixtureDraft) }]);
    expect(driver.requests.every((r) => r.role === 'reviewer')).toBe(true);
  });
});

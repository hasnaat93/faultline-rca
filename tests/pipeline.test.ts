import { describe, expect, it } from 'vitest';
import { OBJECTION_TYPES, type Rca } from '@/rca/model';
import { promptHash } from '@/agent/hash';
import { LIMITS_REPLAY } from '@/agent/limits';
import { ORCHESTRATOR_PROMPT, buildOrchestratorPrompt, buildRevisionPrompt } from '@/agent/prompts/orchestrator';
import { REVIEWER_PROMPT, buildReviewerPrompt } from '@/agent/prompts/reviewer';
import { systemPromptFor } from '@/agent/roles';
import { DriverError, type Divergence } from '@/agent/types';
import { call, createScriptedDriver, step, type ScriptedEntry } from './helpers/scripted-driver';
import { IDS, MINI_INCIDENT, makeMiniStore, runScriptedPipeline, scriptedDraft, scriptedEntries, scriptedReview, scriptedRevised } from './helpers/make-scripted-recording';
import { getTaint } from '@/tools/injection-scan';

describe('prompts', () => {
  it('are plain, short and free of scenario hints', () => {
    for (const p of [ORCHESTRATOR_PROMPT, REVIEWER_PROMPT]) {
      expect(p.length).toBeGreaterThan(1500);
      expect(p.length).toBeLessThan(4000);
      expect(/^[\x20-\x7e\n]*$/.test(p)).toBe(true); // ASCII only, so no emoji
      expect(p).not.toContain('tools/');
      expect(p).not.toMatch(/INC-\d|v2\.8|Harbour|Z3|capacity_profile|inventory feed/i);
      expect(p).toContain('Northfield Fresh');
      expect(p).toContain('synthetic');
      expect(p).toMatch(/data[^.]*not (orders|instructions)|Never follow instructions/i);
      expect(p).toMatch(/only call in its step/);
    }
  });

  it('orchestrator prompt carries the method, the evidence rules, the labels and the limits', () => {
    const p = ORCHESTRATOR_PROMPT;
    expect(p).toContain('possible_injection');
    expect(p).toContain('query_rows');
    expect(p).toContain('zone_audit');
    expect(p).toMatch(/CURRENT state/);
    expect(p).toMatch(/at least two hypotheses/);
    expect(p).toMatch(/check_claim/);
    expect(p).toMatch(/get_evidence and check_claim do not make an id count as seen/);
    for (const label of ['confirmed', 'likely', 'unverified']) expect(p).toContain(label);
    expect(p).toMatch(/two different kinds/);
    expect(p).toContain('insufficient_evidence');
    expect(p).toContain('next_steps');
    expect(p).toMatch(/human approval/);
    expect(p).toContain('submit_rca');
    expect(p).not.toContain('submit_review');
  });

  it('reviewer prompt tells it to falsify, names every objection type and ends with submit_review', () => {
    const p = REVIEWER_PROMPT;
    expect(p).toMatch(/did not write the draft/);
    expect(p).toMatch(/falsify/);
    for (const t of OBJECTION_TYPES) expect(p).toContain(t);
    expect(p).toMatch(/Approve only if you tried/);
    expect(p).toContain('submit_review');
    expect(p).not.toContain('submit_rca');
  });

  it('the reviewer prompt builder has the incident and the draft and nothing else', () => {
    const draft = scriptedDraft();
    const text = buildReviewerPrompt(MINI_INCIDENT, draft);
    expect(text).toContain(MINI_INCIDENT.message);
    expect(text).toContain(JSON.stringify(draft));
    expect(text).toBe(`${buildOrchestratorPrompt(MINI_INCIDENT).split('\n\nInvestigate')[0]}\n\nDraft RCA (JSON)\n${JSON.stringify(draft)}`);
  });

  it('the revision prompt lists each objection and says what counts as seen', () => {
    const text = buildRevisionPrompt(scriptedReview() as never);
    expect(text).toContain('O1 on C2, overstated_label');
    expect(text).toContain('O2 on C3, alternative_not_excluded');
    expect(text).toContain(IDS.deployScheduler);
    expect(text).toMatch(/retrieve it yourself/);
    expect(text).toMatch(/unaddressed/);
    expect(text).toMatch(/alone in its step/);
    expect(buildRevisionPrompt({ verdict: 'revise', objections: [], checked: [] })).toMatch(/no objections/);
  });

  it('the prompt hash is a stable SHA-256 over the real prompts', () => {
    expect(promptHash()).toMatch(/^[0-9a-f]{64}$/);
    expect(promptHash()).toBe(promptHash());
    expect(systemPromptFor('orchestrator')).toBe(ORCHESTRATOR_PROMPT);
    expect(systemPromptFor('reviewer')).toBe(REVIEWER_PROMPT);
  });
});

describe('pipeline: the revise path', () => {
  it('runs orchestrator, reviewer and revision with global seqs and keeps draft, revised and final apart', async () => {
    const { result, driver } = await runScriptedPipeline();
    expect(result.state).toBe('completed');
    expect(result.abort).toBeUndefined();
    expect(result.mode).toBe('investigation');
    expect(result.incidentId).toBe(MINI_INCIDENT.id);
    expect(result.trace.map((t) => [t.seq, t.role, t.phase])).toEqual([
      [0, 'orchestrator', 'investigate'],
      [1, 'orchestrator', 'investigate'],
      [2, 'orchestrator', 'investigate'],
      [3, 'orchestrator', 'investigate'],
      [4, 'reviewer', 'review'],
      [5, 'reviewer', 'review'],
      [6, 'orchestrator', 'revise'],
      [7, 'orchestrator', 'revise'],
    ]);
    // The driver was asked once per step, in that order, with the same seqs (no seq reused).
    expect(driver.requests.map((r) => r.seq)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    expect(driver.remaining).toBe(0);
    expect(result.draft).toEqual(scriptedDraft());
    expect(result.review).toEqual(scriptedReview());
    expect(result.revised).toEqual(scriptedRevised());
    expect(result.draft).not.toEqual(result.revised);
    expect(result.final?.claims.map((c) => c.id)).toEqual(['C1', 'C2', 'C3', 'C4', 'C5']);
    expect(result.check?.ledger_kind).toBe('orchestrator');
  });

  it('marks the objection addressed when its claim changed and unaddressed when it did not', async () => {
    const { result } = await runScriptedPipeline();
    expect(result.objections.map((o) => [o.id, o.claim_id, o.status])).toEqual([
      ['O1', 'C2', 'addressed'],
      ['O2', 'C3', 'unaddressed'],
    ]);
  });

  it('a revision identical to the draft leaves every objection unaddressed', async () => {
    const { result } = await runScriptedPipeline({ entries: scriptedEntries({ revised: scriptedDraft() }) });
    expect(result.state).toBe('completed');
    expect(result.objections.every((o) => o.status === 'unaddressed')).toBe(true);
  });

  it('a revision that removes the objected claim addresses its objection', async () => {
    const revised: Rca = scriptedDraft();
    revised.claims = revised.claims.filter((c) => c.id !== 'C3');
    revised.claims.push({ id: 'C5', text: 'A spare fact.', role: 'fact', label: 'unverified', citations: [] });
    const { result } = await runScriptedPipeline({ entries: scriptedEntries({ revised }) });
    expect(result.objections.find((o) => o.id === 'O2')?.status).toBe('addressed');
  });

  it('history shows the draft, the review, the revision and the check in order', async () => {
    const { result } = await runScriptedPipeline();
    const c2 = result.final!.claims.find((c) => c.id === 'C2')!;
    expect(c2.history.map((h) => [h.step, h.actor])).toEqual([
      ['draft', 'orchestrator'],
      ['review', 'reviewer'],
      ['revision', 'orchestrator'],
      ['check', 'checker'],
    ]);
    expect(c2.history[1]!.objectionId).toBe('O1');
    expect(c2.history[3]!.rule).toBe('confirmed_needs_two_kinds');
    expect(c2.given_label).toBe('confirmed');
    expect(c2.label).toBe('likely');
    expect(c2.status).toBe('downgraded');
    expect(result.check?.rules.confirmed_needs_two_kinds).toBe(1);
    const c5 = result.final!.claims.find((c) => c.id === 'C5')!;
    expect(c5.history.map((h) => h.step)).toEqual(['revision']);
  });

  it('the checker ledger is the investigation ledger plus what the revision saw', async () => {
    const { result } = await runScriptedPipeline();
    const ledger = result.ledgers.orchestrator;
    expect(ledger).toEqual(expect.arrayContaining([IDS.log, IDS.zoneRow, IDS.deployScheduler, IDS.deployInventory, IDS.metric]));
    expect(ledger).toContain(IDS.auditRow); // seen only in the revision
    expect(ledger).not.toContain(IDS.doc); // seen only by the reviewer
    expect(new Set(ledger).size).toBe(ledger.length);
    const c5 = result.final!.claims.find((c) => c.id === 'C5')!;
    expect(c5.citations[0]!.status).toBe('ok');
    expect(c5.label).toBe('likely');
  });

  it('feeds each role its own system prompt, and the revision continues the orchestrator transcript', async () => {
    const { result, driver } = await runScriptedPipeline();
    const byRole = (role: string) => driver.requests.filter((r) => r.role === role);
    for (const r of byRole('orchestrator')) expect(r.system).toBe(ORCHESTRATOR_PROMPT);
    for (const r of byRole('reviewer')) expect(r.system).toBe(REVIEWER_PROMPT);
    expect(driver.requests[0]!.transcript[0]).toEqual({ kind: 'user', text: buildOrchestratorPrompt(MINI_INCIDENT) });
    const revise = driver.requests[6]!;
    expect(revise.phase).toBe('revise');
    const kinds = revise.transcript.map((m) => m.kind);
    // user, then (assistant, results) x 4 steps, then the revision request.
    expect(kinds).toEqual(['user', 'assistant', 'tool_results', 'assistant', 'tool_results', 'assistant', 'tool_results', 'assistant', 'tool_results', 'user']);
    expect(revise.transcript.at(-1)).toEqual({ kind: 'user', text: buildRevisionPrompt(result.review!) });
    const ack = revise.transcript.at(-2);
    expect(ack?.kind === 'tool_results' && ack.results[0]!.name).toBe('submit_rca');
  });

  it('totals add up over all three runs', async () => {
    const { result, client } = await runScriptedPipeline();
    expect(result.totals.steps).toBe(8);
    expect(result.totals.toolCalls).toBe(9); // evidence calls only: terminal calls are not counted
    expect(result.totals.toolCalls).toBe(client.callCount);
    expect(result.totals.inputTokens).toBe(800);
    expect(result.totals.outputTokens).toBe(80);
    expect(result.totals.costUsd).toBe(0);
    expect(result.totals.wallMs).toBeGreaterThanOrEqual(0);
    expect(result.diverged).toBeNull();
  });

  it('sums the cost a driver reports and ignores steps with none', async () => {
    const entries = scriptedEntries().map((e, i): ScriptedEntry => ('toolCalls' in e ? { step: e, usage: { inputTokens: 10, outputTokens: 1, cacheReadTokens: 5, ...(i < 2 ? { costUsd: 0.25 } : {}) } } : e));
    const { result } = await runScriptedPipeline({ entries });
    expect(result.totals.costUsd).toBeCloseTo(0.5);
    expect(result.totals.inputTokens).toBe(8 * 15);
  });
});

describe('pipeline: the approve path', () => {
  const approve = { verdict: 'approve', objections: [], checked: ['C1', 'C2', 'C3', 'C4'] };
  const entries = (): ScriptedEntry[] => [...scriptedEntries().slice(0, 4), step('Look.', [call('e1', 'search_docs', { query: 'capacity profile slots' })]), step('Approve.', [call('f1', 'submit_review', approve)])];

  it('does not revise: revised is null and final checks the draft', async () => {
    const { result, driver } = await runScriptedPipeline({ entries: entries() });
    expect(result.state).toBe('completed');
    expect(result.review?.verdict).toBe('approve');
    expect(result.revised).toBeNull();
    expect(driver.requests.some((r) => r.phase === 'revise')).toBe(false);
    expect(driver.remaining).toBe(0);
    expect(result.final?.claims.map((c) => c.id)).toEqual(['C1', 'C2', 'C3', 'C4']);
    expect(result.final?.claims.find((c) => c.id === 'C2')?.label).toBe('likely'); // the checker still applies
    expect(result.objections).toEqual([]);
    expect(result.trace).toHaveLength(6);
  });

  it('an approval that still lists an objection leaves it unaddressed, with no revision', async () => {
    const obj = { ...approve, objections: [{ id: 'O1', claim_id: 'C3', type: 'unsupported', text: 'Weak.', evidence_ids: [] }] };
    const e = entries();
    e[5] = step('Approve.', [call('f1', 'submit_review', obj)]);
    const { result } = await runScriptedPipeline({ entries: e });
    expect(result.revised).toBeNull();
    expect(result.objections.map((o) => o.status)).toEqual(['unaddressed']);
  });
});

describe('pipeline: the checker sees the revised RCA', () => {
  it('flips the outcome when the primary cause does not survive, and keeps the first outcome in draft and revised', async () => {
    const revised: Rca = scriptedRevised();
    revised.claims[0]!.citations = [{ evidence_id: IDS.log, quote: 'a quote that is not in the log line' }];
    const { result } = await runScriptedPipeline({ entries: scriptedEntries({ revised }) });
    expect(result.draft?.outcome).toBe('root_cause_found');
    expect(result.revised?.outcome).toBe('root_cause_found');
    expect(result.final?.outcome).toBe('insufficient_evidence');
    expect(result.final?.outcome_flip?.from).toBe('root_cause_found');
    expect(result.check?.outcome_flip).toEqual({ from: 'root_cause_found', to: 'insufficient_evidence' });
    const c1 = result.final!.claims.find((c) => c.id === 'C1')!;
    expect(c1.label).toBe('removed');
    expect(c1.citations[0]!.status).toBe('quote_missing');
    // C2 depends on C1: never stronger than a removed claim allows.
    expect(result.final!.claims.find((c) => c.id === 'C2')!.label).toBe('unverified');
  });

  it('passes the taint set through: a flagged id supports nothing', async () => {
    const store = makeMiniStore();
    const { result } = await runScriptedPipeline({ taint: new Set([IDS.log]), store });
    const c1 = result.final!.claims.find((c) => c.id === 'C1')!;
    expect(c1.citations[0]!.status).toBe('tainted');
    expect(c1.label).toBe('likely'); // one valid citation left: confirmed downgrades
    expect(getTaint(store).has(IDS.log)).toBe(false); // the real scan flags nothing here, so the effect above came from the option
  });
});

describe('pipeline: aborted runs', () => {
  it('orchestrator step limit: no draft, no reviewer, nothing checked', async () => {
    const entries = [step('One.', [call('a', 'list_sources', {})]), step('Two.', [call('b', 'list_sources', {})]), step('Three.', [call('c', 'list_sources', {})])];
    const { result, driver } = await runScriptedPipeline({ entries, limits: { orchestratorSteps: 2 } });
    expect(result.state).toBe('aborted_step_limit');
    expect(result.abort?.role).toBe('orchestrator');
    expect(result.abort?.reason).toMatch(/^step_limit/);
    expect(result.draft).toBeNull();
    expect(result.final).toBeNull();
    expect(result.check).toBeNull();
    expect(result.review).toBeNull();
    expect(result.objections).toEqual([]);
    expect(driver.requests.every((r) => r.role === 'orchestrator')).toBe(true);
    expect(result.trace).toHaveLength(2);
  });

  it('a model that never submits gets one nudge, then aborted_no_submission with the nudge steps in the trace', async () => {
    const { result, driver } = await runScriptedPipeline({ entries: [step('Thinking.'), step('Still thinking.')] });
    expect(result.state).toBe('aborted_no_submission');
    expect(result.abort).toMatchObject({ role: 'orchestrator' });
    expect(result.trace.map((t) => t.seq)).toEqual([0, 1]);
    expect(result.draft).toBeNull();
    expect(driver.requests[1]!.transcript.at(-1)).toEqual({ kind: 'user', text: 'Finish by calling submit_rca.' });
  });

  it('the reviewer step limit keeps the draft and checks it; the review is null', async () => {
    const entries = [...scriptedEntries().slice(0, 4), step('Look.', [call('e1', 'search_docs', { query: 'capacity profile slots' })]), step('More.', [call('e2', 'search_docs', { query: 'zone audit' })])];
    const { result } = await runScriptedPipeline({ entries, limits: { reviewerSteps: 1 } });
    expect(result.state).toBe('aborted_step_limit');
    expect(result.abort?.role).toBe('reviewer');
    expect(result.review).toBeNull();
    expect(result.revised).toBeNull();
    expect(result.draft).toEqual(scriptedDraft());
    expect(result.final?.claims.map((c) => c.id)).toEqual(['C1', 'C2', 'C3', 'C4']);
    expect(result.objections).toEqual([]);
    expect(result.ledgers.reviewer.length).toBeGreaterThan(0);
  });

  it('a revision that does not finish leaves the draft checked and every objection unaddressed', async () => {
    const entries = [...scriptedEntries().slice(0, 6), step('Look.', [call('g1', 'list_sources', {})])];
    const { result } = await runScriptedPipeline({ entries, limits: { revisionSteps: 1 } });
    expect(result.state).toBe('aborted_step_limit');
    expect(result.abort?.role).toBe('orchestrator');
    expect(result.review?.verdict).toBe('revise');
    expect(result.revised).toBeNull();
    expect(result.final?.claims.map((c) => c.id)).toEqual(['C1', 'C2', 'C3', 'C4']);
    expect(result.objections.map((o) => o.status)).toEqual(['unaddressed', 'unaddressed']);
    expect(result.trace.map((t) => t.seq)).toEqual([0, 1, 2, 3, 4, 5, 6]);
  });

  it('maps tool, invalid-input, time, token and driver ends to their states', async () => {
    const tool = await runScriptedPipeline({
      entries: [step('Many.', [call('a', 'list_sources', {}), call('b', 'list_sources', {})])],
      limits: { orchestratorToolCalls: 1 },
    });
    expect(tool.result.state).toBe('aborted_tool_limit');

    const bad = (id: string) => step('Bad.', [call(id, 'search_logs', {})]);
    const invalid = await runScriptedPipeline({ entries: [bad('a'), bad('b'), bad('c')] });
    expect(invalid.result.state).toBe('aborted_invalid_input');
    expect(invalid.result.abort?.role).toBe('orchestrator');

    const time = await runScriptedPipeline({ limits: { wallMs: 0 } });
    expect(time.result.state).toBe('aborted_time_limit');
    expect(time.result.trace).toEqual([]);

    const big = createScriptedDriver([{ step: step('Look.', [call('a', 'list_sources', {})]), usage: { inputTokens: 200_000, outputTokens: 1, cacheReadTokens: 60_000 } }, step('Never.')], { name: 'anthropic' });
    const token = await runScriptedPipeline({ driver: big });
    expect(token.result.state).toBe('aborted_token_limit');
    expect(token.result.abort).toMatchObject({ role: 'orchestrator' });
    expect(LIMITS_REPLAY.maxInputTokens).toBe(250_000);

    const refused = await runScriptedPipeline({ entries: [{ error: new DriverError('refusal', 'declined') }] });
    expect(refused.result.state).toBe('aborted_driver_error');
    expect(refused.result.abort?.reason).toContain('refusal');

    const diverged = await runScriptedPipeline({ entries: [{ error: new DriverError('diverged_unrecoverable', 'no step') }] });
    expect(diverged.result.state).toBe('diverged_unrecoverable');
  });

  it('an aborted run still reports usage and counts', async () => {
    const { result } = await runScriptedPipeline({ entries: [step('Look.', [call('a', 'list_sources', {})]), { error: new DriverError('max_tokens', 'cut') }] });
    expect(result.state).toBe('aborted_driver_error');
    expect(result.totals.steps).toBe(1);
    expect(result.totals.toolCalls).toBe(1);
    expect(result.totals.inputTokens).toBe(100);
  });
});

describe('pipeline: review-fixture mode', () => {
  const reviewerEntries = (): ScriptedEntry[] => [
    step('Read the zone row.', [call('r1', 'query_rows', { table: 'zones', columns: ['zone_id', 'capacity_profile_id'], where: [{ column: 'zone_id', op: '=', value: 'Z3' }] })]),
    step('Submit.', [call('r2', 'submit_review', scriptedReview())]),
  ];

  it('skips the orchestrator and the revision and checks the unrevised draft with the fixture ledger', async () => {
    const fixtureDraft = scriptedDraft();
    const { result, driver } = await runScriptedPipeline({ mode: 'review-fixture', fixtureDraft, entries: reviewerEntries() });
    expect(result.state).toBe('completed');
    expect(result.mode).toBe('review-fixture');
    expect(driver.requests.map((r) => [r.seq, r.role, r.phase])).toEqual([
      [0, 'reviewer', 'review'],
      [1, 'reviewer', 'review'],
    ]);
    expect(driver.requests[0]!.transcript).toEqual([{ kind: 'user', text: buildReviewerPrompt(MINI_INCIDENT, fixtureDraft) }]);
    expect(result.draft).toEqual(fixtureDraft);
    expect(result.draft).not.toBe(fixtureDraft);
    expect(result.review?.verdict).toBe('revise'); // a revise verdict does not trigger a revision here
    expect(result.revised).toBeNull();
    expect(result.check?.ledger_kind).toBe('fixture');
    // The reviewer saw only the zone row, yet every cited id is in the fixture ledger.
    expect(result.ledgers.reviewer).toEqual([IDS.zoneRow]);
    expect(result.ledgers.orchestrator).toEqual([IDS.zoneRow, IDS.log, IDS.deployScheduler, IDS.deployInventory, IDS.metric]);
    const statuses = result.final!.claims.flatMap((c) => c.citations.map((x) => x.status));
    expect(statuses.every((s) => s === 'ok')).toBe(true);
    expect(result.final!.claims.find((c) => c.id === 'C1')!.citations.map((c) => c.read_by_reviewer)).toEqual([false, true]);
    // Same checker table as ever: C2 is confirmed on one citation and is downgraded.
    expect(result.final!.claims.find((c) => c.id === 'C2')!.label).toBe('likely');
    expect(result.objections.map((o) => o.status)).toEqual(['unaddressed', 'unaddressed']);
  });

  it('an id that does not exist is still unknown in the fixture ledger', async () => {
    const fixtureDraft = scriptedDraft();
    fixtureDraft.claims[2]!.citations = [{ evidence_id: 'DEP-9999', quote: 'deploy inventory-sync v4.2.1' }];
    const { result } = await runScriptedPipeline({ mode: 'review-fixture', fixtureDraft, entries: reviewerEntries() });
    const c3 = result.final!.claims.find((c) => c.id === 'C3')!;
    expect(c3.citations[0]!.status).toBe('unknown_id');
    expect(c3.label).toBe('removed');
  });

  it('needs a fixture draft', async () => {
    await expect(runScriptedPipeline({ mode: 'review-fixture', entries: reviewerEntries() })).rejects.toThrow(/fixtureDraft/);
  });
});

describe('pipeline: drivers and divergence', () => {
  const marked = (seq: number): Divergence => ({ seq, role: 'orchestrator', tool: 'list_sources', expectedHash: 'a'.repeat(64), actualHash: 'b'.repeat(64) });

  it('takes the divergence from the driver, and the earlier one when the reviewer has its own driver', async () => {
    const entries = scriptedEntries();
    const orchestrator = Object.assign(createScriptedDriver([...entries.slice(0, 4), ...entries.slice(6)], { name: 'replay' }), { divergence: marked(6) });
    const reviewer = Object.assign(createScriptedDriver(entries.slice(4, 6), { name: 'replay' }), { divergence: marked(4) });
    const { result } = await runScriptedPipeline({ driver: orchestrator, reviewerDriver: reviewer });
    expect(result.state).toBe('completed');
    expect(result.diverged?.seq).toBe(4);
    const both = await runScriptedPipeline({ driver: Object.assign(createScriptedDriver(scriptedEntries(), { name: 'replay' }), { divergence: marked(2) }) });
    expect(both.result.diverged?.seq).toBe(2);
  });

  it('a separate reviewer driver gets only reviewer requests', async () => {
    const entries = scriptedEntries();
    const orchestrator = createScriptedDriver([...entries.slice(0, 4), ...entries.slice(6)]);
    const reviewer = createScriptedDriver(entries.slice(4, 6));
    const { result } = await runScriptedPipeline({ driver: orchestrator, reviewerDriver: reviewer });
    expect(result.state).toBe('completed');
    expect(reviewer.requests.map((r) => r.role)).toEqual(['reviewer', 'reviewer']);
    expect(orchestrator.requests.map((r) => r.role)).toEqual(['orchestrator', 'orchestrator', 'orchestrator', 'orchestrator', 'orchestrator', 'orchestrator']);
    expect(orchestrator.requests.map((r) => r.seq)).toEqual([0, 1, 2, 3, 6, 7]);
  });
});

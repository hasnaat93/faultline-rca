import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { renderTranscript } from '@/agent/drivers/claude-code';
import { buildRevisionPrompt, ORCHESTRATOR_PROMPT } from '@/agent/prompts/orchestrator';
import { REVIEWER_PROMPT } from '@/agent/prompts/reviewer';
import { LIVE_BUDGET } from '@/agent/prompts/budget';
import { LIMITS_REPLAY } from '@/agent/limits';
import type { StepRequest, TranscriptMessage } from '@/agent/types';
import { planPartA } from '../evals/run-model';
import { emptyLog, readLog, writeLog } from '../scripts/lib/live-run';
import { appendNote, parseArgs, RefusedError } from '../scripts/record';

/**
 * The code added while recording (wave 4): the live budget, the budget line the claude-code driver
 * puts first in each prompt, the Part A planner that uses the measured cost of R5, and the
 * `--note-file` option that adds text to recordings/LOG.md (a hook blocks hand edits there).
 */

const toolCall = (name: string, n = 0): { id: string; name: string; input: object } => ({ id: `c-${name}-${n}`, name, input: {} });
const assistant = (...names: string[]): TranscriptMessage => ({ kind: 'assistant', step: { note: 'n', toolCalls: names.map((n, i) => toolCall(n, i)) } });
const results = (): TranscriptMessage => ({ kind: 'tool_results', results: [] });
const user: TranscriptMessage = { kind: 'user', text: 'Investigate.' };

function req(o: Partial<StepRequest>): StepRequest {
  return { role: 'orchestrator', phase: 'investigate', seq: 0, system: 's', transcript: [user], tools: [], ...o };
}

describe('live budget', () => {
  it('is smaller than the replay limits, so a replay never meets it', () => {
    expect(LIVE_BUDGET.orchestratorSteps).toBeLessThanOrEqual(LIMITS_REPLAY.orchestratorSteps);
    expect(LIVE_BUDGET.orchestratorToolCalls).toBeLessThanOrEqual(LIMITS_REPLAY.orchestratorToolCalls);
    expect(LIVE_BUDGET.reviewerSteps).toBeLessThanOrEqual(LIMITS_REPLAY.reviewerSteps);
    expect(LIVE_BUDGET.revisionSteps).toBeLessThanOrEqual(LIMITS_REPLAY.revisionSteps);
  });

  it('the role prompts state the same numbers the loop enforces', () => {
    const orch = ORCHESTRATOR_PROMPT;
    expect(orch).toContain(`at most ${LIVE_BUDGET.orchestratorSteps} steps and ${LIVE_BUDGET.orchestratorToolCalls} tool calls`);
    expect(REVIEWER_PROMPT).toContain(`at most ${LIVE_BUDGET.reviewerSteps} steps`);
    const review = { verdict: 'revise' as const, objections: [], checked: [] };
    expect(buildRevisionPrompt(review)).toContain(`at most ${LIVE_BUDGET.revisionSteps} steps`);
  });
});

describe('budget line of the claude-code driver', () => {
  it('there is no line without a budget', () => {
    expect(renderTranscript(req({}))).not.toMatch(/Budget:/);
  });

  it('counts steps and tool calls from the transcript, and does not count the submit call', () => {
    const t = renderTranscript(
      req({ seq: 2, transcript: [user, assistant('search_logs', 'list_changes'), results(), assistant('get_evidence', 'submit_rca'), results()] }),
      { steps: 7, toolCalls: 14 },
    );
    expect(t.split('\n')[0]).toBe('Role: orchestrator. Phase: investigate. Model step 2. Budget: you have used 2 of 7 steps and 3 of 14 tool calls; this is step 3.');
  });

  it('says to submit now on the last step', () => {
    const last = renderTranscript(req({ transcript: [user, assistant('a'), results(), assistant('a')] }), { steps: 3 });
    expect(last.split('\n')[0]).toContain('this is step 3. No reading is left: call the submit tool now');
    const early = renderTranscript(req({ transcript: [user, assistant('a')] }), { steps: 4 });
    expect(early.split('\n')[0]).not.toMatch(/No reading is left/);
  });

  it('says to submit when the tool calls are used up, and omits the call part when the phase has no call cap', () => {
    const out = renderTranscript(req({ transcript: [user, assistant('a', 'b', 'c')] }), { steps: 7, toolCalls: 3 });
    expect(out.split('\n')[0]).toMatch(/3 of 3 tool calls.*No reading is left/);
    const reviewer = renderTranscript(req({ role: 'reviewer', phase: 'review', transcript: [user, assistant('a')] }), { steps: 4 });
    expect(reviewer.split('\n')[0]).toBe('Role: reviewer. Phase: review. Model step 0. Budget: you have used 1 of 4 steps; this is step 2.');
  });

  it('a revision counts from after the revision request, not from the investigation', () => {
    const request: TranscriptMessage = { kind: 'user', text: 'Revise.' };
    const out = renderTranscript(req({ phase: 'revise', transcript: [user, assistant('a', 'b'), results(), request, assistant('c')] }), { steps: 2 });
    expect(out.split('\n')[0]).toContain('you have used 1 of 2 steps; this is step 2. No reading is left');
  });
});

describe('planPartA with the measured cost of one fixture run', () => {
  const none = new Set<string>();
  it('plans from the given cost per run and stops before the ceiling', () => {
    const p = planPartA({ done: none, spentUsd: 3.79, stepCostUsd: 0.0933, perRunUsd: 0.1865, hardStopUsd: 4.2 });
    expect(p.run).toEqual(['F3', 'F2']);
    // F6 and F5 are not on the reduced list (the step cost is above US$0.03); F4 and F7 are cut by the ledger.
    expect(p.skipped.map((s) => s.id)).toEqual(['F4', 'F6', 'F7', 'F5']);
    expect(p.skipped.find((s) => s.id === 'F4')!.reason).toMatch(/would pass US\$4\.20/);
  });
  it('without it the plan keeps its guess of 6 steps per run', () => {
    const p = planPartA({ done: none, spentUsd: 3.79, stepCostUsd: 0.0933 });
    expect(p.run).toEqual(['F3']);
  });
});

describe('record --note-file and appendNote', () => {
  const dirs: string[] = [];
  const tmp = (): string => {
    const d = mkdtempSync(join(tmpdir(), 'fl-note-'));
    dirs.push(d);
    return d;
  };
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  it('parseArgs takes --note-file alone and refuses it with a run', () => {
    expect(parseArgs(['--note-file', 'x.md'])).toMatchObject({ noteFile: 'x.md' });
    expect(() => parseArgs(['R1', '--note-file', 'x.md'])).toThrow(RefusedError);
    expect(() => parseArgs([])).toThrow(RefusedError);
  });

  it('adds the text to the Notes and leaves the tables alone', () => {
    const file = join(tmp(), 'LOG.md');
    writeLog(file, { ...emptyLog(), notes: 'First note.' });
    appendNote(file, '### Gate\r\nUS$0.1 a step.\n');
    const log = readLog(file);
    expect(log.notes).toBe('First note.\n\n### Gate\nUS$0.1 a step.');
    expect(log.entries).toEqual([]);
    appendNote(file, 'Second.');
    expect(readLog(file).notes.endsWith('Second.')).toBe(true);
  });

  it('refuses an empty note, a "## " heading and text that is still forbidden after scrubbing', () => {
    const file = join(tmp(), 'LOG.md');
    writeLog(file, emptyLog());
    const before = readFileSync(file, 'utf8');
    expect(() => appendNote(file, '  \n ')).toThrow(/empty/);
    expect(() => appendNote(file, '## Runs\nx')).toThrow(/headings/);
    expect(readFileSync(file, 'utf8')).toBe(before);
  });

  it('scrubs a home path and an email before writing', () => {
    const file = join(tmp(), 'LOG.md');
    writeLog(file, emptyLog());
    appendNote(file, 'Ran in C:\\Users\\someone\\AppData\\Local\\Temp\\x and mailed a.b@example.com.');
    const text = readFileSync(file, 'utf8');
    expect(text).not.toMatch(/someone|a\.b@example\.com/);
    writeFileSync(join(tmp(), 'unused'), '');
  });
});

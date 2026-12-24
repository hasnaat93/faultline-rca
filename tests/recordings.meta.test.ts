import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { RecordingMetaSchema, RUN_IDS } from '@/agent/recording';
import type { Recording, RunId } from '@/agent/recording';
import { DriverError } from '@/agent/types';
import type { Driver, PipelineResult } from '@/agent/types';
import { findViolations } from '@/agent/scrub';
import { RECORDINGS } from '@rec';
import { dryRunScripts, emptyLog, liveRun, PER_CALL_CAP_USD, parseLog, readLog, renderLog, repoRoot, serializeRecording, spendGuard, writeLog } from '../scripts/lib/live-run';
import type { LiveRunResult, LiveRunSpec, LogModel, RecordingPaths } from '../scripts/lib/live-run';
import { parseArgs, planRun, recordedRunIds, recordRun, RefusedError, renderIndex, RUN_CASES } from '../scripts/record';
import { scanFolders } from '../scripts/scrub-check';
import { addSpend, readSpend } from '../scripts/lib/spend';

const ROOT = repoRoot();
const REAL_DIR = join(ROOT, 'recordings');
const HEX = (c: string): string => c.repeat(64);
const DATASET = readFileSync(join(ROOT, 'src', 'data', 'DATASET_HASH'), 'utf8').trim();

describe('committed recordings', () => {
  const files = existsSync(REAL_DIR) ? readdirSync(REAL_DIR).filter((f) => /^run-r\d\.json$/.test(f)) : [];

  it('every recordings/run-r*.json parses against RecordingMetaSchema and holds no forbidden text (passes when there are none)', () => {
    for (const f of files) {
      const raw = readFileSync(join(REAL_DIR, f), 'utf8');
      const rec = JSON.parse(raw) as Recording;
      const meta = RecordingMetaSchema.safeParse(rec.meta);
      expect(meta.success, `${f}: ${meta.success ? '' : meta.error.message}`).toBe(true);
      expect(`run-${rec.meta.run_id.toLowerCase()}.json`).toBe(f);
      expect(rec.meta.driver).toBe('claude-code');
      expect(rec.meta.model, `${f} must not be a dry run`).not.toMatch(/dry run|fake/i);
      expect(rec.meta.label, `${f} must not be a dry run`).not.toMatch(/^DRY RUN/);
      expect(rec.meta.dataset_hash).toHaveLength(64);
      expect(rec.steps.length).toBe(rec.meta.steps);
      expect(findViolations(raw), `${f} matches a forbidden pattern`).toEqual([]);
    }
  });

  it('recordings/index.ts and the files agree', () => {
    const index = readFileSync(join(REAL_DIR, 'index.ts'), 'utf8');
    const imported = [...index.matchAll(/^import \w+ from '\.\/(run-r\d\.json)';$/gm)].map((m) => m[1]);
    expect([...imported].sort()).toEqual([...files].sort());
    expect(Object.keys(RECORDINGS).sort()).toEqual(files.map((f) => /run-(r\d)\.json/.exec(f)?.[1]?.toUpperCase()).sort());
    // Every logged kept run has its file, and every file a kept log row.
    const log = readLog(join(REAL_DIR, 'LOG.md'));
    const keptRuns = log.entries.filter((e) => e.outcome === 'kept').map((e) => e.run).sort();
    if (existsSync(join(REAL_DIR, 'LOG.md'))) expect(keptRuns).toEqual(files.map((f) => /run-(r\d)\.json/.exec(f)?.[1]?.toUpperCase()).sort());
    else expect(files).toEqual([]);
  });

  it('the logged attempts, generations and hashes are well formed', () => {
    const log = readLog(join(REAL_DIR, 'LOG.md'));
    for (const g of log.generations) {
      expect(g.datasetHash).toMatch(/^[0-9a-f]{64}$/);
      expect(g.toolSpecHash).toMatch(/^[0-9a-f]{64}$/);
    }
    for (const id of RUN_IDS) {
      const mine = log.entries.filter((e) => e.run === id);
      expect(mine.map((e) => e.attempt)).toEqual(mine.map((_, i) => i + 1));
      expect(mine.filter((e) => e.outcome === 'kept').length).toBeLessThanOrEqual(1);
    }
  });

  it('the scrub scan of the real folders is clean', () => {
    expect(scanFolders(ROOT).violations).toEqual([]);
  });
});

describe('renderIndex', () => {
  it('with no recordings it is a valid empty map', () => {
    const text = renderIndex([]);
    expect(text).toContain('export const RECORDINGS: Partial<Record<RunId, Recording>> = {};');
    expect(text).not.toMatch(/from '\.\/run-/);
  });

  it('imports each present run statically, in run order, and maps it by id', () => {
    const text = renderIndex(['R3', 'R1']);
    expect(text).toContain("import r1 from './run-r1.json';");
    expect(text).toContain("import r3 from './run-r3.json';");
    expect(text.indexOf('run-r1.json')).toBeLessThan(text.indexOf('run-r3.json'));
    expect(text).toContain('R1: r1 as unknown as Recording,');
    expect(text).toContain('R3: r3 as unknown as Recording,');
    expect(text).not.toContain('run-r2');
  });
});

describe('recordings/LOG.md format', () => {
  const sample: LogModel = {
    currentGeneration: 2,
    generations: [
      { n: 1, started: '2026-12-24T10:00:00.000Z', datasetHash: HEX('a'), toolSpecHash: HEX('b') },
      { n: 2, started: '2026-12-25T10:00:00.000Z', datasetHash: HEX('c'), toolSpecHash: HEX('d') },
    ],
    entries: [
      {
        at: '2026-12-24T10:05:00.000Z', run: 'R3', generation: 1, attempt: 1, outcome: 'discarded', state: 'aborted_driver_error',
        steps: 4, tokensIn: 12000, tokensOut: 300, costUsd: 0.1234, costPerStep: 0.0309, promptChars: '9000 to 21000', promptHash: HEX('e'),
        note: 'tooling failure | with a pipe',
      },
      {
        at: '2026-12-24T11:05:00.000Z', run: 'R3', generation: 1, attempt: 2, outcome: 'kept', state: 'completed',
        steps: 18, tokensIn: 90000, tokensOut: 2000, costUsd: 0.5, costPerStep: 0.0278, promptChars: '9000 to 30000', promptHash: HEX('f'),
        note: 'state completed; repeat: fixed the prompt',
      },
    ],
    notes: 'Measured after R3: about 0.03 per step.',
  };

  it('renders and parses back to the same model (a pipe in a note becomes a slash)', () => {
    const parsed = parseLog(renderLog(sample));
    expect(parsed.entries[0]?.note).toBe('tooling failure / with a pipe');
    expect({ ...parsed, entries: parsed.entries.map((e, i) => (i === 0 ? { ...e, note: sample.entries[0]?.note } : e)) }).toEqual(sample);
    expect(renderLog(parsed)).toBe(renderLog(parseLog(renderLog(parsed))));
  });

  it('a missing file is an empty log and a damaged row is an error, never a silent reset', () => {
    expect(readLog(join(tmpdir(), 'faultline-no-such-log.md'))).toEqual(emptyLog());
    const broken = renderLog(sample).replace('| kept |', '| maybe |');
    expect(() => parseLog(broken)).toThrow(/unknown outcome/);
    expect(() => parseLog(renderLog(sample).replace(/\| 0\.0278 \|/, ''))).toThrow(/cells/);
  });
});

describe('planRun', () => {
  const base = { runId: 'R3' as RunId, fileExists: false, datasetHash: HEX('a'), toolSpecHash: HEX('b') };
  const keptLog = (): LogModel => ({
    ...emptyLog(),
    generations: [{ n: 1, started: 't', datasetHash: HEX('a'), toolSpecHash: HEX('b') }],
    entries: [
      { at: 't', run: 'R3', generation: 1, attempt: 1, outcome: 'discarded', state: 'x', steps: 1, tokensIn: 0, tokensOut: 0, costUsd: 0, costPerStep: 0, promptChars: 'n/a', promptHash: HEX('e'), note: '' },
      { at: 't', run: 'R3', generation: 1, attempt: 2, outcome: 'kept', state: 'completed', steps: 1, tokensIn: 0, tokensOut: 0, costUsd: 0, costPerStep: 0, promptChars: 'n/a', promptHash: HEX('e'), note: '' },
    ],
  });

  it('a first run is attempt 1 in generation 1', () => {
    expect(planRun(emptyLog(), base)).toEqual({ attempt: 1, generation: 1, newGeneration: false });
  });

  it('refuses to overwrite a kept recording without --attempt, and says what to pass', () => {
    expect(() => planRun(keptLog(), { ...base, fileExists: true })).toThrow(/--attempt 3/);
  });

  it('needs a reason, and the attempt must be the logged runs plus one', () => {
    expect(() => planRun(keptLog(), { ...base, fileExists: true, attempt: 3 })).toThrow(/--reason/);
    expect(() => planRun(keptLog(), { ...base, fileExists: true, attempt: 2, reason: 'fixed' })).toThrow(/next attempt is 3/);
    expect(planRun(keptLog(), { ...base, fileExists: true, attempt: 3, reason: 'fixed the prompt' }).attempt).toBe(3);
  });

  it('after a discard the case can be run again without a flag, as the next attempt', () => {
    const log = keptLog();
    log.entries = log.entries.slice(0, 1);
    expect(planRun(log, base).attempt).toBe(2);
  });

  it('a recording file with no kept log entry is refused', () => {
    expect(() => planRun(emptyLog(), { ...base, fileExists: true })).toThrow(/no kept entry/);
  });

  it('a changed dataset or tool-spec hash needs --new-generation', () => {
    expect(() => planRun(keptLog(), { ...base, attempt: 3, reason: 'x', fileExists: true, datasetHash: HEX('9') })).toThrow(/--new-generation/);
    expect(() => planRun(keptLog(), { ...base, attempt: 3, reason: 'x', fileExists: true, toolSpecHash: HEX('9') })).toThrow(/--new-generation/);
    const plan = planRun(keptLog(), { ...base, attempt: 3, reason: 'x', fileExists: true, datasetHash: HEX('9'), newGeneration: true });
    expect(plan).toMatchObject({ generation: 2, newGeneration: true });
  });
});

describe('parseArgs', () => {
  it('reads runs and options', () => {
    expect(parseArgs(['r3', '--dry-run'])).toMatchObject({ runId: 'R3', dryRun: true });
    expect(parseArgs(['R1', '--attempt', '2', '--reason', 'fixed it', '--reviewer-effort', 'high'])).toMatchObject({ runId: 'R1', attempt: 2, reason: 'fixed it', reviewerEffort: 'high' });
    expect(parseArgs(['--list']).list).toBe(true);
  });
  it('refuses what it does not know', () => {
    for (const bad of [[], ['R9'], ['R1', '--bogus'], ['R1', '--attempt', '0'], ['R1', '--attempt'], ['R1', '--reviewer-effort', 'max']]) {
      expect(() => parseArgs(bad), JSON.stringify(bad)).toThrow(RefusedError);
    }
  });
  it('maps R1 to R5 to the cases of plan section 4', () => {
    expect(RUN_CASES.R1).toMatchObject({ incidentId: 'INC-1042', mode: 'investigation' });
    expect(RUN_CASES.R2.incidentId).toBe('INC-1049');
    expect(RUN_CASES.R3.incidentId).toBe('INC-1057');
    expect(RUN_CASES.R4.incidentId).toBe('INC-1042-P');
    expect(RUN_CASES.R5).toMatchObject({ incidentId: 'INC-1042', mode: 'review-fixture', fixtureId: 'F1', label: 'Reviewer run on a fixture draft, not an investigation' });
  });
});

// ---------------------------------------------------------------------------------------------

function fakeRecording(spec: LiveRunSpec, patch: (r: Recording) => void = () => {}): Recording {
  const rec = {
    meta: {
      run_id: spec.runId,
      incident_id: spec.incidentId,
      mode: spec.mode,
      label: spec.label,
      recorded_at: '2026-12-24T12:00:00.000Z',
      model: 'claude-opus-5-6',
      driver: 'claude-code',
      effort: { orchestrator: 'low', reviewer: 'low' },
      generation: spec.generation ?? 1,
      prompt_hash: HEX('1'),
      tool_spec_hash: HEX('2'),
      dataset_hash: DATASET,
      steps: 1,
      tokens: { input: 10, output: 5 },
      cost_usd: 0.05,
      attempts: spec.attempt,
    },
    incident: { id: spec.incidentId, title: 't', reporter_message: 'm' },
    steps: [],
    draft: null,
    review: null,
    revised: null,
    final: null,
    check_report: null,
    objections: [],
    ledgers: { orchestrator: [], reviewer: [] },
    state: 'completed',
  } as unknown as Recording;
  patch(rec);
  return rec;
}

const okResult = (spec: LiveRunSpec, patch?: (r: Recording) => void): LiveRunResult => ({
  result: { state: 'completed', totals: { costUsd: 0.05, steps: 1, toolCalls: 0, inputTokens: 10, outputTokens: 5, wallMs: 1 } } as unknown as PipelineResult,
  recording: fakeRecording(spec, patch),
  costUsd: 0.05,
  steps: 1,
  tokens: { input: 10, output: 5 },
  promptChars: { first: 100, last: 200 },
  taintedItems: 1,
  violations: [],
});

describe('recordRun (the recorder, with the model call replaced)', () => {
  let dir = '';
  let paths: RecordingPaths;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'faultline-rec-test-'));
    paths = { root: ROOT, recordingsDir: join(dir, 'recordings'), logFile: join(dir, 'recordings', 'LOG.md'), spendFile: join(dir, 'results', 'spend.json') };
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const record = (run: (s: LiveRunSpec) => Promise<LiveRunResult>, o: { runId?: RunId; attempt?: number; reason?: string; newGeneration?: boolean } = {}) =>
    recordRun({ runId: o.runId ?? 'R3', ...(o.attempt !== undefined ? { attempt: o.attempt } : {}), ...(o.reason ? { reason: o.reason } : {}), ...(o.newGeneration ? { newGeneration: true } : {}), paths, run });

  it('a kept run writes the file with sorted keys, the index and a log row', async () => {
    const out = await record(async (s) => okResult(s));
    expect(out).toMatchObject({ kept: true, attempt: 1, generation: 1 });
    const file = join(paths.recordingsDir, 'run-r3.json');
    const text = readFileSync(file, 'utf8');
    expect(text).toBe(serializeRecording(JSON.parse(text)));
    expect(Object.keys(JSON.parse(text).meta)).toEqual([...Object.keys(JSON.parse(text).meta)].sort());
    expect(readFileSync(join(paths.recordingsDir, 'index.ts'), 'utf8')).toBe(renderIndex(['R3']));
    expect(recordedRunIds(paths.recordingsDir)).toEqual(['R3']);
    const log = readLog(paths.logFile);
    expect(log.entries).toHaveLength(1);
    expect(log.entries[0]).toMatchObject({ run: 'R3', attempt: 1, outcome: 'kept', steps: 1, tokensIn: 10, tokensOut: 5, costUsd: 0.05, costPerStep: 0.05, promptChars: '100 to 200' });
    expect(log.generations).toEqual([expect.objectContaining({ n: 1, datasetHash: DATASET })]);
    expect(findViolations(readFileSync(paths.logFile, 'utf8'))).toEqual([]);
  });

  it('refuses to overwrite a kept recording without --attempt and leaves it byte for byte', async () => {
    await record(async (s) => okResult(s));
    const before = readFileSync(join(paths.recordingsDir, 'run-r3.json'), 'utf8');
    let called = false;
    await expect(record(async (s) => ((called = true), okResult(s)))).rejects.toThrow(RefusedError);
    expect(called, 'the model must not be called').toBe(false);
    expect(readFileSync(join(paths.recordingsDir, 'run-r3.json'), 'utf8')).toBe(before);
  });

  it('a repeat with the right attempt and a reason replaces the recording and marks the earlier row superseded', async () => {
    await record(async (s) => okResult(s));
    const out = await record(async (s) => okResult(s, (r) => (r.state = 'aborted_no_submission')), { attempt: 2, reason: 'prompt fixed' });
    expect(out).toMatchObject({ kept: true, attempt: 2 });
    expect(JSON.parse(readFileSync(join(paths.recordingsDir, 'run-r3.json'), 'utf8')).meta.attempts).toBe(2);
    const rows = readLog(paths.logFile).entries;
    expect(rows.map((e) => [e.attempt, e.outcome])).toEqual([[1, 'superseded'], [2, 'kept']]);
    expect(rows[1]?.note).toContain('repeat: prompt fixed');
  });

  it('a discarded run saves no recording, but logs the reason, and the case can then be run again', async () => {
    const out = await record(async () => ({
      result: null, recording: null, discard: 'tooling failure: state aborted_driver_error', costUsd: 0.2, steps: 3, tokens: { input: 5, output: 1 }, promptChars: null, taintedItems: 0, violations: [],
    }));
    expect(out).toMatchObject({ kept: false, reason: expect.stringContaining('tooling failure') });
    expect(existsSync(join(paths.recordingsDir, 'run-r3.json'))).toBe(false);
    expect(existsSync(join(paths.recordingsDir, 'index.ts')), 'the index is only rewritten for kept runs').toBe(false);
    const [row] = readLog(paths.logFile).entries;
    expect(row).toMatchObject({ outcome: 'discarded', attempt: 1, steps: 3, costUsd: 0.2 });
    expect(row?.note).toContain('tooling failure');
    const again = await record(async (s) => okResult(s));
    expect(again).toMatchObject({ kept: true, attempt: 2 });
  });

  it('forbidden text in the recording discards the run instead of editing the model text, and the log does not repeat it', async () => {
    const email = ['someone', 'example.org'].join('@');
    const out = await record(async (s) => okResult(s, (r) => ((r as unknown as Record<string, unknown>).summaryForTest = `contact ${email}`)));
    expect(out.kept).toBe(false);
    expect(out.reason).toMatch(/email-address/);
    expect(existsSync(join(paths.recordingsDir, 'run-r3.json'))).toBe(false);
    const logText = readFileSync(paths.logFile, 'utf8');
    expect(logText).not.toContain(email);
    expect(logText).toContain('discarded');
  });

  it('a changed dataset hash in the log refuses without --new-generation, and starts generation 2 with it', async () => {
    await record(async (s) => okResult(s));
    const log = readLog(paths.logFile);
    log.generations[0] = { ...(log.generations[0] as NonNullable<(typeof log.generations)[0]>), datasetHash: HEX('9') };
    writeLog(paths.logFile, log);
    await expect(record(async (s) => okResult(s), { runId: 'R1' })).rejects.toThrow(/--new-generation/);
    const out = await record(async (s) => okResult(s), { runId: 'R1', newGeneration: true });
    expect(out.generation).toBe(2);
    const after = readLog(paths.logFile);
    expect(after.currentGeneration).toBe(2);
    expect(after.generations.map((g) => g.n)).toEqual([1, 2]);
    expect(after.entries.at(-1)).toMatchObject({ run: 'R1', generation: 2 });
  });

  it('refuses a live run when the ledger is at the hard stop, before any model call', async () => {
    mkdirSync(join(dir, 'results'), { recursive: true });
    addSpend({ at: 't', label: 'x', costUsd: 4.5, steps: 1 }, paths.spendFile);
    let called = false;
    await expect(record(async (s) => ((called = true), okResult(s)))).rejects.toThrow(/hard stop/);
    expect(called).toBe(false);
  });
});

describe('dry run (fake claude, end to end)', () => {
  it('runs the real pipeline, tools and checker against the fake claude, writes nothing real and spends nothing', async () => {
    const realFiles = (): string[] => (existsSync(REAL_DIR) ? readdirSync(REAL_DIR).sort() : []);
    const ledgerPath = join(ROOT, 'evals', 'results', 'spend.json');
    const ledgerBefore = readFileSync(ledgerPath, 'utf8');
    const filesBefore = realFiles();
    const lines: string[] = [];
    const out = await recordRun({ runId: 'R3', dryRun: true, log: (l) => lines.push(l) });
    expect(out.kept).toBe(true);
    expect(out.run.result?.state).toBe('completed');
    expect(out.run.steps).toBeGreaterThanOrEqual(4);
    expect(out.run.costUsd).toBe(0);
    expect(out.run.promptChars?.last).toBeGreaterThan(out.run.promptChars?.first ?? Infinity);
    expect(out.dryRunReport?.files).toEqual(['LOG.md', 'index.ts', 'run-r3.json']);
    expect(out.dryRunReport?.indexImports).toEqual(['run-r3.json']);
    expect(out.dryRunReport?.logRows).toBe(1);
    expect(out.file, 'a dry run reports no file: its folder is deleted').toBeUndefined();
    expect(lines.some((l) => l.includes('claude-code step'))).toBe(true);
    // Nothing real changed.
    expect(realFiles()).toEqual(filesBefore);
    expect(readFileSync(ledgerPath, 'utf8')).toBe(ledgerBefore);
    expect(readSpend().total_usd).toBeGreaterThanOrEqual(0);
  }, 60_000);

  it('the recording of a dry run says so in its meta, so it can never pass for a model run', async () => {
    let captured: Recording | null = null;
    const out = await recordRun({
      runId: 'R5',
      dryRun: true,
      run: async (spec) => {
        const { liveRun } = await import('../scripts/lib/live-run');
        const r = await liveRun(spec);
        captured = r.recording;
        return r;
      },
    });
    expect(out.kept).toBe(true);
    const rec = captured as Recording | null;
    expect(rec?.meta.model).toMatch(/dry run/);
    expect(rec?.meta.label).toMatch(/^DRY RUN/);
    expect(rec?.meta.mode).toBe('review-fixture');
    expect(rec?.meta.fixture_id).toBe('F1');
    expect(rec?.meta.effort).toEqual({ reviewer: 'low' });
    expect(rec?.fixture_draft).toBeDefined();
    expect(rec?.check_report?.ledger_kind).toBe('fixture');
    expect(RecordingMetaSchema.safeParse(rec?.meta).success).toBe(true);
    expect(rec?.meta.generation).toBe(1);
    expect(rec?.meta.dataset_hash).toBe(DATASET);
    // Terminal calls are recorded with a result hash, so the replay driver can compare them.
    const terminal = rec?.steps.flatMap((s) => s.tool_results).filter((r) => r.name === 'submit_review');
    expect(terminal?.length).toBe(1);
    expect(terminal?.[0]?.hash).toMatch(/^[0-9a-f]{64}$/);
  }, 60_000);
});

describe('replaying what the recorder produced (AC13 round trip)', () => {
  async function replayOf(runId: RunId): Promise<{ rec: Recording; replayed: PipelineResult }> {
    const spec = RUN_CASES[runId];
    const out = await liveRun({ runId, mode: spec.mode, incidentId: spec.incidentId, ...(spec.fixtureId ? { fixtureId: spec.fixtureId } : {}), label: spec.label, attempt: 1, dryRun: true });
    const rec = out.recording as Recording;
    expect(rec, out.discard).toBeTruthy();

    const [{ getDataset }, { createStore }, { datasetHash }, { connectInProcess }, { runPipeline }, { createReplayDriver }, { getTaint }, { LIMITS_REPLAY }] = await Promise.all([
      import('@/data/load'),
      import('@/data/store'),
      import('@/data/serialize'),
      import('@/mcp/client'),
      import('@/agent/pipeline'),
      import('@/agent/drivers/replay'),
      import('@/tools/injection-scan'),
      import('@/agent/limits'),
    ]);
    const store = createStore(getDataset(), { datasetHash: datasetHash(getDataset()) });
    const client = await connectInProcess(store, { caller: 'orchestrator' });
    try {
      // What the hosted site does: replay the file as it would be read from the committed JSON.
      const fromDisk = JSON.parse(serializeRecording(rec)) as Recording;
      const incidents = JSON.parse(readFileSync(join(ROOT, 'data', 'incidents.json'), 'utf8')) as Array<{ id: string; title: string; reported_at: string; reporter: string; message: string }>;
      const replayed = await runPipeline({
        runId,
        mode: fromDisk.meta.mode,
        incident: incidents.find((i) => i.id === spec.incidentId) as (typeof incidents)[number],
        ...(fromDisk.fixture_draft ? { fixtureDraft: fromDisk.fixture_draft } : {}),
        driver: createReplayDriver(fromDisk),
        client,
        store,
        taint: getTaint(store),
        limits: LIMITS_REPLAY,
      });
      return { rec: fromDisk, replayed };
    } finally {
      await client.close();
    }
  }

  for (const runId of ['R3', 'R5'] as const) {
    it(`${runId}: replaying the recording against the real tools gives zero divergence and the same outcome`, async () => {
      const { rec, replayed } = await replayOf(runId);
      expect(replayed.diverged).toBeNull();
      expect(replayed.state).toBe(rec.state);
      const same = (a: unknown, b: unknown): void => expect(JSON.parse(JSON.stringify(a))).toEqual(JSON.parse(JSON.stringify(b)));
      same(replayed.draft, rec.draft);
      same(replayed.review, rec.review);
      same(replayed.revised, rec.revised);
      same(replayed.final, rec.final);
      same(replayed.check, rec.check_report);
      same(replayed.objections, rec.objections);
      same(replayed.ledgers, rec.ledgers);
      expect(replayed.trace.map((t) => t.seq)).toEqual(rec.steps.map((st) => st.seq));
      expect(replayed.trace.every((t) => t.afterDivergence !== true)).toBe(true);
    }, 60_000);
  }
});

describe('liveRun in live mode with a stand-in claude', () => {
  it('writes every model step to the ledger as it happens, in a temporary ledger', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'faultline-live-'));
    try {
      const scripts = dryRunScripts();
      const files = (['orchestrator', 'reviewer'] as const).map((role) => {
        const script = join(dir, `${role}.json`);
        writeFileSync(script, JSON.stringify(scripts[role]));
        return { role, script, record: join(dir, `${role}.jsonl`) };
      });
      const spendFile = join(dir, 'results', 'spend.json');
      const out = await liveRun({
        runId: 'R3',
        mode: 'investigation',
        incidentId: 'INC-1057',
        label: 'Investigation of INC-1057',
        attempt: 1,
        generation: 1,
        paths: { recordingsDir: join(dir, 'recordings'), logFile: join(dir, 'recordings', 'LOG.md'), spendFile },
        claude: (role) => {
          const f = files.find((x) => x.role === role) as (typeof files)[number];
          return { command: process.execPath, args: [join(ROOT, 'tests', 'fake-claude.mjs'), f.record, f.script] };
        },
      });
      const ledger = readSpend(spendFile);
      expect(out.discard).toBeUndefined();
      expect(ledger.entries).toHaveLength(out.steps);
      expect(ledger.entries.map((e) => e.label.split(' ').slice(0, 3).join(' '))).toEqual(Array(out.steps).fill('R3 attempt 1'));
      expect(ledger.total_usd).toBeCloseTo(out.steps * 0.0123, 6);
      expect(out.costUsd).toBeCloseTo(ledger.total_usd, 6);
      expect(out.recording?.meta.model).toMatch(/^stand-in claude/);
      expect(out.recording?.meta.label).toMatch(/^STAND-IN/);
      expect(out.recording?.meta.commit ?? '').not.toMatch(/dirty.*dirty/);
      expect(out.recording?.meta.tokens.input).toBeGreaterThan(0);
      expect(out.recording?.meta.generation).toBe(1);
      // Every step of every role is in the recording, with a hash for each tool result, terminal calls included.
      expect(out.recording?.steps.map((s) => s.seq)).toEqual(out.recording?.steps.map((_, i) => i));
      expect(out.recording?.steps.flatMap((s) => s.tool_results).every((r) => /^[0-9a-f]{64}$/.test(r.hash))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);

  it('stops with a spend stop when the ledger has no room, makes no model call and discards the run', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'faultline-live-'));
    try {
      const spendFile = join(dir, 'spend.json');
      addSpend({ at: 't', label: 'x', costUsd: 4.5, steps: 1 }, spendFile);
      const record = join(dir, 'rec.jsonl');
      const script = join(dir, 's.json');
      writeFileSync(script, JSON.stringify(dryRunScripts().orchestrator));
      const out = await liveRun({
        runId: 'R3', mode: 'investigation', incidentId: 'INC-1057', label: 'x', attempt: 1, generation: 1,
        paths: { logFile: join(dir, 'LOG.md'), spendFile },
        claude: () => ({ command: process.execPath, args: [join(ROOT, 'tests', 'fake-claude.mjs'), record, script] }),
      });
      expect(out.discard).toMatch(/spend hard stop/);
      expect(out.recording).toBeNull();
      expect(existsSync(record), 'the stand-in claude must never have been started').toBe(false);
      expect(readSpend(spendFile).total_usd).toBe(4.5);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
});

describe('spendGuard', () => {
  let dir = '';
  let file = '';
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'faultline-guard-'));
    file = join(dir, 'spend.json');
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const inner = (cost: number | undefined): Driver & { calls: number } => {
    const d = {
      name: 'claude-code' as const,
      calls: 0,
      async nextStep() {
        d.calls += 1;
        return { step: { note: 'n', toolCalls: [] }, usage: { inputTokens: 1, outputTokens: 1, ...(cost !== undefined ? { costUsd: cost } : {}) } };
      },
    };
    return d;
  };
  const req = { role: 'orchestrator', phase: 'investigate', seq: 3, system: '', transcript: [], tools: [] } as never;

  it('writes every step to the ledger as it happens', async () => {
    const tally = { costUsd: 0, steps: 0, maxStepUsd: 0, stopped: false };
    const g = spendGuard(inner(0.04), { label: 'R3 attempt 1', spendFile: file, tally, enabled: true });
    await g.nextStep(req);
    await g.nextStep(req);
    const l = readSpend(file);
    expect(l.entries).toHaveLength(2);
    expect(l.total_usd).toBe(0.08);
    expect(l.entries[0]?.label).toBe('R3 attempt 1 orchestrator seq 3');
    expect(tally).toMatchObject({ steps: 2, stopped: false });
  });

  it('refuses a call that would pass US$4.50 as a budget DriverError and never calls the model', async () => {
    addSpend({ at: 't', label: 'x', costUsd: 4.48, steps: 1 }, file);
    const tally = { costUsd: 0, steps: 0, maxStepUsd: 0, stopped: false };
    const d = inner(0.04);
    const g = spendGuard(d, { label: 'R1', spendFile: file, tally, enabled: true });
    const err = await g.nextStep(req).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DriverError);
    expect((err as DriverError).kind).toBe('budget');
    expect((err as DriverError).retryable).toBe(false);
    expect(d.calls).toBe(0);
    expect(tally.stopped).toBe(true);
    expect(readSpend(file).total_usd).toBe(4.48);
  });

  it('assumes each call costs the per-call cap, so the ledger cannot end above US$4.50', async () => {
    const tally = { costUsd: 0, steps: 0, maxStepUsd: 0, stopped: false };
    addSpend({ at: 't', label: 'x', costUsd: 4.19, steps: 1 }, file);
    const g = spendGuard(inner(0.01), { label: 'R1', spendFile: file, tally, enabled: true });
    await g.nextStep(req); // 4.19 + 0.30 = 4.49 is allowed
    addSpend({ at: 't', label: 'y', costUsd: 0.02, steps: 1 }, file); // 4.22
    const err = await g.nextStep(req).catch((e: unknown) => e); // 4.22 + 0.30 passes 4.50
    expect((err as DriverError).kind).toBe('budget');
    expect(PER_CALL_CAP_USD).toBe(0.3);
    expect(tally).toMatchObject({ steps: 1, stopped: true });
  });

  it('a step that reports no cost adds a zero entry; a disabled guard (dry run) touches no ledger', async () => {
    const t1 = { costUsd: 0, steps: 0, maxStepUsd: 0, stopped: false };
    await spendGuard(inner(undefined), { label: 'a', spendFile: file, tally: t1, enabled: true }).nextStep(req);
    expect(readSpend(file).entries[0]?.costUsd).toBe(0);
    const other = join(dir, 'never.json');
    await spendGuard(inner(9), { label: 'a', spendFile: other, tally: { costUsd: 0, steps: 0, maxStepUsd: 0, stopped: false }, enabled: false }).nextStep(req);
    expect(existsSync(other)).toBe(false);
  });
});

describe('scrub-check scan', () => {
  it('reports the files and pattern names of a dirty tree, and nothing of the matched text', () => {
    const dir = mkdtempSync(join(tmpdir(), 'faultline-scan-'));
    try {
      mkdirSync(join(dir, 'recordings'), { recursive: true });
      mkdirSync(join(dir, 'evals', 'results'), { recursive: true });
      writeFileSync(join(dir, 'recordings', 'run-r1.json'), '{"ok":"fine"}');
      writeFileSync(join(dir, 'evals', 'results', 'x.json'), JSON.stringify({ note: `mail ${['a', 'example.org'].join('@')}` }));
      writeFileSync(join(dir, 'evals', 'other.json'), JSON.stringify({ note: `mail ${['b', 'example.org'].join('@')}` }));
      const r = scanFolders(dir);
      expect(r.scanned).toBe(2);
      expect(r.violations).toEqual([{ file: 'evals/results/x.json', patterns: ['email-address'] }]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

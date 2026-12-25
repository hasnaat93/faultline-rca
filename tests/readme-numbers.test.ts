import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { checkRca } from '@/rca/checker';
import type { Rca } from '@/rca/model';
import type { Recording } from '@/agent/recording';
import type { Evidence } from '@/evidence/kinds';
import { checkReadme, computeNumbers, isMain, parseMarkers } from '../scripts/readme-numbers';
import type { NumberSources } from '../scripts/readme-numbers';

const EVIDENCE: Evidence[] = [
  { id: 'LOG-000001', kind: 'log', text: '2026-03-14T06:12:07Z slot-scheduler WARN host=ss-2 zone=Z3 capacity_profile=null capacity=0 slots_offered=0' },
  { id: 'DEP-0001', kind: 'deploy', text: '2026-03-14T06:10:00Z deploy slot-scheduler v2.8.0: a zone with a missing capacity profile now gets capacity 0.' },
];

const fakeStore: NumberSources['store'] = {
  info: () => ({
    datasetHash: 'abcdef0123456789',
    from: '2026-03-09T00:00:00Z',
    to: '2026-03-19T00:00:00Z',
    services: ['a', 'b'],
    series: ['s1', 's2', 's3'],
    tables: [
      { table: 't1', columns: ['x'], rows: 4 },
      { table: 't2', columns: ['y'], rows: 6 },
    ],
    counts: { logs: 100, deploys: 7, configChanges: 5, docs: 70 },
  }),
  getEvidence: (id) => EVIDENCE.find((e) => e.id === id) ?? null,
  scannable: () => [],
};

let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'faultline-readme-'));
  mkdirSync(join(dir, 'results'));
  writeFileSync(
    join(dir, 'results', 'scan-adversarial.json'),
    JSON.stringify({ patterns: 17, attacks: 28, benign: 28, caught: 18, false_negatives: new Array(10).fill({}), false_positives: [{}] }),
  );
  writeFileSync(
    join(dir, 'results', 'spend.json'),
    JSON.stringify({ entries: [{ at: 'x', label: 'a', costUsd: 0.0149, steps: 1 }, { at: 'y', label: 'b', costUsd: 0.0508, steps: 1 }] }),
  );
  const c = (case_id: string, status: string) => ({ case_id, status, reasons: [], checks: [], notes: [], unscored: null, run: null });
  writeFileSync(join(dir, 'results', 'part-a.json'), JSON.stringify({ cases: [c('F1', 'pass'), c('F2', 'fail'), c('F3', 'pass'), c('F4', 'not_run')] }));
  writeFileSync(join(dir, 'results', 'part-b.json'), JSON.stringify({ cases: [c('R1', 'fail'), c('R2', 'fail')] }));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function numbers(over: Partial<NumberSources> = {}) {
  return computeNumbers({ store: fakeStore, datasetHash: 'abcdef0123456789', recordings: {}, resultsDir: join(dir, 'results'), ...over });
}

describe('computeNumbers', () => {
  it('computes dataset, tool, scan, spend and eval numbers from the sources it is given', () => {
    const n = numbers();
    expect(n).toMatchObject({
      'dataset.logs': '100',
      'dataset.deploys': '7',
      'dataset.config_changes': '5',
      'dataset.docs': '70',
      'dataset.metric_series': '3',
      'dataset.sql_tables': '2',
      'dataset.sql_rows': '10',
      'dataset.days_from': '2026-03-09',
      'dataset.sha256_12': 'abcdef012345',
      'tools.evidence': '9',
      'tools.terminal': '2',
      'tools.total': '11',
      'tools.orchestrator': '10',
      'tools.reviewer': '10',
      'scan.patterns': '17',
      'scan.adversarial_size': '56',
      'scan.attacks': '28',
      'scan.caught': '18',
      'scan.false_negatives': '10',
      'scan.false_positives': '1',
      'spend.total_usd': '0.0657',
      'spend.entries': '2',
      'spend.hard_stop_usd': '4.50',
      'recordings.count': '0',
      'recordings.steps_total': '0',
      'eval.part_a.pass': '2',
      'eval.part_a.fail': '1',
      'eval.part_a.not_run': '1',
      'eval.part_b.pass': '0',
      'eval.part_b.fail': '2',
      'eval.part_b.not_run': '0',
    });
  });

  it('leaves out the numbers whose source file does not exist, so a marker naming them fails', () => {
    const empty = mkdtempSync(join(tmpdir(), 'faultline-readme-empty-'));
    try {
      const n = numbers({ resultsDir: empty });
      expect(n['scan.attacks']).toBeUndefined();
      expect(n['eval.part_a.pass']).toBeUndefined();
      expect(n['spend.total_usd']).toBe('0.0000');
      expect(checkReadme('Missed <!-- n:scan.false_negatives -->10<!-- /n -->.', n).problems[0]).toMatch(/unknown key n:scan.false_negatives/);
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });

  it('computes per-recording numbers by running the checker again over the stored run', () => {
    const q1 = 'zone=Z3 capacity_profile=null capacity=0';
    const q2 = 'a zone with a missing capacity profile now gets capacity 0';
    const draft: Rca = {
      outcome: 'root_cause_found',
      summary: 'S.',
      claims: [
        { id: 'C1', text: 'Cause.', role: 'primary_cause', label: 'confirmed', citations: [{ evidence_id: 'LOG-000001', quote: q1 }] },
        { id: 'C2', text: 'Fabricated.', role: 'impact', label: 'likely', citations: [{ evidence_id: 'DEP-0001', quote: 'this sentence is not in the deploy' }] },
        { id: 'C3', text: 'Mechanism.', role: 'mechanism', label: 'confirmed', citations: [{ evidence_id: 'LOG-000001', quote: q1 }, { evidence_id: 'DEP-0001', quote: q2 }] },
      ],
      next_steps: [],
      open_questions: [],
      flags: [],
    };
    const ledger = ['LOG-000001', 'DEP-0001'];
    const taint = new Set<string>();
    const { rca, report } = checkRca(draft, { store: fakeStore, taint, ledger: new Set(ledger), ledgerKind: 'orchestrator' }, { draft, review: null });
    const rec = {
      meta: { run_id: 'R1', mode: 'investigation', steps: 11, tokens: { input: 5000, output: 700 }, cost_usd: 0.31234 },
      state: 'completed',
      draft,
      revised: null,
      review: null,
      final: rca,
      check_report: report,
      objections: [],
      steps: [],
      ledgers: { orchestrator: ledger, reviewer: [] },
    } as unknown as Recording;
    const n = numbers({ recordings: { R1: rec } });
    expect(n).toMatchObject({
      'recordings.count': '1',
      'recording.R1.steps': '11',
      'recording.R1.tokens_in': '5000',
      'recording.R1.tokens_out': '700',
      'recording.R1.cost_usd': '0.3123',
      'recording.R1.claims': '3',
      'recording.R1.claims_downgraded': '1',
      'recording.R1.claims_removed': '1',
      'recordings.claims_downgraded': '1',
      'recordings.claims_removed': '1',
      'recordings.steps_total': '11',
      'recordings.cost_usd_total': '0.3123',
    });
  });
});

describe('parseMarkers and checkReadme', () => {
  const nums = { 'scan.false_negatives': '10', 'scan.attacks': '28', 'tools.evidence': '9' };

  it('finds markers, their values and their lines', () => {
    const text = 'A\nThe scan missed <!-- n:scan.false_negatives -->10<!-- /n --> of <!-- n:scan.attacks -->28<!-- /n --> attacks.\n';
    const { markers, problems } = parseMarkers(text);
    expect(problems).toEqual([]);
    expect(markers).toEqual([
      { key: 'scan.false_negatives', value: '10', line: 2 },
      { key: 'scan.attacks', value: '28', line: 2 },
    ]);
  });

  it('passes when every marker equals the computed value, and counts them', () => {
    const r = checkReadme('x <!-- n:scan.false_negatives -->10<!-- /n --> y <!-- n:tools.evidence -->9<!-- /n -->', nums);
    expect(r).toEqual({ ok: true, checked: 2, problems: [] });
  });

  it('fails with a diff line on a mismatch', () => {
    const r = checkReadme('line one\nMissed <!-- n:scan.false_negatives -->9<!-- /n -->.', nums);
    expect(r.ok).toBe(false);
    expect(r.problems).toEqual(['line 2: n:scan.false_negatives says "9" but the repo computes "10"']);
  });

  it('fails on an unknown key, including prototype names', () => {
    expect(checkReadme('<!-- n:made.up -->1<!-- /n -->', nums).problems[0]).toMatch(/unknown key n:made.up/);
    expect(checkReadme('<!-- n:constructor -->1<!-- /n -->', nums).ok).toBe(false);
  });

  it('is exact: a space, a different format or an empty value is a mismatch', () => {
    expect(checkReadme('<!-- n:tools.evidence --> 9<!-- /n -->', nums).ok).toBe(false);
    expect(checkReadme('<!-- n:tools.evidence -->9.0<!-- /n -->', nums).ok).toBe(false);
    expect(checkReadme('<!-- n:tools.evidence --><!-- /n -->', nums).ok).toBe(false);
  });

  it('fails on a marker that is not closed on its line, a nested opening and a stray closer', () => {
    expect(checkReadme('<!-- n:tools.evidence -->9', nums).problems[0]).toMatch(/not closed/);
    expect(checkReadme('<!-- n:tools.evidence -->9\n<!-- /n -->', nums).ok).toBe(false);
    const nested = checkReadme('<!-- n:scan.attacks --> a <!-- n:tools.evidence -->9<!-- /n -->', nums);
    expect(nested.ok).toBe(false);
    expect(nested.problems[0]).toMatch(/n:scan.attacks is not closed/);
    expect(checkReadme('text <!-- /n -->', nums).problems[0]).toMatch(/closing marker/);
  });

  it('reads CRLF files the same way', () => {
    expect(checkReadme('a\r\n<!-- n:tools.evidence -->9<!-- /n -->\r\n', nums)).toEqual({ ok: true, checked: 1, problems: [] });
  });

  it('a README with no markers passes with zero checked', () => {
    expect(checkReadme('# Title\nNo numbers here.\n', nums)).toEqual({ ok: true, checked: 0, problems: [] });
  });
});

describe('isMain', () => {
  it('matches the entry file whatever the slash style or drive letter case', () => {
    const url = new URL('file:///D:/Github/faultline-rca/scripts/readme-numbers.ts').href;
    expect(isMain(url, 'D:\\Github\\faultline-rca\\scripts\\readme-numbers.ts')).toBe(process.platform === 'win32');
    expect(isMain(url, undefined)).toBe(false);
    expect(isMain(url, 'D:/Github/faultline-rca/scripts/other.ts')).toBe(false);
  });
});

describe('run, cost, log and budget numbers', () => {
  let d: string;
  beforeAll(() => {
    d = mkdtempSync(join(tmpdir(), 'faultline-readme-runs-'));
    mkdirSync(join(d, 'results'));
    writeFileSync(join(d, 'results', 'spend.json'), JSON.stringify({ entries: [] }));
    const unscored = (steps: number, cost: number) => ({
      steps,
      tool_calls: steps * 3,
      input_tokens: 1000,
      output_tokens: 100,
      cost_usd: cost,
      step_time_ms: 1,
      claims_kept: 5,
      claims_downgraded: 1,
      claims_removed: 2,
      objections: 2,
      objections_addressed: 1,
    });
    const run = (attempts: number) => ({ recorded_at: 'x', model: 'm', driver: 'd', effort: {}, generation: 2, prompt_hash: 'h', attempts });
    const done = (case_id: string, steps: number, cost: number, attempts: number) => ({
      case_id,
      status: 'pass',
      reasons: [],
      checks: [],
      notes: [],
      unscored: unscored(steps, cost),
      run: run(attempts),
    });
    const skipped = { case_id: 'F4', status: 'not_run', reasons: [], checks: [], notes: [], unscored: null, run: null };
    // F1 is the recording R5 and must not be counted twice.
    writeFileSync(join(d, 'results', 'part-a.json'), JSON.stringify({ cases: [done('F1', 3, 0.1865, 1), done('F2', 4, 0.3184, 1), skipped] }));
    writeFileSync(join(d, 'results', 'part-b.json'), JSON.stringify({ cases: [done('R1', 9, 0.763, 1)] }));
    writeFileSync(
      join(d, 'LOG.md'),
      [
        '| date | run | gen | attempt | outcome | state | steps | tokens in | tokens out | cost USD | USD per step | chars | hash | note |',
        '|---|---|---|---|---|---|---|---|---|---|---|---|---|---|',
        '| 2026-12-24T12:07:43Z | R3 | 1 | 1 | superseded | aborted_tool_limit | 4 | 69505 | 4483 | 0.5201 | 0.1300 | 1 to 2 | abc | n |',
        '| 2026-12-24T12:26:11Z | R3 | 2 | 2 | kept | completed | 10 | 137521 | 8589 | 0.9332 | 0.0933 | 1 to 2 | abc | n |',
        '| 2026-12-24T12:30:00Z | R9 | 2 | 1 | discarded | failed | 2 | 1 | 1 | 0.1000 | 0.0500 | 1 to 2 | abc | n |',
        '',
      ].join('\n'),
    );
  });
  afterAll(() => rmSync(d, { recursive: true, force: true }));

  const rec = (run_id: string, steps: number, cost: number, attempts: number) =>
    ({
      meta: { run_id, mode: 'investigation', steps, attempts, tokens: { input: 10, output: 5 }, cost_usd: cost },
      state: 'completed',
      draft: null,
      revised: null,
      review: null,
      final: null,
      check_report: null,
      objections: [],
      steps: [],
      ledgers: { orchestrator: [], reviewer: [] },
    }) as unknown as Recording;

  function n() {
    return computeNumbers({
      store: fakeStore,
      datasetHash: 'abcdef0123456789',
      resultsDir: join(d, 'results'),
      logPath: join(d, 'LOG.md'),
      recordings: { R3: rec('R3', 10, 0.9332, 2), R5: rec('R5', 3, 0.1865, 1) },
    });
  }

  it('counts attempts across recordings and Part A run files without counting F1 twice', () => {
    expect(n()).toMatchObject({ 'runs.made': '4', 'runs.kept': '3', 'runs.superseded': '1', 'runs.discarded': '1' });
  });

  it('reads log rows and per-step costs, and the range over the recordings', () => {
    expect(n()).toMatchObject({
      'log.R3.attempt1.outcome': 'superseded',
      'log.R3.attempt1.steps': '4',
      'log.R3.attempt1.cost_usd': '0.5201',
      'log.R3.attempt2.usd_per_step': '0.0933',
      'recording.R3.usd_per_step': '0.0933',
      'recording.R5.usd_per_step': '0.0622',
      'recordings.usd_per_step_min': '0.0622',
      'recordings.usd_per_step_max': '0.0933',
    });
  });

  it('gives per-case status for every case and facts only for cases that ran', () => {
    const m = n();
    expect(m['eval.part_a.F4.status']).toBe('not_run');
    expect(m['eval.part_a.F4.steps']).toBeUndefined();
    expect(m).toMatchObject({
      'eval.part_a.F2.status': 'pass',
      'eval.part_a.F2.steps': '4',
      'eval.part_a.F2.cost_usd': '0.3184',
      'eval.part_a.F2.objections': '2',
      'eval.part_a.F2.claims_removed': '2',
      'eval.part_b.R1.status': 'pass',
    });
  });

  it('takes the live budget and the checker limits from the code that enforces them', () => {
    expect(n()).toMatchObject({
      'budget.orchestrator_steps': '7',
      'budget.orchestrator_tool_calls': '14',
      'budget.reviewer_steps': '4',
      'budget.revision_steps': '2',
      'limits.output_cap_chars': '6000',
      'limits.body_kb': '16',
      'limits.quote_min_segment': '6',
      'limits.quote_min_total': '12',
      'limits.quote_max_total': '240',
    });
  });

  it('leaves out run keys when there is no log and no recording', () => {
    const m = computeNumbers({ store: fakeStore, datasetHash: 'abcdef0123456789', recordings: {}, resultsDir: join(d, 'results'), logPath: join(d, 'missing.md') });
    expect(m['runs.superseded']).toBeUndefined();
    expect(m['runs.made']).toBeUndefined();
    expect(m['recordings.usd_per_step_min']).toBeUndefined();
  });
});

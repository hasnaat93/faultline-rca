/**
 * Every number in the README comes from a command in this repo.
 *
 * A README states a number as `<!-- n:key -->value<!-- /n -->`. `npm run readme-numbers` computes
 * every number below from the code, the generated dataset, the committed recordings and the
 * files in `evals/results/`, and compares. It exits 1 with a diff on a mismatch, on a key it does
 * not know and on a marker that is not closed on the same line. With no README it prints a note
 * and exits 0. `--list` prints every key and value.
 *
 * Keys (all values are strings):
 *   dataset.logs, dataset.deploys, dataset.config_changes, dataset.docs, dataset.metric_series,
 *   dataset.sql_tables, dataset.sql_rows, dataset.days_from, dataset.days_to, dataset.sha256_12
 *   tools.evidence, tools.terminal, tools.total, tools.orchestrator, tools.reviewer
 *   scan.patterns, scan.adversarial_size, scan.attacks, scan.benign, scan.caught,
 *   scan.false_negatives, scan.false_positives            (from evals/results/scan-adversarial.json)
 *   recordings.count, recordings.steps_total, recordings.cost_usd_total, recordings.claims_downgraded,
 *   recordings.claims_removed
 *   recording.<R1..R5>.steps, .tokens_in, .tokens_out, .cost_usd, .claims, .claims_downgraded,
 *   .claims_removed                                         (checker re-run over the stored run)
 *   spend.total_usd, spend.entries, spend.hard_stop_usd, spend.cap_usd   (from evals/results/spend.json)
 *   eval.part_a.pass, .fail, .not_run, eval.part_b.pass, .fail, .not_run (from part-a.json, part-b.json)
 *   eval.part_<a|b>.<case>.status                           (every case, including not_run)
 *   eval.part_<a|b>.<case>.steps, .tool_calls, .cost_usd, .objections, .objections_addressed,
 *     .claims_removed, .claims_downgraded                    (only for a case that was run)
 *   recording.<R1..R5>.usd_per_step, recordings.usd_per_step_min, recordings.usd_per_step_max
 *   runs.made, runs.kept, runs.superseded, runs.discarded    (attempts in the recordings and the
 *     Part A run files, and the outcome column of recordings/LOG.md)
 *   log.<run>.attempt<n>.outcome, .steps, .cost_usd, .usd_per_step   (rows of recordings/LOG.md)
 *   budget.orchestrator_steps, .orchestrator_tool_calls, .reviewer_steps, .revision_steps
 *   limits.output_cap_chars, limits.body_kb, limits.quote_min_segment, limits.quote_min_total,
 *     limits.quote_max_total
 * Test counts are not here: they need a test run, and this command must be cheap.
 * A key whose source file does not exist yet is absent, so a marker naming it fails.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { EVIDENCE_TOOL_NAMES, TERMINAL_TOOL_NAMES, specsForRole } from '../src/contract/registry';
import { generateDataset } from '../src/data/generate';
import { createStore } from '../src/data/store';
import type { Store } from '../src/data/store';
import { datasetHash } from '../src/data/serialize';
import { getTaint } from '../src/tools/injection-scan';
import { RECORDINGS } from '../recordings/index';
import type { Recording } from '../src/agent/recording';
import { countStatuses, recheckRecording } from '../evals/score';
import type { ResultFile } from '../evals/score';
import { readSpend } from './lib/spend';
import { LIVE_BUDGET } from '../src/agent/prompts/budget';
import { LIMITS } from '../src/contract/schemas';
import { QUOTE_MAX_TOTAL, QUOTE_MIN_SEGMENT, QUOTE_MIN_TOTAL } from '../src/rca/normalize';
import { MAX_BODY_BYTES } from '../src/app/api/_lib/http';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

export type Numbers = Record<string, string>;

export interface NumberSources {
  /** Defaults to a store built from `generateDataset()`. */
  store?: Pick<Store, 'info' | 'getEvidence' | 'scannable'>;
  /** Hash of the dataset behind `store`. Defaults to the hash of the generated dataset. */
  datasetHash?: string;
  /** Defaults to the committed recordings (`recordings/index.ts`). */
  recordings?: Partial<Record<string, Recording>>;
  /** Defaults to `evals/results`. */
  resultsDir?: string;
  /** Defaults to `recordings/LOG.md`. */
  logPath?: string;
}

const usd = (n: number): string => n.toFixed(4);

function readJson<T>(file: string): T | null {
  return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as T) : null;
}

export interface LogRow {
  run: string;
  attempt: string;
  outcome: string;
  steps: number;
  cost: string;
  perStep: string;
}

/**
 * Reads the run table of `recordings/LOG.md`: columns date, run, generation, attempt, outcome,
 * state, steps, tokens in, tokens out, cost USD, USD per step. Null when the file is missing.
 */
export function parseLog(file: string): LogRow[] | null {
  if (!existsSync(file)) return null;
  const rows: LogRow[] = [];
  for (const line of readFileSync(file, 'utf8').replace(/\r\n/g, '\n').split('\n')) {
    if (!/^\| 20\d\d-/.test(line)) continue;
    const c = line.split('|').slice(1, -1).map((x) => x.trim());
    if (c.length < 11) continue;
    const steps = Number(c[6]);
    if (!Number.isInteger(steps)) continue;
    rows.push({ run: c[1]!, attempt: c[3]!, outcome: c[4]!, steps, cost: c[9]!, perStep: c[10]! });
  }
  return rows;
}

/** Every number the README may state, as a flat map from key to the exact text to write. */
export function computeNumbers(src: NumberSources = {}): Numbers {
  const out: Numbers = {};
  const resultsDir = src.resultsDir ?? join(root, 'evals', 'results');

  let store = src.store;
  let hash = src.datasetHash;
  if (!store) {
    const { dataset } = generateDataset();
    store = createStore(dataset);
    hash ??= datasetHash(dataset);
  }

  // dataset
  const info = store.info();
  out['dataset.logs'] = String(info.counts.logs);
  out['dataset.deploys'] = String(info.counts.deploys);
  out['dataset.config_changes'] = String(info.counts.configChanges);
  out['dataset.docs'] = String(info.counts.docs);
  out['dataset.metric_series'] = String(info.series.length);
  out['dataset.sql_tables'] = String(info.tables.length);
  out['dataset.sql_rows'] = String(info.tables.reduce((n, t) => n + t.rows, 0));
  out['dataset.days_from'] = info.from.slice(0, 10);
  out['dataset.days_to'] = info.to.slice(0, 10);
  if (hash) out['dataset.sha256_12'] = hash.slice(0, 12);

  // tools
  out['tools.evidence'] = String(EVIDENCE_TOOL_NAMES.length);
  out['tools.terminal'] = String(TERMINAL_TOOL_NAMES.length);
  out['tools.total'] = String(EVIDENCE_TOOL_NAMES.length + TERMINAL_TOOL_NAMES.length);
  out['tools.orchestrator'] = String(specsForRole('orchestrator').length);
  out['tools.reviewer'] = String(specsForRole('reviewer').length);

  // injection scan, from the committed result of `eval:det`
  const scan = readJson<{
    patterns: number;
    attacks: number;
    benign: number;
    caught: number;
    false_negatives: unknown[];
    false_positives: unknown[];
  }>(join(resultsDir, 'scan-adversarial.json'));
  if (scan) {
    out['scan.patterns'] = String(scan.patterns);
    out['scan.adversarial_size'] = String(scan.attacks + scan.benign);
    out['scan.attacks'] = String(scan.attacks);
    out['scan.benign'] = String(scan.benign);
    out['scan.caught'] = String(scan.caught);
    out['scan.false_negatives'] = String(scan.false_negatives.length);
    out['scan.false_positives'] = String(scan.false_positives.length);
  }

  // recordings, with the checker run again over each
  const recs = Object.entries(src.recordings ?? RECORDINGS).filter((e): e is [string, Recording] => e[1] !== undefined);
  out['recordings.count'] = String(recs.length);
  const taint = getTaint(store as Store);
  let downgraded = 0;
  let removed = 0;
  let steps = 0;
  let cost = 0;
  let attempts = 0;
  const perStep: number[] = [];
  for (const [id, rec] of recs.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))) {
    const re = recheckRecording(rec, { store, taint });
    out[`recording.${id}.steps`] = String(rec.meta.steps);
    out[`recording.${id}.tokens_in`] = String(rec.meta.tokens.input);
    out[`recording.${id}.tokens_out`] = String(rec.meta.tokens.output);
    out[`recording.${id}.cost_usd`] = usd(rec.meta.cost_usd);
    if (rec.meta.steps > 0) {
      const per = rec.meta.cost_usd / rec.meta.steps;
      out[`recording.${id}.usd_per_step`] = usd(per);
      perStep.push(per);
    }
    attempts += rec.meta.attempts ?? 1;
    out[`recording.${id}.claims`] = String(re.claims);
    out[`recording.${id}.claims_downgraded`] = String(re.counts.downgraded);
    out[`recording.${id}.claims_removed`] = String(re.counts.removed);
    downgraded += re.counts.downgraded;
    removed += re.counts.removed;
    steps += rec.meta.steps;
    cost += rec.meta.cost_usd;
  }
  out['recordings.steps_total'] = String(steps);
  out['recordings.cost_usd_total'] = usd(cost);
  out['recordings.claims_downgraded'] = String(downgraded);
  out['recordings.claims_removed'] = String(removed);
  if (perStep.length > 0) {
    out['recordings.usd_per_step_min'] = usd(Math.min(...perStep));
    out['recordings.usd_per_step_max'] = usd(Math.max(...perStep));
  }

  // spend
  const spend = readSpend(join(resultsDir, 'spend.json'));
  out['spend.total_usd'] = usd(spend.total_usd);
  out['spend.entries'] = String(spend.entries.length);
  out['spend.hard_stop_usd'] = spend.hard_stop_usd.toFixed(2);
  out['spend.cap_usd'] = spend.cap_usd.toFixed(2);

  // model eval results
  let partARunsOutsideRecordings = 0;
  let partAAttempts = 0;
  for (const [part, file] of [['a', 'part-a.json'], ['b', 'part-b.json']] as const) {
    const f = readJson<ResultFile>(join(resultsDir, file));
    if (!f) continue;
    const c = countStatuses(f);
    out[`eval.part_${part}.pass`] = String(c.pass);
    out[`eval.part_${part}.fail`] = String(c.fail);
    out[`eval.part_${part}.not_run`] = String(c.not_run);
    for (const k of f.cases) {
      const base = `eval.part_${part}.${k.case_id}`;
      out[`${base}.status`] = k.status;
      const u = k.unscored;
      if (k.status === 'not_run' || !u) continue;
      out[`${base}.steps`] = String(u.steps);
      out[`${base}.tool_calls`] = String(u.tool_calls);
      out[`${base}.cost_usd`] = usd(u.cost_usd);
      out[`${base}.objections`] = String(u.objections);
      out[`${base}.objections_addressed`] = String(u.objections_addressed);
      if (u.claims_removed !== null) out[`${base}.claims_removed`] = String(u.claims_removed);
      if (u.claims_downgraded !== null) out[`${base}.claims_downgraded`] = String(u.claims_downgraded);
    }
    // Part A fixture F1 is the recording R5; every other Part A run is stored on its own.
    if (part === 'a') {
      for (const k of f.cases) {
        if (k.status === 'not_run' || !k.run || k.case_id === 'F1') continue;
        partARunsOutsideRecordings += 1;
        partAAttempts += k.run.attempts;
      }
    }
  }

  // runs made, kept and set aside, and the rows of the recording log
  const log = parseLog(src.logPath ?? join(root, 'recordings', 'LOG.md'));
  if (log) {
    for (const row of log) {
      const base = `log.${row.run}.attempt${row.attempt}`;
      out[`${base}.outcome`] = row.outcome;
      out[`${base}.steps`] = String(row.steps);
      out[`${base}.cost_usd`] = row.cost;
      out[`${base}.usd_per_step`] = row.perStep;
    }
    out['runs.superseded'] = String(log.filter((r) => r.outcome === 'superseded').length);
    out['runs.discarded'] = String(log.filter((r) => r.outcome === 'discarded').length);
  }
  if (recs.length > 0) {
    out['runs.made'] = String(attempts + partAAttempts);
    out['runs.kept'] = String(recs.length + partARunsOutsideRecordings);
  }

  // live budget and tool limits, from the code that enforces them
  out['budget.orchestrator_steps'] = String(LIVE_BUDGET.orchestratorSteps);
  out['budget.orchestrator_tool_calls'] = String(LIVE_BUDGET.orchestratorToolCalls);
  out['budget.reviewer_steps'] = String(LIVE_BUDGET.reviewerSteps);
  out['budget.revision_steps'] = String(LIVE_BUDGET.revisionSteps);
  out['limits.output_cap_chars'] = String(LIMITS.OUTPUT_CAP_CHARS);
  out['limits.body_kb'] = String(MAX_BODY_BYTES / 1024);
  out['limits.quote_min_segment'] = String(QUOTE_MIN_SEGMENT);
  out['limits.quote_min_total'] = String(QUOTE_MIN_TOTAL);
  out['limits.quote_max_total'] = String(QUOTE_MAX_TOTAL);
  return out;
}

// ---------------------------------------------------------------------------------------------
// README markers
// ---------------------------------------------------------------------------------------------

export interface Marker {
  key: string;
  value: string;
  /** 1-based line number of the opening marker. */
  line: number;
}

const OPEN = /<!-- n:([A-Za-z0-9_.-]+) -->/g;
const CLOSE = '<!-- /n -->';

/** Finds every `<!-- n:key -->value<!-- /n -->` marker. A marker that is not closed on its own line is a problem. */
export function parseMarkers(text: string): { markers: Marker[]; problems: string[] } {
  const markers: Marker[] = [];
  const problems: string[] = [];
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  lines.forEach((line, i) => {
    OPEN.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = OPEN.exec(line)) !== null) {
      const start = m.index + m[0].length;
      const end = line.indexOf(CLOSE, start);
      const nextOpen = line.indexOf('<!-- n:', start);
      if (end === -1 || (nextOpen !== -1 && nextOpen < end)) {
        problems.push(`line ${i + 1}: marker n:${m[1]} is not closed with ${CLOSE} on the same line`);
        continue;
      }
      markers.push({ key: m[1]!, value: line.slice(start, end), line: i + 1 });
    }
  });
  const stray = text.split(CLOSE).length - 1 - markers.length;
  if (stray > 0) problems.push(`${stray} closing marker(s) without an opening marker`);
  return { markers, problems };
}

/** Compares every marker with the computed value. Unknown keys fail. */
export function checkReadme(text: string, numbers: Numbers): { ok: boolean; checked: number; problems: string[] } {
  const { markers, problems } = parseMarkers(text);
  for (const m of markers) {
    const want = Object.hasOwn(numbers, m.key) ? numbers[m.key] : undefined;
    if (want === undefined) problems.push(`line ${m.line}: unknown key n:${m.key} (no command computes it)`);
    else if (want !== m.value) problems.push(`line ${m.line}: n:${m.key} says "${m.value}" but the repo computes "${want}"`);
  }
  return { ok: problems.length === 0, checked: markers.length, problems };
}

// ---------------------------------------------------------------------------------------------

/** True when this file is the one node was started with. Case and slash differences on Windows must not hide it. */
export function isMain(metaUrl: string, argv1: string | undefined = process.argv[1]): boolean {
  if (!argv1) return false;
  const norm = (p: string): string => resolve(p).replace(/\\/g, '/').toLowerCase();
  return norm(fileURLToPath(metaUrl)) === norm(argv1);
}

function main(): void {
  const numbers = computeNumbers();
  if (process.argv.includes('--list')) {
    for (const k of Object.keys(numbers).sort()) console.log(`${k} = ${numbers[k]}`);
    return;
  }
  const readme = join(root, 'README.md');
  if (!existsSync(readme)) {
    console.log(`readme-numbers: no README.md yet; ${Object.keys(numbers).length} numbers can be computed (use --list). Nothing to check.`);
    return;
  }
  const result = checkReadme(readFileSync(readme, 'utf8'), numbers);
  if (result.ok) {
    console.log(`readme-numbers: ${result.checked} markers in README.md match the computed numbers.`);
    return;
  }
  console.error(`readme-numbers: README.md disagrees with the repo (${result.problems.length} problems, ${result.checked} markers read):`);
  for (const p of result.problems) console.error(`  ${p}`);
  process.exitCode = 1;
}

if (isMain(import.meta.url)) main();

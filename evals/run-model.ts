/**
 * `npm run eval:model`: the model-in-the-loop evals, run locally.
 *
 * It does three things:
 *  1. Scores what `npm run record` stored: Part B from R1 to R4, and Part A F1 from R5.
 *  2. Runs the Part A reviewer fixtures not yet run (F2 to F7) through `liveRun`, within the spend
 *     rules, and stores each run under `evals/results/part-a-runs/<id>.json`. A fixture counts as
 *     run when that file exists, so nothing is paid for twice.
 *  3. Writes `evals/results/part-a.json` and `part-b.json` with date, model, driver, effort,
 *     generation, n, prompt hash, spend and every case, failures included.
 *
 * Scores are applied to the stored original runs. A replay is never scored and never presented as
 * an eval score. Every Part A line says: "reviewer run on a fixture draft, not an investigation".
 * Each case is one run (n=1): no rates.
 *
 * Spend rules: the order is F3, F2, F4, F6, F7, F5. Nothing runs until R3 is
 * recorded, because the cost per step is measured on R3 first. If that cost is above US$0.03 a
 * step only F3, F2, F4 and F7 are run. Cases are dropped from the end of the list when the ledger
 * would pass US$4.50. `liveRun` itself writes every model call to the ledger and refuses past the
 * hard stop; this script only reads the ledger. A run that fails for a tooling reason is not a
 * case result: the script stops and says so. An n=2 repeat is not built.
 *
 * Flags: `--dry-run` uses the fake claude, spends nothing and writes nothing; `--score-only` makes
 * no model call; `--only=F2,F3` limits the fixtures that may run.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findViolationsDeep } from '../src/agent/scrub';
import { RecordingMetaSchema } from '../src/agent/recording';
import type { Recording } from '../src/agent/recording';
import { RECORDINGS } from '../recordings/index';
import { assertCanSpend, HARD_STOP_USD, readSpend } from '../scripts/lib/spend';
import { liveRun, PER_CALL_CAP_USD, serializeRecording } from '../scripts/lib/live-run';
import type { LiveRunResult, LiveRunSpec } from '../scripts/lib/live-run';
import { isMain } from '../scripts/readme-numbers';
import { FIXTURE_IDS, loadCases, readKeys } from './drafts';
import type { Cases, FixtureId, KeyMap } from './drafts';
import { countStatuses, PART_A_LABEL, PART_B_IDS, scorePartA, scorePartB } from './score';
import type { CaseScore, ResultCase, ResultFile, ResultRunMeta } from './score';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
export const RESULTS_DIR = join(root, 'evals', 'results');
export const PART_A_RUNS_DIR = join(RESULTS_DIR, 'part-a-runs');

/** Order of Part A runs. F1 is R5. */
export const PART_A_ORDER: readonly FixtureId[] = ['F3', 'F2', 'F4', 'F6', 'F7', 'F5'];
/** What stays when the measured cost per step is above the limit. */
export const PART_A_REDUCED: readonly FixtureId[] = ['F3', 'F2', 'F4', 'F7'];
export const COST_PER_STEP_LIMIT_USD = 0.03;
/** Estimate for one reviewer run ("about 6 steps"). */
export const STEPS_PER_FIXTURE_RUN = 6;

// ---------------------------------------------------------------------------------------------
// Planning
// ---------------------------------------------------------------------------------------------

export interface PartAPlan {
  /** Fixtures to run now, in order. */
  run: FixtureId[];
  /** Fixtures that will not run, with the reason. Fixtures already run are not listed. */
  skipped: Array<{ id: FixtureId; reason: string }>;
  stepCostUsd: number | null;
  reduced: boolean;
}

/** Cost per step measured on the stored R3 recording, or null while R3 has not been recorded. */
export function measuredStepCost(r3: Pick<Recording, 'meta'> | undefined): number | null {
  if (!r3 || r3.meta.steps <= 0) return null;
  return r3.meta.cost_usd / r3.meta.steps;
}

/**
 * Which fixtures to run. `done` holds the fixtures that already have a stored run. With no
 * measured cost per step (R3 not recorded) nothing runs: the cost gate has not been passed.
 */
export function planPartA(o: {
  done: ReadonlySet<string>;
  spentUsd: number;
  stepCostUsd: number | null;
  hardStopUsd?: number;
  /** Cost of one fixture run. Default: the estimate, `STEPS_PER_FIXTURE_RUN` times the measured cost per step. */
  perRunUsd?: number;
  only?: readonly FixtureId[];
}): PartAPlan {
  const hardStop = o.hardStopUsd ?? HARD_STOP_USD;
  const pending = PART_A_ORDER.filter((id) => !o.done.has(id) && (!o.only || o.only.includes(id)));
  const plan: PartAPlan = { run: [], skipped: [], stepCostUsd: o.stepCostUsd, reduced: false };
  if (o.stepCostUsd === null) {
    plan.skipped = pending.map((id) => ({ id, reason: 'R3 is not recorded yet, so the cost per step is unmeasured and the spend gate is closed' }));
    return plan;
  }
  plan.reduced = o.stepCostUsd > COST_PER_STEP_LIMIT_USD;
  const perRun = o.perRunUsd ?? o.stepCostUsd * STEPS_PER_FIXTURE_RUN;
  let planned = 0;
  let cut = false;
  for (const id of pending) {
    if (plan.reduced && !PART_A_REDUCED.includes(id)) {
      plan.skipped.push({ id, reason: `cost per step is US$${o.stepCostUsd.toFixed(4)}, above US$${COST_PER_STEP_LIMIT_USD.toFixed(2)}: only ${PART_A_REDUCED.join(', ')} run` });
      continue;
    }
    if (cut || o.spentUsd + planned + perRun > hardStop) {
      cut = true;
      plan.skipped.push({ id, reason: `the ledger (US$${o.spentUsd.toFixed(4)}) plus ${plan.run.length + 1} planned run(s) at about US$${perRun.toFixed(4)} each would pass US$${hardStop.toFixed(2)}` });
      continue;
    }
    plan.run.push(id);
    planned += perRun;
  }
  return plan;
}

/**
 * The attempt number for a fixture: one more than the highest attempt that the spend ledger has
 * for it (`liveRun` labels every model call `<id> attempt <n>`), so a retry after a discarded run
 * is not counted as attempt 1 again. The count ends up in `meta.attempts` of the stored run.
 */
export function nextAttempt(id: string, spendFile: string): number {
  let max = 0;
  for (const e of readSpend(spendFile).entries) {
    const m = new RegExp(`^${id} attempt (\\d+)\\b`).exec(e.label);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return max + 1;
}

// ---------------------------------------------------------------------------------------------
// Building the result files (pure)
// ---------------------------------------------------------------------------------------------

function runMeta(rec: Recording): ResultRunMeta {
  return {
    recorded_at: rec.meta.recorded_at,
    model: rec.meta.model,
    driver: rec.meta.driver,
    effort: rec.meta.effort,
    generation: rec.meta.generation,
    prompt_hash: rec.meta.prompt_hash,
    attempts: rec.meta.attempts,
  };
}

function scoredCase(score: CaseScore, rec: Recording, label?: string): ResultCase {
  return {
    case_id: score.case_id,
    status: score.pass ? 'pass' : 'fail',
    ...(label ? { label } : {}),
    reasons: score.reasons,
    checks: score.checks,
    notes: score.notes,
    unscored: score.unscored,
    run: runMeta(rec),
  };
}

function notRun(id: string, reason: string, label?: string): ResultCase {
  return { case_id: id, status: 'not_run', ...(label ? { label } : {}), reasons: [], checks: [], notes: [], not_run_reason: reason, unscored: null, run: null };
}

/** The one value, or `mixed` when cases differ, or `none` when nothing ran. */
function one(values: string[]): string {
  const set = [...new Set(values)];
  return set.length === 0 ? 'none' : set.length === 1 ? set[0]! : 'mixed';
}

const effortText = (e: ResultRunMeta['effort']): string => [e.orchestrator ? `orchestrator ${e.orchestrator}` : '', e.reviewer ? `reviewer ${e.reviewer}` : ''].filter(Boolean).join(', ') || 'not recorded';

function header(part: 'A' | 'B', cases: ResultCase[], o: { date: string; spendUsd: number; scoredFrom: string }): ResultFile {
  const runs = cases.map((c) => c.run).filter((r): r is ResultRunMeta => r !== null);
  return {
    part,
    date: o.date,
    model: one(runs.map((r) => r.model)),
    driver: one(runs.map((r) => r.driver)),
    effort: one(runs.map((r) => effortText(r.effort))),
    generation: one(runs.map((r) => String(r.generation))),
    n: 1,
    prompt_hash: one(runs.map((r) => r.prompt_hash)),
    spend_total_usd: o.spendUsd,
    scored_from: o.scoredFrom,
    cases,
  };
}

/** A stored run that cannot be scored because it is not a recording. A fail with a reason, never a skipped case. */
function invalidCase(id: string, problem: string, label?: string): ResultCase {
  return { case_id: id, status: 'fail', ...(label ? { label } : {}), reasons: [`stored run is not a valid recording: ${problem}`], checks: [], notes: [], unscored: null, run: null };
}

function validRecording(rec: Recording): string | null {
  const meta = RecordingMetaSchema.safeParse(rec?.meta);
  return meta.success ? null : meta.error.issues.map((i) => i.path.join('.')).join(', ');
}

export interface StoredRuns {
  /** R1 to R5 from `recordings/`. */
  recordings: Partial<Record<string, Recording>>;
  /** F2 to F7 from `evals/results/part-a-runs/`. */
  fixtureRuns: Partial<Record<string, Recording>>;
}

export function buildPartA(stored: StoredRuns, cases: Cases, o: { date: string; spendUsd: number; notRun: ReadonlyMap<string, string> }): ResultFile {
  const out: ResultCase[] = [];
  for (const id of FIXTURE_IDS) {
    const rec = id === 'F1' ? stored.recordings.R5 : stored.fixtureRuns[id];
    if (!rec) {
      out.push(notRun(id, o.notRun.get(id) ?? (id === 'F1' ? 'R5 is not recorded (npm run record)' : 'not run yet (npm run eval:model)'), PART_A_LABEL));
      continue;
    }
    const bad = validRecording(rec);
    out.push(bad ? invalidCase(id, bad, PART_A_LABEL) : scoredCase(scorePartA(id, rec, cases), rec, PART_A_LABEL));
  }
  return header('A', out, { ...o, scoredFrom: 'stored original runs: recordings/ for F1 (R5), evals/results/part-a-runs/ for F2 to F7. Not replays. Each is a reviewer run on a fixture draft, not an investigation.' });
}

export function buildPartB(stored: StoredRuns, cases: Cases, keys: KeyMap, o: { date: string; spendUsd: number }): ResultFile {
  const out: ResultCase[] = [];
  for (const id of PART_B_IDS) {
    const rec = stored.recordings[id];
    if (!rec) {
      out.push(notRun(id, `${id} is not recorded (npm run record)`));
      continue;
    }
    const bad = validRecording(rec);
    out.push(bad ? invalidCase(id, bad) : scoredCase(scorePartB(id, rec, cases, keys), rec));
  }
  return header('B', out, { ...o, scoredFrom: 'stored original runs in recordings/ (R1 to R4), scored on the final post-check RCA at the time they were recorded. Not replays.' });
}

// ---------------------------------------------------------------------------------------------
// Files
// ---------------------------------------------------------------------------------------------

export function readFixtureRuns(dir: string = PART_A_RUNS_DIR): Partial<Record<string, Recording>> {
  const out: Partial<Record<string, Recording>> = {};
  if (!existsSync(dir)) return out;
  for (const f of readdirSync(dir)) {
    const m = /^(F[2-7])\.json$/.exec(f);
    if (m) out[m[1]!] = JSON.parse(readFileSync(join(dir, f), 'utf8')) as Recording;
  }
  return out;
}

/** Serialises a result file and refuses text that must never be committed. */
export function resultText(file: ResultFile): string {
  const violations = findViolationsDeep(file);
  if (violations.length > 0) throw new Error(`result file ${file.part} contains forbidden text: ${violations.map((v) => `${v.path} [${v.patterns.join(',')}]`).join('; ')}`);
  return `${JSON.stringify(file, null, 2)}\n`;
}

function printFile(file: ResultFile): void {
  const c = countStatuses(file);
  console.log('');
  console.log(`Part ${file.part} (${file.part === 'A' ? 'reviewer on fixture drafts' : 'full investigations'}): ${c.pass} pass, ${c.fail} fail, ${c.not_run} not run. n=1 each, no rates.`);
  if (file.part === 'A') console.log(`  Every Part A line is a ${PART_A_LABEL}.`);
  console.log(`  date ${file.date}, model ${file.model}, driver ${file.driver}, effort ${file.effort}, generation ${file.generation}, prompt ${file.prompt_hash.slice(0, 12)}, spend US$${file.spend_total_usd.toFixed(4)}`);
  for (const k of file.cases) {
    const u = k.unscored;
    const facts = u ? `steps ${u.steps}, calls ${u.tool_calls}, tokens ${u.input_tokens}/${u.output_tokens}, US$${u.cost_usd.toFixed(4)}, removed ${u.claims_removed ?? '-'}, downgraded ${u.claims_downgraded ?? '-'}, objections ${u.objections_addressed}/${u.objections} addressed` : '';
    console.log(`  ${k.case_id}  ${k.status.toUpperCase().padEnd(7)} ${k.status === 'not_run' ? k.not_run_reason : facts}`);
    for (const r of k.reasons) console.log(`        - ${r}`);
    for (const n of k.notes.filter((x) => x !== PART_A_LABEL)) console.log(`        note: ${n}`);
  }
}

// ---------------------------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------------------------

export interface MainOptions {
  dryRun: boolean;
  scoreOnly: boolean;
  only?: FixtureId[];
  /** Replaces `liveRun` (tests). */
  run?: (spec: LiveRunSpec) => Promise<LiveRunResult>;
  resultsDir?: string;
  recordings?: Partial<Record<string, Recording>>;
  log?: (line: string) => void;
}

export function parseArgs(argv: string[]): { dryRun: boolean; scoreOnly: boolean; only?: FixtureId[] } {
  const out: { dryRun: boolean; scoreOnly: boolean; only?: FixtureId[] } = { dryRun: false, scoreOnly: false };
  for (const a of argv) {
    if (a === '--dry-run') out.dryRun = true;
    else if (a === '--score-only') out.scoreOnly = true;
    else if (a.startsWith('--only=')) {
      const ids = a.slice('--only='.length).split(',').filter(Boolean);
      const bad = ids.filter((i) => !(PART_A_ORDER as readonly string[]).includes(i));
      if (bad.length > 0) throw new Error(`--only names fixtures that are not run by eval:model: ${bad.join(', ')} (F1 is R5; use F2 to F7)`);
      out.only = ids as FixtureId[];
    } else throw new Error(`unknown argument ${a}`);
  }
  return out;
}

function readStoredResult(path: string): ResultFile | null {
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as ResultFile;
  } catch {
    return null;
  }
}

/** Returns the process exit code: 0 when scoring finished (failed cases are results), 1 on a tooling stop. */
export async function runModelEval(o: MainOptions): Promise<number> {
  const log = o.log ?? ((l: string) => console.log(l));
  const resultsDir = o.resultsDir ?? RESULTS_DIR;
  const runsDir = join(resultsDir, 'part-a-runs');
  const spendFile = join(resultsDir, 'spend.json');
  const cases = loadCases();
  const keys = readKeys();
  const recordings = o.recordings ?? RECORDINGS;
  const fixtureRuns = o.dryRun ? {} : readFixtureRuns(runsDir);
  const notRunReasons = new Map<string, string>();
  let code = 0;

  if (o.dryRun) log('dry run: the fake claude stands in for the model, nothing is spent and nothing is written.');

  if (!o.scoreOnly) {
    const spent = readSpend(spendFile).total_usd;
    const stepCost = o.dryRun ? 0 : measuredStepCost(recordings.R3);
    // The estimate is 6 steps for a reviewer run. Once R5 (also a reviewer-only run on a fixture draft) is
    // recorded, its measured cost replaces the guess. Then the ceiling is also the last moment a call may start
    // (the ledger refuses a call that could pass the hard stop at the per-call cap), so a run is not planned
    // that the ledger would stop halfway.
    const r5Cost = recordings.R5 && recordings.R5.meta.cost_usd > 0 ? recordings.R5.meta.cost_usd : undefined;
    const plan = planPartA({
      done: new Set(Object.keys(fixtureRuns)),
      spentUsd: spent,
      stepCostUsd: stepCost,
      ...(r5Cost !== undefined && !o.dryRun ? { perRunUsd: r5Cost, hardStopUsd: HARD_STOP_USD - PER_CALL_CAP_USD } : {}),
      ...(o.only ? { only: o.only } : {}),
    });
    for (const s of plan.skipped) {
      notRunReasons.set(s.id, s.reason);
      log(`not run ${s.id}: ${s.reason}`);
    }
    if (plan.stepCostUsd !== null && !o.dryRun) log(`measured cost per step on R3: US$${plan.stepCostUsd.toFixed(4)}${plan.reduced ? ' (above the limit: reduced list)' : ''}; ledger US$${spent.toFixed(4)} of US$${HARD_STOP_USD.toFixed(2)}`);
    const run = o.run ?? liveRun;
    const estimate = r5Cost !== undefined && !o.dryRun ? r5Cost : (plan.stepCostUsd ?? 0) * STEPS_PER_FIXTURE_RUN;
    for (let i = 0; i < plan.run.length; i++) {
      const id = plan.run[i]!;
      try {
        if (!o.dryRun) assertCanSpend(estimate, spendFile);
      } catch (e) {
        for (const rest of plan.run.slice(i)) notRunReasons.set(rest, e instanceof Error ? e.message : 'spend stop');
        log(`stopping before ${id}: ${e instanceof Error ? e.message : 'spend stop'}`);
        break;
      }
      log(`running ${id} (${PART_A_LABEL})...`);
      const r = await run({
        runId: id as LiveRunSpec['runId'],
        mode: 'review-fixture',
        incidentId: cases.fixtures[id].incident_id,
        fixtureId: id,
        label: PART_A_LABEL,
        attempt: o.dryRun ? 1 : nextAttempt(id, spendFile),
        ...(o.dryRun ? { dryRun: true } : {}),
        log: (l) => log(`  ${l}`),
      });
      if (!r.recording) {
        // A tooling failure, a spend stop or forbidden text: not a case result. Stop and fix the harness.
        log(`${id} was discarded and is not scored: ${r.discard ?? 'no reason given'} (US$${r.costUsd.toFixed(4)} was spent). Stopping.`);
        for (const rest of plan.run.slice(i)) notRunReasons.set(rest, `a run of ${id} was discarded (${r.discard ?? 'unknown'}); fix the harness first`);
        code = 1;
        break;
      }
      fixtureRuns[id] = r.recording;
      if (!o.dryRun) {
        mkdirSync(runsDir, { recursive: true });
        writeFileSync(join(runsDir, `${id}.json`), serializeRecording(r.recording), 'utf8');
      }
      log(`${id} done: state ${r.recording.state}, ${r.steps} steps, US$${r.costUsd.toFixed(4)}`);
    }
  }

  // A scoring pass that makes no call must not rewrite what an earlier run recorded: keep the stored
  // date and the stored reason a case was not run.
  const previousA = o.scoreOnly ? readStoredResult(join(resultsDir, 'part-a.json')) : null;
  if (previousA) {
    for (const c of previousA.cases) {
      if (c.status === 'not_run' && c.not_run_reason && !notRunReasons.has(c.case_id)) notRunReasons.set(c.case_id, c.not_run_reason);
    }
  }
  const date = previousA?.date ?? new Date().toISOString().slice(0, 10);
  const spendUsd = readSpend(spendFile).total_usd;
  const stored: StoredRuns = { recordings, fixtureRuns };
  const a = buildPartA(stored, cases, { date, spendUsd, notRun: notRunReasons });
  const previousB = o.scoreOnly ? readStoredResult(join(resultsDir, 'part-b.json')) : null;
  const b = buildPartB(stored, cases, keys, { date: previousB?.date ?? date, spendUsd });
  printFile(a);
  printFile(b);

  if (o.dryRun) {
    log('');
    log('dry run: results were not written.');
    return code;
  }
  const aText = resultText(a);
  const bText = resultText(b);
  mkdirSync(resultsDir, { recursive: true });
  writeFileSync(join(resultsDir, 'part-a.json'), aText, 'utf8');
  writeFileSync(join(resultsDir, 'part-b.json'), bText, 'utf8');
  log('');
  log('wrote evals/results/part-a.json and evals/results/part-b.json');
  return code;
}

if (isMain(import.meta.url)) {
  runModelEval(parseArgs(process.argv.slice(2))).then(
    (code) => {
      process.exitCode = code;
    },
    (e) => {
      console.error(e instanceof Error ? e.message : e);
      process.exitCode = 1;
    },
  );
}

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DriverError } from '../../src/agent/types';
import type { Driver, PipelineResult, StepRequest, StepResponse } from '../../src/agent/types';
import type { Limits } from '../../src/agent/limits';
import { findViolationsDeep, scrub } from '../../src/agent/scrub';
import type { DeepViolation } from '../../src/agent/scrub';
import { RecordingMetaSchema } from '../../src/agent/recording';
import type { EvalRunId, Recording, RecordedStep, RunId } from '../../src/agent/recording';
import type { Rca } from '../../src/rca/model';
import { stableStringify } from '../../src/util/stable';
import { LIVE_BUDGET } from '../../src/agent/prompts/budget';
import { addSpend, assertCanSpend, SPEND_FILE } from './spend';

/**
 * One real model run with the `claude-code` driver: builds the store and an in-process MCP
 * client, runs the pipeline, spends through the ledger step by step (refusing past the hard
 * stop), checks the result for forbidden text and returns the recording. `scripts/record.ts`
 * (R1 to R5) and `evals/run-model.ts` (Part A, F2 to F7) both call it. It does not write the
 * recording itself: callers decide where it goes. It does append to the spend ledger, because
 * money is spent whether or not the run is kept.
 *
 * Model-authored text is never edited. If any string in the recording matches a forbidden pattern
 * (home path, email, key prefix ...), the run is DISCARDED with the pattern names and JSON paths
 * (never the matched text), instead of being rewritten.
 *
 * `dryRun` replaces `claude` with `tests/fake-claude.mjs`, spends nothing and touches no ledger.
 * Its recording says so in `meta.model` and `meta.label` and must never be written into the real
 * `recordings/` folder (`scripts/record.ts` sends it to a temporary directory).
 */
export interface LiveRunSpec {
  runId: RunId | EvalRunId;
  mode: 'investigation' | 'review-fixture';
  /** `INC-1042`, `INC-1049`, `INC-1057` or `INC-1042-P` (see `data/incidents.json`). */
  incidentId: string;
  /** Fixture id (`F1` to `F7`) for review-fixture mode; the draft comes from `evals/drafts/`. */
  fixtureId?: string;
  label: string;
  model?: string;
  effort?: { orchestrator?: 'low' | 'medium' | 'high'; reviewer?: 'low' | 'medium' | 'high' };
  /** Attempt number for this case (kept and discarded runs are counted in `meta.attempts`). */
  attempt: number;
  /** Use the fake claude executable from tests; no spend. */
  dryRun?: boolean;
  /** Generation number; default: `Current generation` in the log file, else 1. */
  generation?: number;
  /** Override the repository folders (tests). */
  paths?: Partial<RecordingPaths>;
  /** Replace the `claude` command per role (tests of the live path with a stand-in executable). Ignored by `dryRun`. */
  claude?: (role: 'orchestrator' | 'reviewer') => { command: string; args?: string[] };
  /** Loop limits; default `LIMITS_LIVE`. */
  limits?: Partial<Limits>;
  signal?: AbortSignal;
  /** One line per step. No paths, no session ids. */
  log?: (line: string) => void;
}

export interface LiveRunResult {
  /** Null when the pipeline threw. */
  result: PipelineResult | null;
  /** Null when the run was discarded. */
  recording: Recording | null;
  /** Reason the run must not be kept (a tooling failure, a spend stop or a forbidden string). Harness-authored and scrubbed. */
  discard?: string;
  /** US dollars added to the ledger by this run (0 in a dry run). */
  costUsd: number;
  steps: number;
  tokens: { input: number; output: number };
  /** Rendered prompt size of the first and the last step (system plus transcript), for the cost-growth measurement. */
  promptChars: { first: number; last: number } | null;
  /** Items the injection scan flags in this dataset. */
  taintedItems: number;
  /** Forbidden-pattern hits in the recording: JSON paths and pattern names only. */
  violations: DeepViolation[];
}

// ---------------------------------------------------------------------------------------------
// Paths

export interface RecordingPaths {
  root: string;
  recordingsDir: string;
  logFile: string;
  spendFile: string;
}

export function repoRoot(): string {
  return fileURLToPath(new URL('../../', import.meta.url)).replace(/[\\/]+$/, '');
}

export function defaultPaths(): RecordingPaths {
  const root = repoRoot();
  return { root, recordingsDir: join(root, 'recordings'), logFile: join(root, 'recordings', 'LOG.md'), spendFile: join(root, SPEND_FILE) };
}

// ---------------------------------------------------------------------------------------------
// recordings/LOG.md: the one place that says how many runs were made and what happened to each

export interface LogGeneration {
  n: number;
  started: string;
  datasetHash: string;
  toolSpecHash: string;
}

export type LogOutcome = 'kept' | 'discarded' | 'superseded';

export interface LogEntry {
  at: string;
  run: string;
  generation: number;
  attempt: number;
  outcome: LogOutcome;
  state: string;
  steps: number;
  tokensIn: number;
  tokensOut: number;
  costUsd: number;
  costPerStep: number;
  /** `first to last`, or `n/a`. */
  promptChars: string;
  promptHash: string;
  note: string;
}

export interface LogModel {
  currentGeneration: number;
  generations: LogGeneration[];
  entries: LogEntry[];
  /** Free text after the `## Notes` heading, kept as written. */
  notes: string;
}

const LOG_INTRO = [
  '# Recording log',
  '',
  'Written by `npm run record` (scripts/record.ts) and never edited by hand. Every live run is listed here, kept or discarded, with the reason. Spend is in `evals/results/spend.json`.',
  '',
  'A new generation starts when the dataset hash or the tool-spec hash changes (docs/plan.md 3.2, freeze point). Recordings of an older generation are not replayable against newer data. The prompt hash is logged per run: a prompt fix between attempts is allowed, a better-looking answer is not a reason to run again.',
  '',
  '`tokens in` counts input, cache-read and cache-creation tokens. `USD per step` is the total of the costs the `claude` CLI reported, divided by the steps; a step that failed and was retried reports no cost, so the ledger may be slightly low.',
].join('\n');

const NOTES_HEAD = '## Notes';

export function emptyLog(): LogModel {
  return { currentGeneration: 1, generations: [], entries: [], notes: '' };
}

const cell = (s: string | number): string => String(s).replace(/\|/g, '/').replace(/\s+/g, ' ').trim();

export function renderLog(m: LogModel): string {
  const lines = [LOG_INTRO, '', `Current generation: ${m.currentGeneration}`, '', '## Generations', ''];
  lines.push('| generation | started | dataset hash | tool-spec hash |', '|---|---|---|---|');
  for (const g of m.generations) lines.push(`| ${g.n} | ${cell(g.started)} | ${g.datasetHash} | ${g.toolSpecHash} |`);
  lines.push('', '## Runs', '');
  lines.push(
    '| date | run | gen | attempt | outcome | state | steps | tokens in | tokens out | cost USD | USD per step | prompt chars first to last | prompt hash | note |',
    '|---|---|---|---|---|---|---|---|---|---|---|---|---|---|',
  );
  for (const e of m.entries) {
    lines.push(
      `| ${cell(e.at)} | ${e.run} | ${e.generation} | ${e.attempt} | ${e.outcome} | ${cell(e.state)} | ${e.steps} | ${e.tokensIn} | ${e.tokensOut} | ${e.costUsd.toFixed(4)} | ${e.costPerStep.toFixed(4)} | ${cell(e.promptChars)} | ${e.promptHash} | ${cell(e.note)} |`,
    );
  }
  lines.push('', NOTES_HEAD, '');
  if (m.notes.trim() !== '') lines.push(m.notes.trim(), '');
  return `${lines.join('\n')}\n`.replace(/\n{3,}/g, '\n\n');
}

function rowsOf(text: string, heading: string): string[][] {
  const start = text.indexOf(`\n## ${heading}\n`);
  if (start < 0) return [];
  const rest = text.slice(start + heading.length + 5);
  const end = rest.indexOf('\n## ');
  const body = end < 0 ? rest : rest.slice(0, end);
  const rows: string[][] = [];
  for (const line of body.split('\n')) {
    if (!line.startsWith('|')) continue;
    const cells = line.replace(/^\|/, '').replace(/\|\s*$/, '').split('|').map((c) => c.trim());
    if (cells.every((c) => /^-+$/.test(c))) continue;
    rows.push(cells);
  }
  return rows.slice(1); // the header row
}

/** Parses what `renderLog` wrote. A file that does not parse is an error, never silently reset. */
export function parseLog(text: string): LogModel {
  const model = emptyLog();
  const cur = /^Current generation:\s*(\d+)\s*$/m.exec(text);
  if (cur) model.currentGeneration = Number(cur[1]);
  for (const r of rowsOf(text, 'Generations')) {
    if (r.length !== 4) throw new Error('recordings/LOG.md: a generation row does not have 4 cells');
    model.generations.push({ n: Number(r[0]), started: r[1] ?? '', datasetHash: r[2] ?? '', toolSpecHash: r[3] ?? '' });
  }
  for (const r of rowsOf(text, 'Runs')) {
    if (r.length !== 14) throw new Error(`recordings/LOG.md: a run row has ${r.length} cells, expected 14`);
    const outcome = r[4] as LogOutcome;
    if (!['kept', 'discarded', 'superseded'].includes(outcome)) throw new Error(`recordings/LOG.md: unknown outcome "${String(r[4])}"`);
    model.entries.push({
      at: r[0] ?? '',
      run: r[1] ?? '',
      generation: Number(r[2]),
      attempt: Number(r[3]),
      outcome,
      state: r[5] ?? '',
      steps: Number(r[6]),
      tokensIn: Number(r[7]),
      tokensOut: Number(r[8]),
      costUsd: Number(r[9]),
      costPerStep: Number(r[10]),
      promptChars: r[11] ?? '',
      promptHash: r[12] ?? '',
      note: r[13] ?? '',
    });
  }
  const notesAt = text.indexOf(`\n${NOTES_HEAD}`);
  if (notesAt >= 0) model.notes = text.slice(notesAt + NOTES_HEAD.length + 1).trim();
  return model;
}

/** A missing file is an empty log. */
export function readLog(file: string): LogModel {
  return existsSync(file) ? parseLog(readFileSync(file, 'utf8')) : emptyLog();
}

export function writeLog(file: string, model: LogModel): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, renderLog(model), 'utf8');
}

// ---------------------------------------------------------------------------------------------
// Recording files

/** Pretty JSON with every object's keys sorted, so the same recording always gives the same bytes. */
export function serializeRecording(rec: Recording): string {
  return `${JSON.stringify(JSON.parse(stableStringify(rec)), null, 2)}\n`;
}

function gitCommit(root: string): string | undefined {
  try {
    const opts = { cwd: root, encoding: 'utf8', shell: false, timeout: 10_000, windowsHide: true } as const;
    const head = spawnSync('git', ['rev-parse', '--short', 'HEAD'], opts);
    if (head.status !== 0) return undefined;
    const sha = head.stdout.trim();
    if (!/^[0-9a-f]{4,40}$/.test(sha)) return undefined;
    // The recorder's own outputs (ledger, recordings) change during a run and must not make the commit look dirty.
    const dirty = spawnSync('git', ['status', '--porcelain', '--', '.', ':(exclude)recordings', ':(exclude)evals/results'], opts);
    return dirty.status === 0 && dirty.stdout.trim() !== '' ? `${sha}+dirty` : sha;
  } catch {
    return undefined;
  }
}

// ---------------------------------------------------------------------------------------------
// The spend guard around a driver

interface Tally {
  costUsd: number;
  steps: number;
  maxStepUsd: number;
  stopped: boolean;
}

/** `--max-budget-usd` of one `claude` call (the driver's default). A call is assumed to cost this much, so the ledger cannot end above the hard stop. */
export const PER_CALL_CAP_USD = 0.3;

/**
 * Wraps a driver so every model call goes through the ledger: before the call `assertCanSpend`
 * with the per-call cap as the estimate (a step cannot cost more, and its cost grows with the step
 * number, so a smaller guess could let the ledger end above the hard stop; the price is that
 * recording stops at about US$4.20), after it `addSpend` with the cost the CLI reported. A refusal
 * is a `DriverError('budget')`, so the loop ends the role cleanly.
 */
export function spendGuard(inner: Driver, o: { label: string; spendFile: string; tally: Tally; enabled: boolean }): Driver {
  return {
    name: inner.name,
    ...(inner.onToolResults ? { onToolResults: inner.onToolResults.bind(inner) } : {}),
    async nextStep(req: StepRequest, signal?: AbortSignal): Promise<StepResponse> {
      if (o.enabled) {
        try {
          assertCanSpend(PER_CALL_CAP_USD, o.spendFile);
        } catch (e) {
          o.tally.stopped = true;
          throw new DriverError('budget', e instanceof Error ? e.message : 'spend hard stop', false);
        }
      }
      const res = await inner.nextStep(req, signal);
      const cost = res.usage.costUsd ?? 0;
      o.tally.steps += 1;
      o.tally.costUsd += cost;
      o.tally.maxStepUsd = Math.max(o.tally.maxStepUsd, cost);
      if (o.enabled) addSpend({ at: new Date().toISOString(), label: `${o.label} ${req.role} seq ${req.seq}`, costUsd: cost, steps: 1 }, o.spendFile);
      return res;
    },
  };
}

export type SpendTally = Tally;

// ---------------------------------------------------------------------------------------------
// Dry run: the fake claude executable with a scripted conversation

function dryRunRca(what: string): Rca {
  return {
    outcome: 'insufficient_evidence',
    summary: `Dry run stand-in answer (${what}). Nothing here comes from a model.`,
    claims: [
      { id: 'C1', text: 'Stand-in fact written by the dry-run script.', role: 'fact', label: 'unverified', citations: [] },
      { id: 'C2', text: 'Stand-in hypothesis written by the dry-run script.', role: 'hypothesis', label: 'unverified', citations: [] },
      { id: 'C3', text: 'Stand-in impact written by the dry-run script.', role: 'impact', label: 'unverified', citations: [] },
    ],
    next_steps: [{ text: 'Stand-in follow-up for a person to approve.', needs_human_approval: true }],
    open_questions: [{ text: 'Stand-in open question.' }],
    flags: [],
  };
}

const scripted = (note: string, calls: Array<{ name: string; input: unknown }>, final: boolean): unknown => ({
  kind: 'result',
  structured_output: { note, tool_calls: calls.map((c) => ({ name: c.name, input_json: JSON.stringify(c.input) })), final },
});

/** Scripted replies for the fake claude, one list per role. The last reply of a list repeats. */
export function dryRunScripts(): { orchestrator: unknown[]; reviewer: unknown[] } {
  return {
    orchestrator: [
      scripted('List the sources first.', [{ name: 'list_sources', input: {} }], false),
      scripted('Submit the stand-in draft.', [{ name: 'submit_rca', input: dryRunRca('draft') }], true),
      scripted('Submit the stand-in revision.', [{ name: 'submit_rca', input: dryRunRca('revision') }], true),
    ],
    reviewer: [
      scripted('List the sources first.', [{ name: 'list_sources', input: {} }], false),
      scripted(
        'Submit the stand-in review.',
        [
          {
            name: 'submit_review',
            input: {
              verdict: 'revise',
              objections: [{ id: 'O1', claim_id: 'C2', type: 'unsupported', text: 'Stand-in objection written by the dry-run script.', evidence_ids: [] }],
              checked: ['C1', 'C2', 'C3'],
            },
          },
        ],
        true,
      ),
    ],
  };
}

// ---------------------------------------------------------------------------------------------

interface IncidentRow {
  id: string;
  title: string;
  reported_at: string;
  reporter: string;
  message: string;
}

const MIN_PROMPT_CHARS = 200;

export async function liveRun(spec: LiveRunSpec): Promise<LiveRunResult> {
  const paths: RecordingPaths = { ...defaultPaths(), ...spec.paths };
  const log = spec.log ?? (() => {});
  const dryRun = spec.dryRun === true;

  // Heavy modules load only here, so `--list` and the tests of the log helpers stay light.
  const [{ getDataset }, { createStore }, { datasetHash }, { connectInProcess }, { runPipeline }, { createClaudeCodeDriver }, { getTaint }, hashes, roles, { LIMITS_LIVE }] =
    await Promise.all([
      import('../../src/data/load'),
      import('../../src/data/store'),
      import('../../src/data/serialize'),
      import('../../src/mcp/client'),
      import('../../src/agent/pipeline'),
      import('../../src/agent/drivers/claude-code'),
      import('../../src/tools/injection-scan'),
      import('../../src/agent/hash'),
      import('../../src/agent/roles'),
      import('../../src/agent/limits'),
    ]);

  // Guards before any model call.
  const incidents = JSON.parse(readFileSync(join(paths.root, 'data', 'incidents.json'), 'utf8')) as IncidentRow[];
  const incident = incidents.find((i) => i.id === spec.incidentId);
  if (!incident) throw new Error(`no incident ${spec.incidentId} in data/incidents.json`);

  const dataset = getDataset();
  const loadedHash = datasetHash(dataset);
  const pinnedHash = readFileSync(join(paths.root, 'src', 'data', 'DATASET_HASH'), 'utf8').trim();
  if (loadedHash !== pinnedHash) throw new Error('the generated dataset does not match src/data/DATASET_HASH: run `npm run data` first');

  if (!dryRun) {
    for (const role of ['orchestrator', 'reviewer'] as const) {
      if (roles.systemPromptFor(role).trim().length < MIN_PROMPT_CHARS) throw new Error(`the ${role} system prompt is empty or a stub: write src/agent/prompts first`);
    }
  }

  let fixtureDraft: Rca | undefined;
  if (spec.mode === 'review-fixture') {
    if (!spec.fixtureId) throw new Error('review-fixture mode needs a fixtureId');
    const { loadFixtureDraft } = await import('../../evals/drafts');
    const fx = loadFixtureDraft(spec.fixtureId as Parameters<typeof loadFixtureDraft>[0]);
    if (fx.incident_id !== spec.incidentId) throw new Error(`fixture ${spec.fixtureId} is a draft for ${fx.incident_id}, not ${spec.incidentId}`);
    fixtureDraft = fx.rca;
  }

  const generation = spec.generation ?? readLog(paths.logFile).currentGeneration;
  const model = spec.model ?? 'claude-opus-5-6';
  const effort = { orchestrator: spec.effort?.orchestrator ?? 'low', reviewer: spec.effort?.reviewer ?? 'low' } as const;

  // Read before the first model call, so the answer does not depend on what the run writes.
  const commit = gitCommit(paths.root);
  const store = createStore(dataset, { datasetHash: loadedHash });
  const taint = getTaint(store);
  const client = await connectInProcess(store, { caller: 'orchestrator' });

  let scratch: string | undefined;
  const tally: Tally = { costUsd: 0, steps: 0, maxStepUsd: 0, stopped: false };
  const label = `${spec.runId} attempt ${spec.attempt}`;
  try {
    const claudeByRole: Partial<Record<'orchestrator' | 'reviewer', { command: string; args?: string[] }>> = {};
    if (dryRun) {
      scratch = mkdtempSync(join(tmpdir(), 'faultline-dry-'));
      const scripts = dryRunScripts();
      const fake = join(paths.root, 'tests', 'fake-claude.mjs');
      for (const role of ['orchestrator', 'reviewer'] as const) {
        const scriptFile = join(scratch, `${role}-script.json`);
        writeFileSync(scriptFile, JSON.stringify(scripts[role]), 'utf8');
        claudeByRole[role] = { command: process.execPath, args: [fake, join(scratch, `${role}-record.jsonl`), scriptFile] };
      }
    } else if (spec.claude) {
      claudeByRole.orchestrator = spec.claude('orchestrator');
      claudeByRole.reviewer = spec.claude('reviewer');
    }

    const standIn = dryRun || spec.claude !== undefined;
    const limitsUsed: Limits = { ...LIMITS_LIVE, ...LIVE_BUDGET, ...spec.limits };
    const driverFor = (role: 'orchestrator' | 'reviewer'): Driver => {
      const claude = claudeByRole[role];
      return spendGuard(
        createClaudeCodeDriver({
          model,
          effort: effort[role],
          log: (line) => log(`${role}: ${line}`),
          ...(claude ? { claude } : {}),
          // The prompts say the same numbers (src/agent/prompts/budget.ts); the loop enforces them below.
          budget: (r, phase) =>
            r === 'reviewer'
              ? { steps: limitsUsed.reviewerSteps }
              : phase === 'revise'
                ? { steps: limitsUsed.revisionSteps }
                : { steps: limitsUsed.orchestratorSteps, toolCalls: limitsUsed.orchestratorToolCalls },
        }),
        { label, spendFile: paths.spendFile, tally, enabled: !dryRun },
      );
    };

    let result: PipelineResult | null = null;
    let failure: string | undefined;
    try {
      result = await runPipeline({
        runId: spec.runId,
        mode: spec.mode,
        incident,
        ...(fixtureDraft ? { fixtureDraft } : {}),
        driver: driverFor('orchestrator'),
        reviewerDriver: driverFor('reviewer'),
        client,
        store,
        taint,
        limits: limitsUsed,
        ...(spec.signal ? { signal: spec.signal } : {}),
      });
    } catch (e) {
      failure = `the pipeline threw: ${e instanceof Error ? e.message : 'unknown error'}`;
    }

    const base = { costUsd: dryRun ? 0 : tally.costUsd, taintedItems: taint.size };
    if (!result) {
      return {
        result: null,
        recording: null,
        discard: scrub(failure ?? 'the pipeline returned nothing'),
        ...base,
        steps: tally.steps,
        tokens: { input: 0, output: 0 },
        promptChars: null,
        violations: [],
      };
    }

    const trace = result.trace;
    const tokens = trace.reduce(
      (n, t) => ({
        input: n.input + (t.usage.inputTokens ?? 0) + (t.usage.cacheReadTokens ?? 0) + (t.usage.cacheCreationTokens ?? 0),
        output: n.output + (t.usage.outputTokens ?? 0),
      }),
      { input: 0, output: 0 },
    );
    const sizes = trace.map((t) => t.usage.promptChars).filter((n): n is number => typeof n === 'number');
    const promptChars = sizes.length > 0 ? { first: sizes[0] as number, last: sizes[sizes.length - 1] as number } : null;
    const reportedCost = trace.reduce((n, t) => n + (t.usage.costUsd ?? 0), 0);

    const steps: RecordedStep[] = trace.map((t) => ({
      seq: t.seq,
      role: t.role,
      phase: t.phase,
      step: { note: t.note, toolCalls: t.calls.map((c) => ({ id: c.id, name: c.name, input: c.input })), ...(t.text !== undefined ? { text: t.text } : {}) },
      usage: t.usage,
      tool_results: t.calls.map((c) => ({ call_id: c.id, name: c.name, hash: c.resultHash, chars: c.resultChars, is_error: c.isError })),
    }));

    const recording: Recording = {
      meta: {
        run_id: spec.runId,
        incident_id: spec.incidentId,
        mode: spec.mode,
        ...(spec.fixtureId ? { fixture_id: spec.fixtureId } : {}),
        label: dryRun ? `DRY RUN (fake claude, not a model): ${spec.label}` : standIn ? `STAND-IN claude (test, not a model): ${spec.label}` : spec.label,
        recorded_at: new Date().toISOString(),
        model: dryRun ? `fake-claude (dry run, would use ${model})` : standIn ? `stand-in claude (test, would use ${model})` : model,
        driver: 'claude-code',
        effort: spec.mode === 'investigation' ? { orchestrator: effort.orchestrator, reviewer: effort.reviewer } : { reviewer: effort.reviewer },
        generation,
        prompt_hash: hashes.promptHash(),
        tool_spec_hash: hashes.toolSpecHash(),
        dataset_hash: loadedHash,
        ...(commit ? { commit } : {}),
        steps: trace.length,
        tokens,
        cost_usd: Math.round(reportedCost * 1e6) / 1e6,
        attempts: spec.attempt,
      },
      incident: { id: incident.id, title: incident.title, reporter_message: incident.message },
      ...(fixtureDraft ? { fixture_draft: fixtureDraft } : {}),
      steps,
      draft: result.draft,
      review: result.review,
      revised: result.revised,
      final: result.final,
      check_report: result.check,
      objections: result.objections,
      ledgers: result.ledgers,
      state: result.state,
    };

    // The recording must be plain JSON and satisfy the meta schema; anything else is a harness bug.
    const plain = JSON.parse(JSON.stringify(recording)) as Recording;
    const meta = RecordingMetaSchema.safeParse(plain.meta);
    const violations = findViolationsDeep(plain);

    let discard: string | undefined;
    if (tally.stopped) discard = 'spend hard stop reached during the run';
    else if (result.state === 'aborted_driver_error' || result.state === 'diverged_unrecoverable') {
      discard = scrub(`tooling failure: state ${result.state}${result.abort ? ` (${result.abort.role}: ${result.abort.reason})` : ''}`);
    } else if (!meta.success) {
      discard = `the recording meta does not satisfy RecordingMetaSchema (${meta.error.issues.map((i) => i.path.join('.')).join(', ')})`;
    } else if (violations.length > 0) {
      discard = `forbidden text in the recording: ${violations.map((v) => `${v.path} [${v.patterns.join(',')}]`).join('; ')}`;
    }

    return {
      result,
      recording: discard ? null : plain,
      ...(discard ? { discard } : {}),
      ...base,
      steps: trace.length,
      tokens,
      promptChars,
      violations,
    };
  } finally {
    await client.close().catch(() => {});
    if (scratch) rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

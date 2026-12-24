import { decide } from '../contract/policy';
import { getToolDef, ledgerIds, TERMINAL_FOR_ROLE, TERMINAL_TOOL_NAMES } from '../contract/registry';
import type { ToolErrorBody, ToolErrorCode } from '../contract/types';
import type { EvidenceClient } from '../mcp/client';
import { isDivergenceReporter } from './drivers/replay';
import { hashResult } from './hash';
import { NUDGE_TEXT, type Limits } from './limits';
import { toolsFor } from './roles';
import {
  DriverError,
  type Decision,
  type Driver,
  type Phase,
  type Role,
  type StepRequest,
  type StepResponse,
  type ToolCall,
  type ToolResultMessage,
  type ToolResultRecord,
  type TraceCall,
  type TraceStep,
  type TranscriptMessage,
  type Usage,
} from './types';

/**
 * One role's agent loop. The repo owns it: it asks the driver for the next step (tool calls or
 * final), validates each input against its schema, runs the tool through the policy check and
 * the MCP client, appends the result, and repeats within step, tool-call, time and retry limits.
 * Docs/plan.md 3.6 and 3.7 have the exact rules. No module under `src/agent/` imports `src/tools/`
 * (checked by `agent.mcp-only.test.ts`). The loop uses only `src/contract/` (`specsForRole`,
 * `decide`, `ledgerIds`, the tool schemas) and reaches evidence only through the `EvidenceClient`.
 *
 * Rules this implementation applies (all covered by `tests/loop.limits.test.ts`):
 * - Per call, in order: policy (`decide`; unknown tools are denied) first, then the contract schema
 *   (invalid input), then execution. A denied call is never validated and never executed.
 * - Every call id gets exactly one result. The results of one step are appended as ONE
 *   `tool_results` message, in call order, and `driver.onToolResults` is called once after them.
 * - A terminal call (`submit_rca`, `submit_review`) is accepted only when it is the only call of its
 *   step, so a submission never rests on results the model had not read. A mixed step gets an
 *   `invalid` result for the terminal call; the other calls run normally. An accepted terminal call
 *   gets an acknowledgement result, so the transcript can be continued (the orchestrator's revision).
 * - The tool-call cap counts the non-terminal calls the model issued (allowed, denied or invalid).
 *   A step that would cross the cap is not executed: all its calls are answered with a policy
 *   denial and the role ends `tool_limit`. The reviewer has no tool-call cap, only its step cap.
 * - A consecutive-invalid counter goes up for each invalid call (including a server `invalid_input`)
 *   and resets on an executed call that was not invalid. Denied calls leave it alone. It is checked
 *   after the step, so every call of the step is still answered.
 * - A step with no tool call is a real step (own seq). The first one gets `NUDGE_TEXT`; a second one,
 *   or one on the last allowed step, ends the role `no_submission`.
 * - With the `anthropic` driver, `limits.maxInputTokens` caps the input tokens this role has used so far
 *   (`inputTokens + cacheReadTokens + cacheCreationTokens`, because with prompt caching `inputTokens`
 *   alone is only the uncached tail). It is checked before each step; the role ends `token_limit`.
 *   The other drivers do not report comparable counts, so the cap does not apply to them.
 * - Driver errors never execute tools. `refusal`, `max_tokens`, `schema_enforcement_failed`,
 *   `budget` and `malformed` end the role `driver_error`; `diverged_unrecoverable` ends it with
 *   that reason; only a `retryable` `transport`, `rate_limited` or `malformed` error is retried
 *   (`stepRetries` times, same seq). A failed step writes no `TraceStep` and uses no seq.
 */
export interface RoleRunInput {
  role: Role;
  phase: Phase;
  system: string;
  /** First user message for this role (or the revision request when `transcript` is given). */
  prompt: string;
  /** Continue an existing transcript (the orchestrator's revision). It is copied, never mutated. */
  transcript?: TranscriptMessage[];
  driver: Driver;
  client: EvidenceClient;
  limits: Limits;
  /** Global seq of the first step of this run. */
  startSeq: number;
  /** Absolute wall-clock deadline in epoch milliseconds (compared with `now()`). */
  deadlineMs: number;
  signal?: AbortSignal;
  /** Clock for the deadline. Defaults to `Date.now`. */
  now?: () => number;
}

export type RoleEnd =
  | { kind: 'submitted'; input: unknown }
  | { kind: 'aborted'; reason: 'no_submission' | 'step_limit' | 'tool_limit' | 'token_limit' | 'time_limit' | 'invalid_input' | 'driver_error' | 'diverged_unrecoverable'; detail: string };

export interface RoleRunOutput {
  end: RoleEnd;
  transcript: TranscriptMessage[];
  trace: TraceStep[];
  /** Ids this role saw (see `ledgerIds`), in first-seen order. */
  ledger: string[];
  nextSeq: number;
  usage: Usage;
  /** Non-terminal tool calls the model issued in this run (allowed, denied and invalid). */
  toolCalls: number;
}

type AbortReason = Extract<RoleEnd, { kind: 'aborted' }>['reason'];

/** Driver errors that are final whatever `retryable` says. */
const NEVER_RETRY = new Set(['refusal', 'max_tokens', 'schema_enforcement_failed', 'budget', 'diverged_unrecoverable']);
const TERMINAL_NAMES: readonly string[] = TERMINAL_TOOL_NAMES;

class DeadlineError extends Error {}

function errorText(code: ToolErrorCode, message: string, field?: string): string {
  const body: ToolErrorBody = { error: { code, message: message.slice(0, 400), ...(field ? { field } : {}) } };
  return JSON.stringify(body);
}

interface CallResult {
  content: string;
  isError: boolean;
  decision: Decision;
  /** Parsed terminal input, set only when a terminal call was accepted. */
  submitted?: { input: unknown };
}

function stepCap(role: Role, phase: Phase, limits: Limits): number {
  if (role === 'reviewer') return limits.reviewerSteps;
  return phase === 'revise' ? limits.revisionSteps : limits.orchestratorSteps;
}

function toolCap(role: Role, limits: Limits): number {
  return role === 'orchestrator' ? limits.orchestratorToolCalls : Number.POSITIVE_INFINITY;
}

function addUsage(total: Usage, u: Usage): void {
  total.inputTokens += u.inputTokens ?? 0;
  total.outputTokens += u.outputTokens ?? 0;
  for (const k of ['cacheReadTokens', 'cacheCreationTokens', 'costUsd', 'durationMs'] as const) {
    const v = u[k];
    if (typeof v === 'number') total[k] = (total[k] ?? 0) + v;
  }
}

export async function runRole(input: RoleRunInput): Promise<RoleRunOutput> {
  const { role, phase, driver, client, limits } = input;
  const now = input.now ?? Date.now;
  const maxSteps = stepCap(role, phase, limits);
  const maxToolCalls = toolCap(role, limits);
  const terminalTool = TERMINAL_FOR_ROLE[role];
  const tools = toolsFor(role);
  const reporter = isDivergenceReporter(driver) ? driver : null;

  const transcript: TranscriptMessage[] = [...(input.transcript ?? []), { kind: 'user', text: input.prompt }];
  const trace: TraceStep[] = [];
  const ledger: string[] = [];
  const ledgerSet = new Set<string>();
  const usage: Usage = { inputTokens: 0, outputTokens: 0 };
  let seq = input.startSeq;
  let steps = 0;
  let toolCalls = 0;
  let consecutiveInvalid = 0;
  let nudged = false;

  const finish = (end: RoleEnd): RoleRunOutput => ({ end, transcript, trace, ledger, nextSeq: seq, usage, toolCalls });
  const abort = (reason: AbortReason, detail: string): RoleRunOutput => finish({ kind: 'aborted', reason, detail });

  /** Runs one call and returns the text appended to the transcript. */
  async function runCall(call: ToolCall, soleCall: boolean): Promise<CallResult> {
    const policy = decide(role, call.name);
    if (!policy.allowed) {
      return { content: errorText('policy_denied', policy.reason ?? 'Policy: denied'), isError: true, decision: 'denied' };
    }
    const def = getToolDef(call.name);
    if (!def) {
      return { content: errorText('policy_denied', `Policy: unknown tool "${call.name}"`), isError: true, decision: 'denied' };
    }
    const raw = call.input === undefined || call.input === null ? {} : call.input;
    const parsed = def.schema.safeParse(raw);
    if (!parsed.success) {
      const issues = parsed.error.issues;
      const first = issues[0];
      const field = first && first.path.length > 0 ? first.path.map(String).join('.') : undefined;
      const message = issues
        .slice(0, 3)
        .map((i) => (i.path.length > 0 ? `${i.path.map(String).join('.')}: ${i.message}` : i.message))
        .join('; ');
      return { content: errorText('invalid_input', `Invalid input for ${call.name}: ${message}`, field), isError: true, decision: 'invalid' };
    }
    if (TERMINAL_NAMES.includes(call.name)) {
      if (!soleCall) {
        return {
          content: errorText('invalid_input', `${call.name} must be the only call in its step. Read the results of your other calls first, then call ${call.name} alone.`),
          isError: true,
          decision: 'invalid',
        };
      }
      return { content: JSON.stringify({ status: 'accepted', tool: call.name }), isError: false, decision: 'allowed', submitted: { input: parsed.data } };
    }
    let outcome;
    try {
      outcome = await client.callTool(call.name, raw);
    } catch {
      return { content: errorText('internal', `Tool ${call.name} failed to run. Try again or use a different tool.`), isError: true, decision: 'allowed' };
    }
    let body: unknown;
    try {
      body = JSON.parse(outcome.text);
    } catch {
      body = null;
    }
    if (outcome.isError) {
      const code = (body as Partial<ToolErrorBody> | null)?.error?.code;
      const decision: Decision = code === 'policy_denied' ? 'denied' : code === 'invalid_input' ? 'invalid' : 'allowed';
      return { content: outcome.text, isError: true, decision };
    }
    for (const id of ledgerIds(call.name, body)) {
      if (!ledgerSet.has(id)) {
        ledgerSet.add(id);
        ledger.push(id);
      }
    }
    return { content: outcome.text, isError: false, decision: 'allowed' };
  }

  /** Awaits the driver but gives up at the deadline or when the caller aborts. */
  async function askDriver(req: StepRequest): Promise<StepResponse> {
    const controller = new AbortController();
    const onCallerAbort = (): void => controller.abort();
    input.signal?.addEventListener('abort', onCallerAbort, { once: true });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_, reject) => {
      const ms = Math.min(Math.max(0, input.deadlineMs - now()), 2_147_483_647);
      timer = setTimeout(() => {
        controller.abort();
        reject(new DeadlineError('deadline'));
      }, ms);
    });
    deadline.catch(() => undefined);
    const pending = driver.nextStep(req, controller.signal);
    pending.catch(() => undefined);
    try {
      return await Promise.race([pending, deadline]);
    } finally {
      clearTimeout(timer);
      input.signal?.removeEventListener('abort', onCallerAbort);
    }
  }

  for (;;) {
    if (input.signal?.aborted) return abort('driver_error', 'aborted by the caller');
    if (now() >= input.deadlineMs) return abort('time_limit', 'wall-clock deadline reached');
    if (steps >= maxSteps) return abort('step_limit', `step limit of ${maxSteps} reached`);
    if (driver.name === 'anthropic') {
      const used = usage.inputTokens + (usage.cacheReadTokens ?? 0) + (usage.cacheCreationTokens ?? 0);
      if (used >= limits.maxInputTokens) return abort('token_limit', `input token limit of ${limits.maxInputTokens} reached (${used} used)`);
    }

    const req: StepRequest = { role, phase, seq, system: input.system, transcript: [...transcript], tools };
    let response: StepResponse | undefined;
    for (let attempt = 0; ; attempt++) {
      try {
        response = await askDriver(req);
        break;
      } catch (e) {
        if (e instanceof DeadlineError) return abort('time_limit', 'wall-clock deadline reached while waiting for the model');
        if (input.signal?.aborted) return abort('driver_error', 'aborted by the caller');
        if (e instanceof DriverError) {
          if (e.kind === 'diverged_unrecoverable') return abort('diverged_unrecoverable', e.message);
          if (e.retryable && !NEVER_RETRY.has(e.kind) && attempt < limits.stepRetries) {
            if (now() >= input.deadlineMs) return abort('time_limit', 'wall-clock deadline reached');
            continue;
          }
          return abort('driver_error', `${e.kind}: ${e.message}`);
        }
        return abort('driver_error', `driver failed: ${e instanceof Error ? e.message : 'unknown error'}`);
      }
    }

    const step = response.step;
    const calls: ToolCall[] = Array.isArray(step?.toolCalls) ? step.toolCalls : [];
    const wellFormed =
      !!step &&
      typeof step.note === 'string' &&
      Array.isArray(step.toolCalls) &&
      calls.every((c) => c && typeof c.id === 'string' && c.id.length > 0 && typeof c.name === 'string') &&
      new Set(calls.map((c) => c.id)).size === calls.length;
    if (!wellFormed) return abort('driver_error', 'malformed: the step has no note, or its tool calls lack unique ids or names');

    transcript.push({ kind: 'assistant', step, ...(response.providerBlocks ? { providerBlocks: response.providerBlocks } : {}) });
    addUsage(usage, response.usage);
    const thisSeq = seq;
    seq += 1;
    steps += 1;
    const traceStep: TraceStep = { seq: thisSeq, role, phase, note: step.note, ...(step.text !== undefined ? { text: step.text } : {}), calls: [], usage: response.usage };

    if (calls.length === 0) {
      if (reporter?.afterDivergence(thisSeq)) traceStep.afterDivergence = true;
      trace.push(traceStep);
      if (nudged || steps >= maxSteps) return abort('no_submission', `the ${role} ended its turn without calling ${terminalTool}`);
      nudged = true;
      transcript.push({ kind: 'user', text: NUDGE_TEXT(terminalTool) });
      continue;
    }

    const issued = calls.filter((c) => !TERMINAL_NAMES.includes(c.name)).length;
    const overCap = toolCalls + issued > maxToolCalls;
    toolCalls += issued;

    const results: ToolResultMessage[] = [];
    const traceCalls: TraceCall[] = [];
    let submitted: { input: unknown } | undefined;
    for (const call of calls) {
      const r: CallResult = overCap
        ? { content: errorText('policy_denied', `Policy: tool-call limit of ${maxToolCalls} reached; this step was not executed`), isError: true, decision: 'denied' }
        : await runCall(call, calls.length === 1);
      if (!overCap) {
        if (r.decision === 'invalid') consecutiveInvalid += 1;
        else if (r.decision === 'allowed') consecutiveInvalid = 0;
      }
      if (r.submitted) submitted = r.submitted;
      results.push({ callId: call.id, name: call.name, content: r.content, isError: r.isError });
      traceCalls.push({
        id: call.id,
        name: call.name,
        input: call.input,
        decision: r.decision,
        isError: r.isError,
        resultChars: r.content.length,
        resultHash: hashResult(r.content),
      });
    }
    transcript.push({ kind: 'tool_results', results });

    const records: ToolResultRecord[] = traceCalls.map((c) => ({ callId: c.id, name: c.name, hash: c.resultHash, chars: c.resultChars, isError: c.isError }));
    let driverFault: string | undefined;
    try {
      driver.onToolResults?.(thisSeq, role, records);
    } catch (e) {
      driverFault = e instanceof Error ? e.message : 'unknown error';
    }
    if (reporter) {
      for (const c of traceCalls) if (reporter.isCallDiverged(thisSeq, c.id)) c.diverged = true;
      if (reporter.afterDivergence(thisSeq)) traceStep.afterDivergence = true;
    }
    traceStep.calls = traceCalls;
    trace.push(traceStep);

    if (driverFault !== undefined) return abort('driver_error', `driver failed after tool results: ${driverFault}`);
    if (submitted) return finish({ kind: 'submitted', input: submitted.input });
    if (overCap) return abort('tool_limit', `tool-call limit of ${maxToolCalls} reached`);
    if (consecutiveInvalid >= limits.maxConsecutiveInvalid) {
      return abort('invalid_input', `${consecutiveInvalid} consecutive invalid tool inputs`);
    }
  }
}

export type { ToolCall };

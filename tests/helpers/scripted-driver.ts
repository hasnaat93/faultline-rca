import type { Driver, DriverName, Role, Step, StepRequest, StepResponse, ToolCall, ToolResultRecord, Usage } from '@/agent/types';

/**
 * A `Driver` that returns an array of prepared entries, one per `nextStep` call (a retry consumes
 * the next entry). Test double only: its output is never saved as a recording.
 *
 * An entry is a `Step`, `{ step, usage? }`, `{ error }` (thrown instead of returning),
 * or `{ hang: true }` (never answers; rejects when the loop aborts the call).
 * Every request and every `onToolResults` call is stored as a deep copy, so a test can inspect
 * what the loop sent at each point, not the final state of a shared transcript.
 */
export type ScriptedEntry = Step | { step: Step; usage?: Usage; delayMs?: number } | { error: Error } | { hang: true };

export interface ScriptedDriver extends Driver {
  /** Deep copies of every `StepRequest`, in call order (retries included). */
  readonly requests: StepRequest[];
  /** Deep copies of every `onToolResults` call. */
  readonly toolResults: Array<{ seq: number; role: Role; results: ToolResultRecord[] }>;
  /** Number of `nextStep` calls. */
  readonly calls: number;
  /** Entries not consumed yet. */
  readonly remaining: number;
}

export const DEFAULT_USAGE: Usage = { inputTokens: 100, outputTokens: 10 };

export function call(id: string, name: string, input: unknown = {}): ToolCall {
  return { id, name, input };
}

export function step(note: string, toolCalls: ToolCall[] = [], text?: string): Step {
  return { note, toolCalls, ...(text !== undefined ? { text } : {}) };
}

export function createScriptedDriver(entries: ScriptedEntry[], opts: { name?: DriverName; usage?: Usage } = {}): ScriptedDriver {
  const queue = [...entries];
  const requests: StepRequest[] = [];
  const toolResults: ScriptedDriver['toolResults'] = [];
  let calls = 0;
  return {
    name: opts.name ?? 'replay',
    get requests() {
      return requests;
    },
    get toolResults() {
      return toolResults;
    },
    get calls() {
      return calls;
    },
    get remaining() {
      return queue.length;
    },
    async nextStep(req: StepRequest, signal?: AbortSignal): Promise<StepResponse> {
      calls += 1;
      requests.push(structuredClone(req));
      const entry = queue.shift();
      if (entry === undefined) throw new Error('scripted driver: script exhausted');
      if ('error' in entry) throw entry.error;
      if ('hang' in entry) {
        return new Promise<StepResponse>((_, reject) => {
          signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
        });
      }
      const wrapped = 'step' in entry;
      const delayMs = wrapped ? entry.delayMs : undefined;
      if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
      const stepValue = structuredClone(wrapped ? entry.step : entry);
      const usage = structuredClone((wrapped ? entry.usage : undefined) ?? opts.usage ?? DEFAULT_USAGE);
      return { step: stepValue, usage };
    },
    onToolResults(seq: number, role: Role, results: ToolResultRecord[]): void {
      toolResults.push({ seq, role, results: structuredClone(results) });
    },
  };
}

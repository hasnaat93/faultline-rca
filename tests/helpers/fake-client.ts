import { specsForRole } from '@/contract/registry';
import type { Role } from '@/contract/types';
import type { EvidenceCallOutcome, EvidenceClient } from '@/mcp/client';
import type { ToolSpecForModel } from '@/contract/registry';

/**
 * An `EvidenceClient` for tests: it never touches a store. `listTools` comes from `specsForRole`;
 * `callTool` comes from a scripted map (tool name to a result or a function) or one function.
 * It counts round trips (`callCount`) and keeps a log of every call (`log`). Test double only.
 */
export type FakeResult = EvidenceCallOutcome | Record<string, unknown>;
export type FakeHandler = (args: unknown, callIndex: number) => FakeResult | Promise<FakeResult>;
export type FakeScript = Record<string, FakeResult | FakeHandler> | ((name: string, args: unknown, callIndex: number) => FakeResult | Promise<FakeResult>);

export interface FakeClient extends EvidenceClient {
  /** Every call that reached `callTool`, in order. */
  readonly log: ReadonlyArray<{ name: string; args: unknown }>;
}

export function ok(body: unknown): EvidenceCallOutcome {
  return { isError: false, text: JSON.stringify(body) };
}

export function err(code: 'invalid_input' | 'policy_denied' | 'not_found' | 'internal', message: string, field?: string): EvidenceCallOutcome {
  return { isError: true, text: JSON.stringify({ error: { code, message, ...(field ? { field } : {}) } }) };
}

function toOutcome(r: FakeResult): EvidenceCallOutcome {
  if (typeof (r as EvidenceCallOutcome).isError === 'boolean' && typeof (r as EvidenceCallOutcome).text === 'string') return r as EvidenceCallOutcome;
  return ok(r);
}

export function createFakeClient(script: FakeScript = {}, opts: { role?: Role } = {}): FakeClient {
  const log: Array<{ name: string; args: unknown }> = [];
  let count = 0;
  let closed = false;
  return {
    get log() {
      return log;
    },
    get callCount() {
      return count;
    },
    async listTools(): Promise<ToolSpecForModel[]> {
      return specsForRole(opts.role ?? 'orchestrator');
    },
    async callTool(name: string, args: unknown): Promise<EvidenceCallOutcome> {
      const index = count;
      count += 1;
      log.push({ name, args: structuredClone(args) });
      if (closed) throw new Error('fake client is closed');
      let entry: FakeResult | FakeHandler | undefined;
      if (typeof script === 'function') return toOutcome(await script(name, args, index));
      entry = script[name];
      if (entry === undefined) return err('not_found', `fake client: no script for ${name}`);
      return toOutcome(typeof entry === 'function' ? await entry(args, index) : entry);
    },
    async close(): Promise<void> {
      closed = true;
    },
  };
}

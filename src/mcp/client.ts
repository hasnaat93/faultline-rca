import { notImplemented } from '../util/stable';
import type { Store } from '../data/store';
import type { ToolSpecForModel } from '../contract/registry';

/** What the loop sees of the evidence tools. Over MCP, in process. */
export interface EvidenceCallOutcome {
  isError: boolean;
  /** The tool body as JSON text (`JSON.stringify(body)`), or the error body. */
  text: string;
}

export interface EvidenceClient {
  listTools(): Promise<ToolSpecForModel[]>;
  callTool(name: string, args: unknown): Promise<EvidenceCallOutcome>;
  /** Number of `callTool` round trips made through the transport (the AC7 call counter). */
  readonly callCount: number;
  close(): Promise<void>;
}

/** A real MCP `Client` with `StreamableHTTPClientTransport({ fetch })` against the real handler, in process. */
export function connectInProcess(_store: Store, _opts?: { caller?: 'orchestrator' | 'reviewer' | 'public' }): Promise<EvidenceClient> {
  return notImplemented('connectInProcess');
}

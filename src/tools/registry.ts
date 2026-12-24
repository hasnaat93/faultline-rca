import { notImplemented } from '../util/stable';
import type { EvidenceToolName } from '../contract/registry';
import type { Caller, ToolOutcome, ToolResult } from '../contract/types';
import type { Store } from '../data/store';
import type { ToolContext } from './types';
import { listSources } from './list-sources';
import { searchLogs } from './search-logs';
import { getLogContext } from './log-context';
import { getMetric } from './get-metric';
import { listChanges } from './list-changes';
import { queryRows } from './query-rows';
import { searchDocs } from './search-docs';
import { getEvidence } from './get-evidence';
import { checkClaimTool } from './check-claim';

/**
 * Server side only: handlers for the nine evidence tools. Names, schemas, descriptions, classes
 * and role allowlists are in `src/contract/` (the model-facing layer the agent may import).
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const HANDLERS: Record<EvidenceToolName, (input: any, ctx: ToolContext) => ToolResult> = {
  list_sources: listSources,
  search_logs: searchLogs,
  get_log_context: getLogContext,
  get_metric: getMetric,
  list_changes: listChanges,
  query_rows: queryRows,
  search_docs: searchDocs,
  get_evidence: getEvidence,
  check_claim: checkClaimTool,
};

/** Builds a tool context: store, caller and the (cached) injection-scan taint set. */
export function makeToolContext(_store: Store, _caller: Caller): ToolContext {
  return notImplemented('makeToolContext');
}

/**
 * Runs one evidence tool with the full guard chain and never throws: `decide(caller, name)`,
 * strict schema parse (field-level message), `checkInputPolicy`, the handler, a final check
 * that the serialised result is at most 6,000 characters, a generic message for unexpected
 * errors. Used by the MCP server, `/api/tool/[name]` and tests.
 */
export function executeTool(_name: string, _rawInput: unknown, _ctx: ToolContext): ToolOutcome {
  return notImplemented('executeTool');
}

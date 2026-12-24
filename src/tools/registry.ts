import type { ZodIssue } from 'zod';
import { EVIDENCE_TOOL_NAMES, ROLE_TOOLS, getToolDef, type EvidenceToolName } from '../contract/registry';
import { decide } from '../contract/policy';
import { LIMITS } from '../contract/schemas';
import type { Caller, ToolErrorBody, ToolErrorCode, ToolOutcome, ToolResult } from '../contract/types';
import type { Store } from '../data/store';
import { getTaint } from './injection-scan';
import { checkInputPolicy } from './policy';
import { deniedInputField } from './query-rows';
import { ToolInputError, type ToolContext } from './types';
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
export function makeToolContext(store: Store, caller: Caller): ToolContext {
  return { store, caller, taint: getTaint(store) };
}

const MAX_MESSAGE_CHARS = 300;
const MAX_ECHO_CHARS = 40;
const MAX_FIELD_CHARS = 60;

/** A user supplied word echoed in a message: control characters removed, cut to 40 characters. */
function echo(s: string): string {
  const clean = s.replace(/[\u0000-\u001f\u007f]/g, ' ');
  return JSON.stringify(clean.length > MAX_ECHO_CHARS ? `${clean.slice(0, MAX_ECHO_CHARS)}...` : clean);
}

function short(s: string): string {
  const clean = s.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
  return clean.length > MAX_MESSAGE_CHARS ? `${clean.slice(0, MAX_MESSAGE_CHARS)}...` : clean;
}

function errorBody(code: ToolErrorCode, message: string, field?: string): ToolErrorBody {
  const error: ToolErrorBody['error'] = { code, message: short(message) };
  if (field !== undefined) error.field = short(field).slice(0, MAX_FIELD_CHARS);
  return { error };
}

/** `where[0].column`: object keys joined by dots, array indexes in brackets. */
function fieldOf(path: ReadonlyArray<PropertyKey>): string | undefined {
  let out = '';
  for (const p of path) out += typeof p === 'number' ? `[${p}]` : out ? `.${String(p)}` : String(p);
  return out === '' ? undefined : out;
}

/** The first Zod issue as a field-level error: the path is the field, unknown keys are named. */
function zodError(issues: readonly ZodIssue[]): ToolErrorBody {
  const issue = issues[0];
  if (!issue) return errorBody('invalid_input', 'Invalid input');
  if (issue.code === 'unrecognized_keys') {
    const key = String(issue.keys[0] ?? '');
    const field = fieldOf([...issue.path, key]);
    return errorBody('invalid_input', `${field === undefined ? '' : `${short(field).slice(0, MAX_FIELD_CHARS)}: `}Unknown property ${echo(key)}`, field);
  }
  const field = fieldOf(issue.path);
  return errorBody('invalid_input', `${field === undefined ? '' : `${field}: `}${issue.message}`, field);
}

function outcome(body: ToolResult | ToolErrorBody, isError: boolean): ToolOutcome {
  return { isError, body, text: JSON.stringify(body) };
}

function failure(code: ToolErrorCode, message: string, field?: string): ToolOutcome {
  return outcome(errorBody(code, message, field), true);
}

/**
 * Runs one evidence tool with the full guard chain and never throws: `decide(caller, name)`,
 * strict schema parse (field-level message), `checkInputPolicy`, the handler, a final check
 * that the serialised result is at most 6,000 characters, a generic message for unexpected
 * errors. Used by the MCP server, `/api/tool/[name]` and tests.
 */
export function executeTool(name: string, rawInput: unknown, ctx: ToolContext): ToolOutcome {
  try {
    if (typeof name !== 'string' || !Object.hasOwn(ROLE_TOOLS, ctx.caller)) {
      return failure('policy_denied', 'Policy: unknown tool or caller');
    }
    const decision = decide(ctx.caller, name);
    if (!decision.allowed) return failure('policy_denied', decision.reason ?? 'Policy: not allowed');
    // Terminal tools (submit_rca, submit_review) are run by the loop itself, never here.
    if (!(EVIDENCE_TOOL_NAMES as readonly string[]).includes(name)) {
      return failure('policy_denied', `Policy: tool "${name}" is not an evidence tool`);
    }
    const def = getToolDef(name);
    if (!def) return failure('internal', 'Internal error');

    // A tool with no arguments may be called without an argument object.
    const parsed = def.schema.safeParse(rawInput === undefined ? {} : rawInput);
    if (!parsed.success) return outcome(zodError(parsed.error.issues), true);

    const denial = checkInputPolicy(name, parsed.data);
    if (denial) return failure('policy_denied', denial.reason ?? 'Policy: not allowed', deniedInputField(parsed.data));

    const handler = HANDLERS[name as EvidenceToolName];
    let result: ToolResult;
    try {
      result = handler(parsed.data, ctx);
    } catch (e) {
      if (e instanceof ToolInputError) {
        const named = e.field !== undefined && e.code !== 'policy_denied' && !e.message.startsWith(e.field);
        return failure(e.code, named ? `${e.field}: ${e.message}` : e.message, e.field);
      }
      return failure('internal', 'Internal error');
    }

    const ok = outcome(result, false);
    if (ok.text.length > LIMITS.OUTPUT_CAP_CHARS) {
      return failure('internal', 'Internal error: the result was larger than the output cap');
    }
    return ok;
  } catch {
    // Nothing above should throw; this is the last guard, and it says nothing about the cause.
    return failure('internal', 'Internal error');
  }
}

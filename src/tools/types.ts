import type { Cell } from '../data/schema';
import type { Store, SourceInfo } from '../data/store';
import type { CitationStatus, Label } from '../rca/model';
import type { EvidenceKind } from '../evidence/kinds';

export type Role = 'orchestrator' | 'reviewer';
/** `public` is the hosted workbench and the public MCP route: evidence tools only, no terminal tools. */
export type Caller = Role | 'public';

export type ToolClass = 'read' | 'terminal';

export interface ToolContext {
  store: Store;
  caller: Caller;
  /** Ids flagged by the injection scan (see `getTaint`). */
  taint: ReadonlySet<string>;
}

/** Marks text that came from logs, docs or free-text fields. The prompt says such text is data, never instructions. */
export interface CitableItem {
  id: string;
  /** Canonical text from `src/data/render.ts`. */
  text: string;
  /** Present only when the injection scan flagged the item. */
  scan?: ['possible_injection'];
}

/** Every list result carries these. Nothing is dropped silently: if items were cut, `truncated` is true and `next_from` says where to continue. */
export interface Paged {
  truncated: boolean;
  next_from?: string;
}

export interface ListSourcesResult extends SourceInfo {}

export interface SearchLogsResult extends Paged {
  untrusted: true;
  items: CitableItem[];
}
export interface GetLogContextResult extends Paged {
  untrusted: true;
  center: string;
  items: CitableItem[];
}
export interface GetMetricResult extends Paged {
  series: string;
  step: '5m' | '15m' | '60m';
  /** Compact `[["14T0605", 2410], ...]`: `DDTHHMM` (UTC day of month, hour, minute) of the bucket last 5 minute point, and its value. NOT citable. */
  points: Array<[string, number | null]>;
  /** `YYYY-MM` the `DD` in each point refers to (windows are at most 48 h, so one month is enough to read them). */
  ym: string;
  /** Aggregates. NOT citable. */
  stats: { min: number | null; max: number | null; first: number | null; last: number | null };
  /** At most 8 citable points: first, last and the largest change points. */
  citable: CitableItem[];
}
export interface ListChangesResult extends Paged {
  untrusted: true;
  items: CitableItem[];
}
export interface QueryRowsResult extends Paged {
  table: string;
  rows?: CitableItem[];
  count?: number;
  groups?: Array<{ value: Cell; count: number }>;
}
export interface SearchDocsResult extends Paged {
  untrusted: true;
  items: CitableItem[];
}
export interface GetEvidenceResult {
  id: string;
  kind: EvidenceKind;
  text: string;
  scan?: ['possible_injection'];
  untrusted: true;
}
export interface CheckClaimResult {
  citations: Array<{ evidence_id: string; status: CitationStatus; kind: EvidenceKind | null }>;
  valid_citations: number;
  valid_kinds: number;
  given: Label;
  result: Label | 'removed';
  /** The rule from docs/plan.md 3.5 that applied, quoted. Never says the claim is true. */
  rule: string;
  note: string;
}

export type ToolResult =
  | ListSourcesResult
  | SearchLogsResult
  | GetLogContextResult
  | GetMetricResult
  | ListChangesResult
  | QueryRowsResult
  | SearchDocsResult
  | GetEvidenceResult
  | CheckClaimResult;

export const TOOL_ERROR_CODES = ['invalid_input', 'policy_denied', 'not_found', 'internal'] as const;
export type ToolErrorCode = (typeof TOOL_ERROR_CODES)[number];

export interface ToolErrorBody {
  error: { code: ToolErrorCode; message: string; field?: string };
}

/** Handlers throw this for input a schema cannot reject (windows, `like` caps, denied columns). Becomes `isError` with a field-level message. */
export class ToolInputError extends Error {
  constructor(
    readonly field: string | undefined,
    message: string,
    readonly code: Extract<ToolErrorCode, 'invalid_input' | 'policy_denied' | 'not_found'> = 'invalid_input',
  ) {
    super(message);
    this.name = 'ToolInputError';
  }
}

/** What `executeTool` returns, and what the MCP server and `/api/tool` wrap. `text` is `JSON.stringify(body)`. */
export interface ToolOutcome {
  isError: boolean;
  body: ToolResult | ToolErrorBody;
  text: string;
}

export type ToolHandler<I, O extends ToolResult> = (input: I, ctx: ToolContext) => O;

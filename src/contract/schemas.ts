import { z } from 'zod';
import { tsSchema } from '../util/time';
import { LOG_LEVELS, SERIES, SERVICES, TABLE_NAMES, DOC_KINDS } from '../data/schema';
import { LABELS } from '../rca/model';

/**
 * Input schemas of the evidence tools (docs/plan.md 3.6). Frozen at the end of the tools slice.
 * All are `.strict()`: unknown properties are rejected. Window, row and output limits that
 * cannot be written in the schema (for example `to - from <= 6h`) live in `LIMITS` and are
 * enforced by the tool handlers with a field-level message.
 */

/** Numbers the handlers enforce. One place, so tests and prompts can quote them. */
export const LIMITS = {
  OUTPUT_CAP_CHARS: 6000,
  search_logs: { maxWindowMs: 6 * 3600_000, limitMax: 20, limitDefault: 15, containsMin: 2, containsMax: 80 },
  get_log_context: { maxSide: 8, defaultSide: 3 },
  get_metric: { maxBuckets: 48, maxCitable: 8 },
  list_changes: { maxWindowMs: 48 * 3600_000, limitMax: 20 },
  query_rows: { maxWhere: 5, limitMax: 15, limitDefault: 10, offsetMax: 500, likeMax: 40, likeWildcardsMax: 3, columnsMax: 12 },
  search_docs: { limitMax: 5, limitDefault: 3, paragraphChars: 600 },
  check_claim: { maxCitations: 8 },
} as const;

export const ServiceEnum = z.enum(SERVICES);
export const LogLevelEnum = z.enum(LOG_LEVELS);

export const ListSourcesInput = z.object({}).strict();

export const SearchLogsInput = z
  .object({
    service: ServiceEnum.optional(),
    level_min: LogLevelEnum.default('INFO'),
    contains: z.string().min(2).max(80).optional(),
    from: tsSchema,
    to: tsSchema,
    limit: z.number().int().min(1).max(20).default(15),
    order: z.enum(['asc', 'desc']).default('asc'),
  })
  .strict();

export const GetLogContextInput = z
  .object({
    id: z.string().regex(/^LOG-\d{6}$/, 'log ids look like LOG-000412'),
    before: z.number().int().min(0).max(8).default(3),
    after: z.number().int().min(0).max(8).default(3),
    same_service: z.boolean().default(true),
  })
  .strict();

export const GetMetricInput = z
  .object({
    series: z.enum(SERIES),
    from: tsSchema,
    to: tsSchema,
    step: z.enum(['5m', '15m', '60m']).default('5m'),
  })
  .strict();

export const ListChangesInput = z
  .object({
    from: tsSchema,
    to: tsSchema,
    service: ServiceEnum.optional(),
    kind: z.enum(['deploy', 'config']).optional(),
    limit: z.number().int().min(1).max(20).default(20),
  })
  .strict();

export const WhereOps = ['=', '!=', '<', '<=', '>', '>=', 'like', 'is_null', 'not_null'] as const;
export const WhereClause = z
  .object({
    column: z.string().min(1).max(40),
    op: z.enum(WhereOps),
    value: z.union([z.string().max(200), z.number()]).optional(),
  })
  .strict();

/**
 * Column names are plain strings here: which names are valid depends on the table, and the
 * query builder rejects unknown and denied columns with a field-level message such as
 * "Policy: column drivers.contact_ref is not queryable".
 */
export const QueryRowsInput = z
  .object({
    table: z.enum(TABLE_NAMES),
    columns: z.array(z.string().min(1).max(40)).min(1).max(12),
    where: z.array(WhereClause).max(5).optional(),
    order_by: z.object({ column: z.string().min(1).max(40), dir: z.enum(['asc', 'desc']).default('asc') }).strict().optional(),
    limit: z.number().int().min(1).max(15).default(10),
    offset: z.number().int().min(0).max(500).default(0),
    count_only: z.boolean().optional(),
    group_count_by: z.string().min(1).max(40).optional(),
  })
  .strict();

export const SearchDocsInput = z
  .object({
    query: z.string().min(2).max(100),
    kind: z.enum(DOC_KINDS).optional(),
    limit: z.number().int().min(1).max(5).default(3),
  })
  .strict();

export const GetEvidenceInput = z.object({ id: z.string().min(1).max(80) }).strict();

export const CheckClaimInput = z
  .object({
    label: z.enum(LABELS),
    citations: z
      .array(z.object({ evidence_id: z.string().min(1).max(80), quote: z.string().min(1).max(1000) }).strict())
      .max(8),
  })
  .strict();

export type ListSourcesArgs = z.infer<typeof ListSourcesInput>;
export type SearchLogsArgs = z.infer<typeof SearchLogsInput>;
export type GetLogContextArgs = z.infer<typeof GetLogContextInput>;
export type GetMetricArgs = z.infer<typeof GetMetricInput>;
export type ListChangesArgs = z.infer<typeof ListChangesInput>;
export type QueryRowsArgs = z.infer<typeof QueryRowsInput>;
export type SearchDocsArgs = z.infer<typeof SearchDocsInput>;
export type GetEvidenceArgs = z.infer<typeof GetEvidenceInput>;
export type CheckClaimArgs = z.infer<typeof CheckClaimInput>;

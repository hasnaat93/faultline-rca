import type { PolicyDecision } from '../contract/policy';
import { TABLES, TABLE_NAMES, type TableName } from '../data/schema';
import { deniedColumnMessage } from './query-builder';

/**
 * Server-side input policy that a schema cannot express: a denied column anywhere in a
 * `query_rows` input (`columns`, `where[].column`, `order_by.column`, `group_count_by`) is
 * refused with "Policy: column drivers.contact_ref is not queryable". Returns a denial or null.
 * Role and tool allowlists are `decide()` in `src/contract/policy.ts`.
 *
 * Runs on the raw, possibly unvalidated input, so it never throws. Names are compared after
 * trimming, lower-casing and dropping a `table.` prefix, so `DRIVERS.Contact_Ref` is denied here
 * with the clear message rather than being left to the builder's "unknown column". If `table` is
 * missing or not a table, the denied columns of every table are checked.
 */
export function checkInputPolicy(toolName: string, input: unknown): PolicyDecision | null {
  if (toolName !== 'query_rows') return null;
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return null;
  const q = input as Record<string, unknown>;

  const tables: TableName[] =
    typeof q.table === 'string' && (TABLE_NAMES as readonly string[]).includes(q.table)
      ? [q.table as TableName]
      : [...TABLE_NAMES];

  const names: unknown[] = [];
  if (Array.isArray(q.columns)) names.push(...q.columns);
  if (Array.isArray(q.where)) {
    for (const w of q.where) if (typeof w === 'object' && w !== null) names.push((w as Record<string, unknown>).column);
  }
  if (typeof q.order_by === 'object' && q.order_by !== null) names.push((q.order_by as Record<string, unknown>).column);
  names.push(q.group_count_by);

  for (const n of names) {
    if (typeof n !== 'string') continue;
    const bare = n.trim().toLowerCase().replace(/^[a-z_]+\./, '');
    for (const t of tables) {
      if (TABLES[t].denied.includes(bare)) return { allowed: false, reason: deniedColumnMessage(t, bare) };
    }
  }
  return null;
}

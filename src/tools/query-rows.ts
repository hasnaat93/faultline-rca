import { LIMITS, type QueryRowsArgs } from '../contract/schemas';
import type { Cell, Row } from '../data/schema';
import { TABLES, type TableName } from '../data/schema';
import { rowId } from '../evidence/ids';
import { renderRow } from '../data/render';
import type { QueryRowsResult } from '../contract/types';
import { capItems } from './cap';
import { citable } from './citable';
import { checkInputPolicy } from './policy';
import { compileQuery } from './query-builder';
import { ToolInputError, type ToolContext } from './types';

const L = LIMITS.query_rows;

/** Shown with every result: rows are read from the live tables, not as of the incident. */
const CURRENT_STATE_NOTE = 'Rows show CURRENT state, which may differ from the incident time. zone_audit has the history.';

/**
 * The field of `input` that names a denied column, for the field-level error. Uses
 * `checkInputPolicy` itself on one position at a time, so there is one definition of "denied".
 */
export function deniedInputField(input: unknown): string | undefined {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return undefined;
  const q = input as Record<string, unknown>;
  const denies = (column: unknown): boolean =>
    checkInputPolicy('query_rows', { table: q.table, columns: [column] }) !== null;
  if (Array.isArray(q.columns)) {
    for (let i = 0; i < q.columns.length; i++) if (denies(q.columns[i])) return `columns[${i}]`;
  }
  if (Array.isArray(q.where)) {
    for (let i = 0; i < q.where.length; i++) {
      const w = q.where[i];
      if (typeof w === 'object' && w !== null && denies((w as Record<string, unknown>).column)) return `where[${i}].column`;
    }
  }
  if (typeof q.order_by === 'object' && q.order_by !== null && denies((q.order_by as Record<string, unknown>).column)) {
    return 'order_by.column';
  }
  if (denies(q.group_count_by)) return 'group_count_by';
  return undefined;
}

/** `ToolInputError` for a policy denial, naming the field when it can be found. */
export function policyError(reason: string | undefined, input: unknown): ToolInputError {
  return new ToolInputError(deniedInputField(input), reason ?? 'Policy: not allowed', 'policy_denied');
}

/** Handler for query_rows (docs/plan.md 3.6). */
export function queryRows(input: QueryRowsArgs, ctx: ToolContext): QueryRowsResult {
  const denial = checkInputPolicy('query_rows', input);
  if (denial) throw policyError(denial.reason, input);
  const compiled = compileQuery(input);
  const table = input.table;

  if (compiled.mode === 'count') {
    const [row] = ctx.store.execRows(compiled.sql, compiled.params);
    const out: QueryRowsResult = { table, count: Number(row?.count ?? 0), truncated: false, note: CURRENT_STATE_NOTE };
    return out;
  }

  if (compiled.mode === 'group') {
    // The builder asks for the top 15 groups (its last parameter). Ask for one more, so a 16th
    // group is seen and reported instead of being dropped silently.
    const params = [...compiled.params];
    const last = params.length - 1;
    const probe = params[last] === L.limitMax;
    if (probe) params[last] = L.limitMax + 1;
    const all = ctx.store.execRows(compiled.sql, params);
    const more = all.length > L.limitMax;
    const groups = all.slice(0, L.limitMax).map((r) => ({ value: r.value as Cell, count: Number(r.count) }));
    const out: QueryRowsResult = {
      table,
      groups,
      truncated: more,
      note: more ? `${CURRENT_STATE_NOTE} Only the ${L.limitMax} largest groups are shown; narrow with where.` : CURRENT_STATE_NOTE,
    };
    return out;
  }

  const rows = ctx.store.execRows(compiled.sql, compiled.params);
  const def = TABLES[table as TableName];
  const offset = input.offset ?? 0;
  const limit = input.limit ?? L.limitDefault;
  const items = rows.map((r) => {
    const id = rowId(table, String(r[def.pk]));
    // One canonical text per id: the whole row (denied columns stripped), the same text
    // `get_evidence` returns, so a quote taken from here is always found by the checker.
    const text = ctx.store.getEvidence(id)?.text ?? renderRow(table as TableName, r as Row);
    return citable(id, text, ctx.taint);
  });

  // Are there rows after this page? Only worth a second query when the page is full.
  let more = false;
  if (rows.length === limit) {
    const c = compileQuery({ ...input, count_only: true, group_count_by: undefined, order_by: undefined, offset: 0 });
    const total = ctx.store.execRows(c.sql, c.params);
    more = offset + rows.length < Number(total[0]?.count ?? 0);
  }

  const nextOffset = (kept: number): string | undefined => {
    const n = offset + kept;
    return n <= L.offsetMax ? String(n) : undefined;
  };
  const build = (kept: Array<{ id: string; text: string }>): QueryRowsResult => {
    const hasMore = more || kept.length < items.length;
    const next = hasMore ? nextOffset(kept.length) : undefined;
    const out: QueryRowsResult = {
      table,
      rows: kept,
      truncated: hasMore,
      note:
        hasMore && next === undefined
          ? `${CURRENT_STATE_NOTE} More rows exist past offset ${L.offsetMax}, which cannot be reached: narrow with where.`
          : CURRENT_STATE_NOTE,
    };
    if (next !== undefined) out.next_from = next;
    return out;
  };
  const capped = capItems<(typeof items)[number], QueryRowsResult>(build, items, (_lastKept, firstDropped) => {
    return String(offset + items.findIndex((i) => i.id === firstDropped.id));
  });
  // capItems writes its own cursor; an offset past the maximum cannot be used, so drop it (the note says why).
  if (capped.next_from !== undefined && Number(capped.next_from) > L.offsetMax) {
    delete capped.next_from;
    capped.note = `${CURRENT_STATE_NOTE} More rows exist past offset ${L.offsetMax}, which cannot be reached: narrow with where.`;
  } else if (capped.truncated && capped.rows?.length === 0 && items.length > 0) {
    // Not even the first row fits in the cap: a cursor would point at the same offset and loop.
    delete capped.next_from;
    capped.note = `${CURRENT_STATE_NOTE} The next row is larger than the output cap, so it is not shown: use get_evidence on its id or narrow with where.`;
  }
  return capped;
}

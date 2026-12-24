import { notImplemented } from '../util/stable';
import type { QueryRowsArgs } from '../contract/schemas';

/**
 * Compiles a `query_rows` input into SQL plus bound parameters. One table, no joins or
 * subqueries. Table and column names come only from enums (`TABLES`), values only as bound
 * parameters. Throws `ToolInputError` with a field-level message for anything it cannot express:
 * unknown or denied columns ("Policy: column drivers.contact_ref is not queryable"), `like` values
 * over 40 characters or with more than 3 wildcards, and so on. The primary key is always selected.
 */
export interface CompiledQuery {
  sql: string;
  params: Array<string | number | null>;
  /** Columns in the result, primary key first. */
  columns: string[];
  mode: 'rows' | 'count' | 'group';
}

export function compileQuery(_input: QueryRowsArgs): CompiledQuery {
  return notImplemented('compileQuery');
}

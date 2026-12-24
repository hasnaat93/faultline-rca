import { notImplemented } from '../util/stable';
import type { QueryRowsArgs } from './schemas';
import type { QueryRowsResult, ToolContext } from './types';

/** Handler for query_rows. Work order fills this in; see docs/plan.md 3.6. */
export function queryRows(_input: QueryRowsArgs, _ctx: ToolContext): QueryRowsResult {
  return notImplemented('query_rows');
}

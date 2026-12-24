import { notImplemented } from '../util/stable';
import type { SearchLogsArgs } from './schemas';
import type { SearchLogsResult, ToolContext } from './types';

/** Handler for search_logs. Work order fills this in; see docs/plan.md 3.6. */
export function searchLogs(_input: SearchLogsArgs, _ctx: ToolContext): SearchLogsResult {
  return notImplemented('search_logs');
}

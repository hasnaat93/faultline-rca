import { notImplemented } from '../util/stable';
import type { SearchLogsArgs } from '../contract/schemas';
import type { SearchLogsResult } from '../contract/types';
import type { ToolContext } from './types';

/** Handler for search_logs. Work order fills this in; see docs/plan.md 3.6. */
export function searchLogs(_input: SearchLogsArgs, _ctx: ToolContext): SearchLogsResult {
  return notImplemented('search_logs');
}

import { LIMITS } from '../contract/schemas';
import type { SearchLogsArgs } from '../contract/schemas';
import type { SearchLogsResult } from '../contract/types';
import { citable } from './citable';
import { pageByTs, parseWindow } from './paging';
import type { ToolContext } from './types';

/** Handler for search_logs (docs/plan.md 3.6). Ascending: continue with `from = next_from`. Descending: continue with `to = next_from`. */
export function searchLogs(input: SearchLogsArgs, ctx: ToolContext): SearchLogsResult {
  parseWindow(input.from, input.to, LIMITS.search_logs.maxWindowMs, '6 h');
  const found = ctx.store.searchLogs({
    from: input.from,
    to: input.to,
    service: input.service,
    levelMin: input.level_min,
    contains: input.contains,
    limit: LIMITS.search_logs.limitMax,
    order: input.order,
  });
  return pageByTs(found, input.limit, LIMITS.search_logs.limitMax, input.order, (kept): SearchLogsResult => ({
    untrusted: true,
    items: kept.map((l) => citable(l.id, l.text, ctx.taint)),
    truncated: false,
  }));
}

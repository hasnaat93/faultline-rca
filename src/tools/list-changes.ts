import { LIMITS } from '../contract/schemas';
import type { ListChangesArgs } from '../contract/schemas';
import type { ListChangesResult } from '../contract/types';
import { citable } from './citable';
import { pageByTs, parseWindow } from './paging';
import type { ToolContext } from './types';

/**
 * Handler for list_changes (docs/plan.md 3.6): deploys and config changes merged by ts then id,
 * at most `limit` (20) per call. If more exist, or the cap drops items, `next_from` is the ts to
 * continue from (`from = next_from`).
 */
export function listChanges(input: ListChangesArgs, ctx: ToolContext): ListChangesResult {
  parseWindow(input.from, input.to, LIMITS.list_changes.maxWindowMs, '48 h');
  const found = ctx.store.listChanges({
    from: input.from,
    to: input.to,
    service: input.service,
    kind: input.kind,
    limit: LIMITS.list_changes.limitMax,
  });
  return pageByTs(found, input.limit, LIMITS.list_changes.limitMax, 'asc', (kept): ListChangesResult => ({
    untrusted: true,
    items: kept.map((c) => citable(c.id, c.text, ctx.taint)),
    truncated: false,
  }));
}

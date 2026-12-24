import type { ListSourcesArgs } from '../contract/schemas';
import type { ListSourcesResult } from '../contract/types';
import type { ToolContext } from './types';

/** Handler for list_sources (docs/plan.md 3.6): what evidence exists. Denied columns are not listed. */
export function listSources(_input: ListSourcesArgs, ctx: ToolContext): ListSourcesResult {
  return ctx.store.info();
}

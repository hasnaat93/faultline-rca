import { notImplemented } from '../util/stable';
import type { ListSourcesArgs } from '../contract/schemas';
import type { ListSourcesResult } from '../contract/types';
import type { ToolContext } from './types';

/** Handler for list_sources. Work order fills this in; see docs/plan.md 3.6. */
export function listSources(_input: ListSourcesArgs, _ctx: ToolContext): ListSourcesResult {
  return notImplemented('list_sources');
}

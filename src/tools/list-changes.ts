import { notImplemented } from '../util/stable';
import type { ListChangesArgs } from '../contract/schemas';
import type { ListChangesResult } from '../contract/types';
import type { ToolContext } from './types';

/** Handler for list_changes. Work order fills this in; see docs/plan.md 3.6. */
export function listChanges(_input: ListChangesArgs, _ctx: ToolContext): ListChangesResult {
  return notImplemented('list_changes');
}

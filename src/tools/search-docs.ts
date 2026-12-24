import { notImplemented } from '../util/stable';
import type { SearchDocsArgs } from '../contract/schemas';
import type { SearchDocsResult } from '../contract/types';
import type { ToolContext } from './types';

/** Handler for search_docs. Work order fills this in; see docs/plan.md 3.6. */
export function searchDocs(_input: SearchDocsArgs, _ctx: ToolContext): SearchDocsResult {
  return notImplemented('search_docs');
}

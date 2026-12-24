import { notImplemented } from '../util/stable';
import type { GetLogContextArgs } from '../contract/schemas';
import type { GetLogContextResult } from '../contract/types';
import type { ToolContext } from './types';

/** Handler for get_log_context. Work order fills this in; see docs/plan.md 3.6. */
export function getLogContext(_input: GetLogContextArgs, _ctx: ToolContext): GetLogContextResult {
  return notImplemented('get_log_context');
}

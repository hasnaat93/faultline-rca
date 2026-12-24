import type { GetLogContextArgs } from '../contract/schemas';
import type { GetLogContextResult } from '../contract/types';
import { capItems } from './cap';
import { citable } from './citable';
import { ToolInputError } from './types';
import type { ToolContext } from './types';

/**
 * Handler for get_log_context (docs/plan.md 3.6): the line, `before` lines before it and `after`
 * lines after it, in id order, from all services or only the line's own. At most 17 lines. If the
 * cap drops lines, `next_from` is the id of the first line left out: call again with that id and
 * `before: 0` to continue.
 */
export function getLogContext(input: GetLogContextArgs, ctx: ToolContext): GetLogContextResult {
  const lines = ctx.store.getLogContext(input.id, input.before, input.after, input.same_service);
  if (lines === null) {
    throw new ToolInputError('id', `no log line with id ${input.id}`, 'not_found');
  }
  return capItems(
    (kept: Array<{ id: string; text: string }>): GetLogContextResult => ({
      untrusted: true,
      center: input.id,
      items: kept.map((l) => citable(l.id, l.text, ctx.taint)),
      truncated: false,
    }),
    lines,
    (_kept, dropped) => dropped.id,
  );
}

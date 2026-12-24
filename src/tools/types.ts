import type { Store } from '../data/store';
import type { Caller, ToolErrorCode, ToolResult } from '../contract/types';

export interface ToolContext {
  store: Store;
  caller: Caller;
  /** Ids flagged by the injection scan (see `getTaint`). */
  taint: ReadonlySet<string>;
}

/** Handlers throw this for input a schema cannot reject (windows, `like` caps, denied columns). Becomes `isError` with a field-level message. */
export class ToolInputError extends Error {
  constructor(
    readonly field: string | undefined,
    message: string,
    readonly code: Extract<ToolErrorCode, 'invalid_input' | 'policy_denied' | 'not_found'> = 'invalid_input',
  ) {
    super(message);
    this.name = 'ToolInputError';
  }
}

export type ToolHandler<I, O extends ToolResult> = (input: I, ctx: ToolContext) => O;

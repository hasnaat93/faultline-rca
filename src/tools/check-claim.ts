import { notImplemented } from '../util/stable';
import type { CheckClaimArgs } from './schemas';
import type { CheckClaimResult, ToolContext } from './types';

/** Handler for check_claim (pure; does not know the ledger; built on rca/checker.ts). Work order fills this in; see docs/plan.md 3.6. */
export function checkClaimTool(_input: CheckClaimArgs, _ctx: ToolContext): CheckClaimResult {
  return notImplemented('check_claim');
}

import { notImplemented } from '../util/stable';
import type { GetEvidenceArgs } from '../contract/schemas';
import type { GetEvidenceResult } from '../contract/types';
import type { ToolContext } from './types';

/** Handler for get_evidence. Work order fills this in; see docs/plan.md 3.6. */
export function getEvidence(_input: GetEvidenceArgs, _ctx: ToolContext): GetEvidenceResult {
  return notImplemented('get_evidence');
}

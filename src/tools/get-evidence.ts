import type { GetEvidenceArgs } from '../contract/schemas';
import type { GetEvidenceResult } from '../contract/types';
import { ToolInputError, type ToolContext } from './types';

/**
 * Handler for get_evidence (docs/plan.md 3.6): the full canonical text of any existing id of
 * any kind. It is a lookup only. Whether the id counts as seen is decided by `ledgerIds`, which
 * returns nothing for this tool.
 */
export function getEvidence(input: GetEvidenceArgs, ctx: ToolContext): GetEvidenceResult {
  const ev = ctx.store.getEvidence(input.id);
  if (!ev) throw new ToolInputError('id', `No evidence with id ${JSON.stringify(input.id)}`, 'not_found');
  const out: GetEvidenceResult = { id: ev.id, kind: ev.kind, text: ev.text, untrusted: true };
  if (ctx.taint.has(ev.id)) out.scan = ['possible_injection'];
  return out;
}

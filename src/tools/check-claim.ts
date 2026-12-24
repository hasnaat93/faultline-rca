import type { CheckClaimArgs } from '../contract/schemas';
import type { CheckClaimResult } from '../contract/types';
import { checkClaim } from '../rca/checker';
import { RULE_TEXT } from '../rca/model';
import type { ToolContext } from './types';

const LIKELY_KEPT = 'A likely claim needs at least one valid citation.';
const UNVERIFIED_KEPT = 'An unverified claim is kept as given; citations that are not valid do not count.';

/**
 * Handler for check_claim. Pure: it reads evidence through `ctx.store` and applies the label
 * table of docs/plan.md 3.5 to one claim without dependencies. It does not know the run's
 * ledger, so the seen-in-run rule is not applied; the injection-scan taint set still is.
 * It never says a claim is correct, only whether quoted text was found in cited evidence.
 */
export function checkClaimTool(input: CheckClaimArgs, ctx: ToolContext): CheckClaimResult {
  const chk = checkClaim(
    { label: input.label, citations: input.citations },
    { store: ctx.store, ledgerKind: 'orchestrator', taint: ctx.taint },
  );

  const V = chk.validIds.length;
  const K = chk.validKinds.length;
  const first = chk.rules[0];
  let rule: string;
  if (first) rule = RULE_TEXT[first];
  else if (chk.given === 'confirmed') rule = RULE_TEXT.confirmed_needs_two_kinds;
  else if (chk.given === 'likely') rule = LIKELY_KEPT;
  else rule = UNVERIFIED_KEPT;

  const kinds = V > 0 ? ` (${plural(K, 'kind')})` : '';
  const verdict =
    chk.result === 'removed'
      ? 'A claim like this would be removed.'
      : chk.result === chk.given
        ? `The label ${chk.given} would be kept.`
        : `The label ${chk.given} would become ${chk.result}.`;
  const note = [
    `Quote found in ${V} of ${plural(input.citations.length, 'citation')}${kinds}.`,
    verdict,
    'This only checks that quoted text exists in the cited evidence, not that the claim follows from it.',
    'Whether the orchestrator saw the evidence in a run is not checked here.',
  ].join(' ');

  return {
    citations: chk.citations.map((c) => ({ evidence_id: c.evidence_id, status: c.status, kind: c.kind })),
    valid_citations: V,
    valid_kinds: K,
    given: chk.given,
    result: chk.result,
    rule,
    note,
  };
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

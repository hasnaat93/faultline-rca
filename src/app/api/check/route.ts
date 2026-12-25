import { RECORDINGS } from '@rec';
import type { CheckResponse } from '@/app/api-types';
import { getStore } from '@/data/load';
import { RULE_TEXT, type Rca } from '@/rca/model';
import { checkRca } from '@/rca/checker';
import { getTaint } from '@/tools/injection-scan';
import { bodyFailure, apiError, badRequest, internalError, json, methodNotAllowed, rateLimited, readJsonBody } from '../_lib/http';
import { checkLimiter, clientKey } from '../_lib/rate-limit';
import { CheckBodySchema, describeIssues } from '../_lib/validate';

export const runtime = 'nodejs';
export const maxDuration = 10;
export const dynamic = 'force-dynamic';

/**
 * The claim tester: one claim, no model. The citations go through the real checker against the
 * real store. The seen-in-run ledger is the one recorded for the R1 orchestrator run, held on the
 * server, so a visitor cannot supply or forge it (the body schema is strict: a `ledger` key is a
 * 400). `ignore_seen` skips only that rule, to show what changes without it.
 *
 * The answer says whether quoted text was found in the cited evidence. It never says the claim is
 * true: the checker does not know that.
 *
 * Built with `checkRca` on a one-claim RCA (role `fact`, outcome insufficient_evidence, so no outcome rule can fire), which
 * runs `checkClaim` and writes the same history text the full pipeline writes.
 */
export async function POST(request: Request): Promise<Response> {
  try {
    const limit = checkLimiter.check(clientKey(request));
    if (!limit.ok) return rateLimited(limit.retryAfterS ?? 60);

    const body = await readJsonBody(request);
    if (!body.ok) return bodyFailure(body.reason);
    const parsed = CheckBodySchema.safeParse(body.empty ? undefined : body.value);
    if (!parsed.success) return badRequest(body.empty ? 'Request body is required' : describeIssues(parsed.error));
    const input = parsed.data;

    const r1 = RECORDINGS.R1;
    if (!r1) return apiError(503, 'not_found', 'recording unavailable');
    const ignoreSeen = input.ignore_seen === true;

    const store = getStore();
    const claimRca: Rca = {
      outcome: 'insufficient_evidence',
      summary: 'One claim, checked on its own.',
      claims: [{ id: 'C1', text: 'Claim under test.', role: 'fact', label: input.label, citations: input.citations }],
      next_steps: [],
      open_questions: [],
      flags: [],
    };
    const { rca, report } = checkRca(claimRca, {
      store,
      ledgerKind: 'orchestrator',
      taint: getTaint(store),
      ...(ignoreSeen ? {} : { ledger: new Set(r1.ledgers.orchestrator) }),
    });
    const claim = rca.claims[0]!;
    const fired = report.claims[0]!.rules;

    return json({
      claim: {
        citations: claim.citations,
        given_label: claim.given_label,
        label: claim.label,
        status: claim.status,
        history: claim.history,
      },
      report: { ledger_kind: report.ledger_kind, counts: report.counts, rules: report.rules },
      rules: fired.map((id) => ({ id, text: RULE_TEXT[id] })),
      ledger_applied: !ignoreSeen,
    } satisfies CheckResponse);
  } catch {
    return internalError();
  }
}

export const GET = methodNotAllowed('POST');
export const PUT = methodNotAllowed('POST');
export const PATCH = methodNotAllowed('POST');
export const DELETE = methodNotAllowed('POST');

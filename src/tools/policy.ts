import { notImplemented } from '../util/stable';
import type { PolicyDecision } from '../contract/policy';

/**
 * Server-side input policy that a schema cannot express: a denied column anywhere in a
 * `query_rows` input (`columns`, `where[].column`, `order_by.column`, `group_count_by`) is
 * refused with "Policy: column drivers.contact_ref is not queryable". Returns a denial or null.
 * Role and tool allowlists are `decide()` in `src/contract/policy.ts`.
 */
export function checkInputPolicy(_toolName: string, _input: unknown): PolicyDecision | null {
  return notImplemented('checkInputPolicy');
}

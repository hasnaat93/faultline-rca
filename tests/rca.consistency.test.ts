import { describe, expect, it } from 'vitest';
import { RECORDINGS } from '@rec';
import { getToolDef } from '@/contract/registry';
import { RcaSchema } from '@/rca/model';

/** Rules between the fields of one RCA, enforced by `submit_rca` validation (the model gets `invalid_input`). */

const claim = (id: string, role: string, extra: Record<string, unknown> = {}) => ({
  id,
  text: `Claim ${id}.`,
  role,
  label: 'likely',
  citations: [{ evidence_id: 'LOG-000001', quote: 'some quote' }],
  ...extra,
});
const rca = (outcome: string, claims: unknown[]) => ({ outcome, summary: 'Summary.', claims });

const GOOD = rca('root_cause_found', [claim('C1', 'primary_cause'), claim('C2', 'fact'), claim('C3', 'impact')]);

function issues(input: unknown): string[] {
  const r = RcaSchema.safeParse(input);
  return r.success ? [] : r.error.issues.map((i) => i.message);
}

describe('RcaSchema: outcome, roles and claim ids', () => {
  it('accepts a consistent RCA, with and without dependencies', () => {
    expect(issues(GOOD)).toEqual([]);
    expect(issues(rca('root_cause_found', [claim('C1', 'primary_cause', { depends_on: ['C2', 'C3'] }), claim('C2', 'fact'), claim('C3', 'mechanism', { depends_on: ['C2'] })]))).toEqual([]);
    expect(issues(rca('insufficient_evidence', [claim('C1', 'hypothesis'), claim('C2', 'fact'), claim('C3', 'ruled_out')]))).toEqual([]);
  });

  it('root_cause_found needs exactly one primary_cause', () => {
    expect(issues(rca('root_cause_found', [claim('C1', 'fact'), claim('C2', 'impact'), claim('C3', 'fact')]))).toEqual([
      'outcome root_cause_found needs exactly one primary_cause claim, found 0',
    ]);
    expect(issues(rca('root_cause_found', [claim('C1', 'primary_cause'), claim('C2', 'primary_cause'), claim('C3', 'fact')]))).toEqual([
      'outcome root_cause_found needs exactly one primary_cause claim, found 2',
    ]);
  });

  it('insufficient_evidence allows no primary_cause', () => {
    expect(issues(rca('insufficient_evidence', [claim('C1', 'primary_cause'), claim('C2', 'fact'), claim('C3', 'fact')]))).toEqual([
      'outcome insufficient_evidence allows no primary_cause claim; use hypothesis',
    ]);
  });

  it('claim ids are unique', () => {
    const r = RcaSchema.safeParse(rca('root_cause_found', [claim('C1', 'primary_cause'), claim('C1', 'fact'), claim('C2', 'fact')]));
    expect(r.success).toBe(false);
    if (!r.success) expect(r.error.issues.map((i) => [i.path.join('.'), i.message])).toEqual([['claims.1.id', 'claim id C1 is used twice']]);
  });

  it('depends_on never names the claim itself or a claim that does not exist', () => {
    expect(issues(rca('root_cause_found', [claim('C1', 'primary_cause', { depends_on: ['C1'] }), claim('C2', 'fact'), claim('C3', 'fact')]))).toEqual([
      'C1 cannot depend on itself',
    ]);
    expect(issues(rca('root_cause_found', [claim('C1', 'primary_cause', { depends_on: ['C9'] }), claim('C2', 'fact'), claim('C3', 'fact')]))).toEqual([
      'C1 depends on C9, which is not a claim of this RCA',
    ]);
  });

  it('dependencies have no cycle (a later claim may be depended on; a loop may not)', () => {
    const loop = rca('root_cause_found', [
      claim('C1', 'primary_cause', { depends_on: ['C2'] }),
      claim('C2', 'fact', { depends_on: ['C3'] }),
      claim('C3', 'fact', { depends_on: ['C1'] }),
    ]);
    expect(issues(loop).some((m) => m.includes('dependency cycle'))).toBe(true);
  });

  it('is what submit_rca validates, so the loop answers invalid_input', () => {
    const schema = getToolDef('submit_rca')!.schema;
    expect(schema.safeParse(GOOD).success).toBe(true);
    for (const bad of [
      rca('root_cause_found', [claim('C1', 'fact'), claim('C2', 'fact'), claim('C3', 'fact')]),
      rca('root_cause_found', [claim('C1', 'primary_cause'), claim('C1', 'fact'), claim('C2', 'fact')]),
      rca('root_cause_found', [claim('C1', 'primary_cause', { depends_on: ['C1'] }), claim('C2', 'fact'), claim('C3', 'fact')]),
      rca('root_cause_found', [claim('C1', 'primary_cause', { depends_on: ['C9'] }), claim('C2', 'fact'), claim('C3', 'fact')]),
      rca('insufficient_evidence', [claim('C1', 'primary_cause'), claim('C2', 'fact'), claim('C3', 'fact')]),
    ]) {
      expect(schema.safeParse(bad).success).toBe(false);
    }
  });
});

describe('recorded runs obey the same rules', () => {
  it('every draft, revision and fixture draft in R1 to R5 passes RcaSchema', () => {
    const runs = Object.entries(RECORDINGS);
    expect(runs.length).toBe(5);
    for (const [id, rec] of runs) {
      const r = rec as unknown as Record<string, unknown>;
      for (const key of ['draft', 'revised', 'fixture_draft']) {
        if (r[key]) expect(issues(r[key]), `${id}.${key}`).toEqual([]);
      }
    }
  });
});

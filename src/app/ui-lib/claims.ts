import type { CheckedCitation, CheckedClaim, CheckedRca, CitationStatus, Claim, ClaimRole, HistoryEntry, Label, Rca } from '@/rca/model';
import type { EvidenceKind } from '@/evidence/kinds';
import type { DisplayLabel } from './labels';

/**
 * One citation as the evidence panel shows it. `status` is null when the citation comes from a
 * draft that was never checked in that exact form (the checker ran on the revised RCA).
 */
export interface PanelCitation {
  evidence_id: string;
  quote: string;
  status: CitationStatus | null;
  kind: EvidenceKind | null;
  /** Canonical text of the evidence item as the checker saw it (spans index into this exact string). */
  text: string | null;
  spans: Array<[number, number]>;
  /** Did the reviewer read this id in its own run. Null when unknown (a draft citation the reviewer was never asked about). */
  read_by_reviewer: boolean | null;
}

export interface ViewClaim {
  id: string;
  text: string;
  role: ClaimRole;
  /** The label shown: the checked label, or `removed`; for a draft, the label the model gave. */
  label: DisplayLabel;
  givenLabel: Label;
  status: 'kept' | 'downgraded' | 'removed' | 'draft';
  struck: boolean;
  dependsOn: string[];
  citations: PanelCitation[];
  history: HistoryEntry[];
  source: 'final' | 'draft';
}

function fromChecked(c: CheckedCitation): PanelCitation {
  return {
    evidence_id: c.evidence_id,
    quote: c.quote,
    status: c.status,
    kind: c.kind,
    text: c.text,
    spans: c.spans,
    read_by_reviewer: c.read_by_reviewer,
  };
}

export function viewClaimFromFinal(c: CheckedClaim): ViewClaim {
  return {
    id: c.id,
    text: c.text,
    role: c.role,
    label: c.label,
    givenLabel: c.given_label,
    status: c.status,
    struck: c.label === 'removed',
    dependsOn: c.depends_on ?? [],
    citations: c.citations.map(fromChecked),
    history: c.history,
    source: 'final',
  };
}

export function viewClaimsFromFinal(final: CheckedRca | null): ViewClaim[] {
  return final ? final.claims.map(viewClaimFromFinal) : [];
}

/**
 * The draft as view claims. A draft citation that also appears (same id and quote) in the
 * checked claim of the same id borrows the checker's verdict for it; any other draft citation
 * has no status and the panel says so instead of guessing.
 */
export function viewClaimsFromDraft(draft: Rca | null, final: CheckedRca | null, reviewerLedger: readonly string[] = []): ViewClaim[] {
  if (!draft) return [];
  const byId = new Map<string, CheckedClaim>();
  for (const c of final?.claims ?? []) if (!byId.has(c.id)) byId.set(c.id, c);
  const reviewerSaw = new Set(reviewerLedger);
  return draft.claims.map((c: Claim): ViewClaim => {
    const checked = byId.get(c.id);
    return {
      id: c.id,
      text: c.text,
      role: c.role,
      label: c.label,
      givenLabel: c.label,
      status: 'draft',
      struck: false,
      dependsOn: c.depends_on ?? [],
      citations: c.citations.map((cit): PanelCitation => {
        const match = checked?.citations.find((x) => x.evidence_id === cit.evidence_id && x.quote === cit.quote);
        if (match) return fromChecked(match);
        return {
          evidence_id: cit.evidence_id,
          quote: cit.quote,
          status: null,
          kind: null,
          text: null,
          spans: [],
          read_by_reviewer: reviewerSaw.has(cit.evidence_id),
        };
      }),
      history: checked ? checked.history : [{ step: 'draft', actor: 'orchestrator', from: null, to: c.label, reason: 'Claim drafted.' }],
      source: 'draft',
    };
  });
}

export interface ClaimGroup {
  key: 'cause' | 'mechanism' | 'impact' | 'ruled_out' | 'other';
  title: string;
  claims: ViewClaim[];
}

const GROUPS: ReadonlyArray<{ key: ClaimGroup['key']; title: string; roles: readonly ClaimRole[] }> = [
  { key: 'cause', title: 'Cause', roles: ['primary_cause'] },
  { key: 'mechanism', title: 'Mechanism', roles: ['mechanism'] },
  { key: 'impact', title: 'Impact', roles: ['impact'] },
  { key: 'ruled_out', title: 'Ruled out', roles: ['ruled_out'] },
  { key: 'other', title: 'Other findings', roles: ['fact', 'hypothesis'] },
];

/** Claims grouped by role in a fixed order. Empty groups are dropped. With `showStruck` false, removed sentences are left out. Order inside a group is the RCA's order. */
export function groupClaims(claims: readonly ViewClaim[], showStruck: boolean): ClaimGroup[] {
  const out: ClaimGroup[] = [];
  for (const g of GROUPS) {
    const inGroup = claims.filter((c) => g.roles.includes(c.role) && (showStruck || !c.struck));
    if (inGroup.length > 0) out.push({ key: g.key, title: g.title, claims: inGroup });
  }
  return out;
}

/** How many sentences the switch hides. */
export function struckCount(claims: readonly ViewClaim[]): number {
  return claims.filter((c) => c.struck).length;
}

export function findClaim(claims: readonly ViewClaim[], id: string | null): ViewClaim | null {
  if (id === null) return null;
  return claims.find((c) => c.id === id) ?? null;
}

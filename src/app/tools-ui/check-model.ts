import type { CheckRequest, CheckResponse } from '@/app/api-types';
import type { PipelineResult } from '@/agent/types';
import { CITATION_STATUSES, type CitationStatus, type Label } from '@/rca/model';

/**
 * Pure helpers of the claim tester: the editable claim, the request built from it, the one-click
 * edits, the presets, how a checked quote is cut for highlighting, and a plain reading of the
 * checker's answer. No React and no fetch here, so the unit tests import this file directly.
 */

export const MAX_ROWS = 4;
export const QUOTE_MAX = 500;
export const ID_MAX = 80;

export interface CitationRow {
  evidence_id: string;
  quote: string;
}
/** `sentence` is for the reader: the checker looks at the label and the citations, not at prose. */
export interface ClaimDraft {
  sentence: string;
  label: Label;
  citations: CitationRow[];
}

export const EMPTY_ROW: CitationRow = { evidence_id: '', quote: '' };

/** Text no item in the dataset contains. Long enough to be a real quote (at least 12 characters), so the status is "quote not found", not "too short". */
export const FABRICATED_QUOTE = 'the supplier feed recovered on its own after a pool restart at 05:40';

// ---- request ----

export type CheckBuild =
  | { ok: true; request: CheckRequest; /** Rows left out because both fields were empty. */ blank: number }
  | { ok: false; errors: Record<string, string> };

/** Empty rows are left out. A row with only one of its two fields filled is a field error, so nothing half-typed is sent. */
export function buildCheckRequest(claim: ClaimDraft, ignoreSeen: boolean): CheckBuild {
  const errors: Record<string, string> = {};
  const citations: CitationRow[] = [];
  let blank = 0;
  claim.citations.forEach((row, i) => {
    const id = row.evidence_id.trim();
    const quote = row.quote.trim();
    if (id === '' && quote === '') {
      blank += 1;
      return;
    }
    if (id === '') errors[`citations[${i}].evidence_id`] = 'enter an evidence id';
    else if (id.length > ID_MAX) errors[`citations[${i}].evidence_id`] = `at most ${ID_MAX} characters`;
    if (quote === '') errors[`citations[${i}].quote`] = 'paste the quote you want to check';
    else if (quote.length > QUOTE_MAX) errors[`citations[${i}].quote`] = `at most ${QUOTE_MAX} characters (${quote.length} now)`;
    citations.push({ evidence_id: id, quote });
  });
  if (claim.citations.length > MAX_ROWS) errors.citations = `at most ${MAX_ROWS} citations`;
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  const request: CheckRequest = { label: claim.label, citations };
  if (ignoreSeen) request.ignore_seen = true;
  return { ok: true, request, blank };
}

/** Same request, same key: lets the screen skip a call that would repeat the last one. */
export function requestKey(request: CheckRequest): string {
  return JSON.stringify(request);
}

// ---- one-click edits ----

export const canSwapQuote = (c: ClaimDraft): boolean => c.citations.length > 0;
export const canRemoveCitation = (c: ClaimDraft): boolean => c.citations.length > 0;

/** Replaces the first citation's quote with text that is not in the dataset. */
export function swapInFabricatedQuote(c: ClaimDraft): ClaimDraft {
  if (c.citations.length === 0) return c;
  return { ...c, citations: c.citations.map((row, i) => (i === 0 ? { ...row, quote: FABRICATED_QUOTE } : row)) };
}

/** Drops the last citation. */
export function removeOneCitation(c: ClaimDraft): ClaimDraft {
  if (c.citations.length === 0) return c;
  return { ...c, citations: c.citations.slice(0, -1) };
}

export function markConfirmed(c: ClaimDraft): ClaimDraft {
  return { ...c, label: 'confirmed' };
}

export function addRow(c: ClaimDraft, row: CitationRow = EMPTY_ROW): ClaimDraft {
  return c.citations.length >= MAX_ROWS ? c : { ...c, citations: [...c.citations, { ...row }] };
}

export function removeRow(c: ClaimDraft, index: number): ClaimDraft {
  return { ...c, citations: c.citations.filter((_, i) => i !== index) };
}

export function updateRow(c: ClaimDraft, index: number, patch: Partial<CitationRow>): ClaimDraft {
  return { ...c, citations: c.citations.map((row, i) => (i === index ? { ...row, ...patch } : row)) };
}

// ---- the R1 claim and the presets ----

/** The slice of a replay the tester needs. */
export type ReplayForCheck = Pick<PipelineResult, 'draft' | 'ledgers' | 'state'>;

export interface R1Claim {
  claim: ClaimDraft;
  /** The draft cited more than the tester takes, so only the first `MAX_ROWS` are loaded. */
  citedInDraft: number;
  /** Ids the R1 orchestrator was shown (the ledger the checker uses). */
  ledger: ReadonlySet<string>;
}

/** The draft's primary-cause claim from the R1 replay, or null when the run has none. */
export function r1ClaimFromReplay(result: ReplayForCheck): R1Claim | null {
  const claim = result.draft?.claims.find((c) => c.role === 'primary_cause');
  if (!claim) return null;
  return {
    claim: {
      sentence: claim.text,
      label: claim.label,
      citations: claim.citations.slice(0, MAX_ROWS).map((c) => ({ evidence_id: c.evidence_id, quote: c.quote })),
    },
    citedInDraft: claim.citations.length,
    ledger: new Set(result.ledgers.orchestrator),
  };
}

/** Shape of `presets.generated.ts`. */
export interface StaticClaim {
  sentence: string;
  label: Label;
  citations: ReadonlyArray<{ evidence_id: string; quote: string }>;
}
export interface UnseenCandidate {
  evidence_id: string;
  quote: string;
}

export const PRESET_IDS = ['valid', 'fabricated', 'one_source', 'unseen', 'blame_inventory_sync'] as const;
export type PresetId = (typeof PRESET_IDS)[number];

export interface Preset {
  id: PresetId;
  title: string;
  /** One line under the menu: what the visitor should expect to see. */
  expect: string;
  claim: ClaimDraft | null;
  /** Why the preset cannot load right now. */
  unavailable?: string;
}

const copyClaim = (c: StaticClaim | ClaimDraft): ClaimDraft => ({
  sentence: c.sentence,
  label: c.label,
  citations: c.citations.map((r) => ({ evidence_id: r.evidence_id, quote: r.quote })),
});

export const NO_R1 = 'Needs the R1 recording, which is not available.';

/**
 * The five presets. Four start from the R1 draft's primary-cause claim and need that recording;
 * the fifth is the fixed fixture claim and always loads. The unseen-id preset takes the first
 * candidate the R1 orchestrator never read (the ledger is known from the replay).
 */
export function buildPresets(r1: R1Claim | null, f1: StaticClaim, candidates: readonly UnseenCandidate[]): Preset[] {
  const base = r1?.claim ?? null;
  const unseen = r1 ? candidates.find((c) => !r1.ledger.has(c.evidence_id)) : undefined;
  return [
    {
      id: 'valid',
      title: 'A valid claim',
      expect: 'The R1 draft claim as the model wrote it.',
      claim: base ? copyClaim(base) : null,
      ...(base ? {} : { unavailable: NO_R1 }),
    },
    {
      id: 'fabricated',
      title: 'A fabricated quote',
      expect: 'The first quote is replaced by text that is not in any item.',
      claim: base ? swapInFabricatedQuote(copyClaim(base)) : null,
      ...(base ? {} : { unavailable: NO_R1 }),
    },
    {
      id: 'one_source',
      title: 'A confirmed claim backed by one source',
      expect: 'Labelled confirmed with a single citation.',
      claim: base ? { ...copyClaim(base), label: 'confirmed', citations: copyClaim(base).citations.slice(0, 1) } : null,
      ...(base ? {} : { unavailable: NO_R1 }),
    },
    {
      id: 'unseen',
      title: 'An id the run never read',
      expect: 'A real item from another incident, cited with a true quote.',
      claim: base && unseen ? { sentence: base.sentence, label: 'likely', citations: [{ ...unseen }] } : null,
      ...(base && unseen ? {} : { unavailable: base ? 'Every candidate item was read in R1.' : NO_R1 }),
    },
    {
      id: 'blame_inventory_sync',
      title: 'Blame inventory-sync with real quotes',
      expect: 'Real quotes, wrong conclusion. The checker cannot tell.',
      claim: copyClaim(f1),
    },
  ];
}

// ---- reading the answer ----

/** The rule behind each status, in the order the checker applies them (first match wins). */
export const STATUS_RULE: Record<CitationStatus, string> = {
  unknown_id: 'The id must exist in the dataset.',
  not_seen: 'The id must be one the orchestrator was shown in the R1 run.',
  tainted: 'An item flagged by the injection scan is kept for display but counts as no support.',
  quote_too_short: 'Each quote segment needs at least 6 characters, all segments at least 12, and the whole quote at most 240.',
  quote_missing: 'Every quote segment must appear in order in the item text, with whitespace collapsed. Case counts and nothing is fuzzy.',
  ok: 'Every quote segment appears in order in the item text.',
};

export function isCitationStatus(s: string): s is CitationStatus {
  return (CITATION_STATUSES as readonly string[]).includes(s);
}

export interface Segment {
  text: string;
  mark: boolean;
}

/** Cuts `text` at the matched spans. Spans are `[start, end)` offsets into the same text; bad or overlapping spans are clamped, never thrown on. */
export function highlightSegments(text: string, spans: ReadonlyArray<readonly [number, number]>): Segment[] {
  const sorted = [...spans].map(([a, b]) => [Math.max(0, Math.min(a, text.length)), Math.max(0, Math.min(b, text.length))] as const).filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0]);
  const out: Segment[] = [];
  let at = 0;
  for (const [a, b] of sorted) {
    const start = Math.max(a, at);
    if (b <= start) continue;
    if (start > at) out.push({ text: text.slice(at, start), mark: false });
    out.push({ text: text.slice(start, b), mark: true });
    at = b;
  }
  if (at < text.length) out.push({ text: text.slice(at), mark: false });
  return out.length > 0 ? out : [{ text, mark: false }];
}

export interface ClaimOutcome {
  from: Label;
  to: Label | 'removed';
  status: 'kept' | 'downgraded' | 'removed';
  /** One plain sentence about what the checker did. */
  line: string;
}

export function claimOutcome(response: CheckResponse): ClaimOutcome {
  const { given_label: from, label: to, status } = response.claim;
  const line =
    status === 'removed'
      ? `Removed: ${from} to removed. The sentence would be shown struck through.`
      : status === 'downgraded'
        ? `Downgraded: ${from} to ${to}.`
        : `Kept: ${to}.`;
  return { from, to, status, line };
}

/**
 * When a citation failed but the claim kept its label, say why. The checker keeps a claim as long
 * as its valid citations still meet the rule, so a failed quote beside enough good ones changes
 * nothing, and a reader should not take that for a missed fabrication.
 */
export function discardedCitationNote(response: CheckResponse): string | null {
  const { citations, status, label } = response.claim;
  const failed = citations.filter((c) => c.status !== 'ok').length;
  if (failed === 0 || status !== 'kept' || label === 'unverified') return null;
  const what = failed === 1 ? '1 citation failed and was discarded' : `${failed} citations failed and were discarded`;
  const why = label === 'confirmed' ? 'two valid sources of different kinds remain' : 'a valid citation remains';
  return `${what}. A failed citation counts as no support, but the claim keeps its label because ${why}.`;
}

/** Citations the checker could not find in this run's ledger (the cue for the "ignore seen-in-run" hint). */
export function hasNotSeen(response: CheckResponse): boolean {
  return response.claim.citations.some((c) => c.status === 'not_seen');
}

/** The start of an item's text as a quote: whole words, at most 120 characters, no gap marker. Used to prefill a row opened from the workbench. */
export function startOfText(text: string, max = 120): string {
  let t = text.normalize('NFC').replace(/\s+/gu, ' ').trim();
  if (t.length > max) {
    t = t.slice(0, max);
    const space = t.lastIndexOf(' ');
    if (space >= 30) t = t.slice(0, space);
  }
  const gap = /\.{3,}|\u2026/u.exec(t);
  if (gap) t = t.slice(0, gap.index).trimEnd();
  return t;
}

import type { Label } from '@/rca/model';

/** What the checker leaves on a sentence: a label, or removed (text kept, shown struck). */
export type DisplayLabel = Label | 'removed';

export type LabelShape = 'square' | 'half' | 'hollow' | 'cross';

/** Every label has a word and a shape: colour is never the only signal. */
export const LABEL_META: Record<DisplayLabel, { text: string; shape: LabelShape; className: string }> = {
  confirmed: { text: 'Confirmed', shape: 'square', className: 'is-confirmed' },
  likely: { text: 'Likely', shape: 'half', className: 'is-likely' },
  unverified: { text: 'Unverified', shape: 'hollow', className: 'is-unverified' },
  removed: { text: 'Removed', shape: 'cross', className: 'is-removed' },
};

export function labelText(label: DisplayLabel): string {
  return LABEL_META[label].text;
}

/** Words for a role, as shown in the UI. */
export const ROLE_TEXT = {
  primary_cause: 'primary cause',
  mechanism: 'mechanism',
  impact: 'impact',
  ruled_out: 'ruled out',
  fact: 'fact',
  hypothesis: 'hypothesis',
} as const;

export const OBJECTION_TYPE_TEXT = {
  unsupported: 'unsupported',
  contradicted: 'contradicted',
  alternative_not_excluded: 'alternative not excluded',
  overstated_label: 'overstated label',
  injection_followed: 'injection followed',
  missing_ruled_out: 'missing ruled-out claim',
} as const;

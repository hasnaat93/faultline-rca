/** The six kinds of citable evidence. A `confirmed` claim needs two different kinds. */
export const EVIDENCE_KINDS = ['log', 'deploy', 'config', 'metric', 'row', 'doc'] as const;
export type EvidenceKind = (typeof EVIDENCE_KINDS)[number];

/** A citable item: an id and its one canonical text from `src/data/render.ts`. */
export interface Evidence {
  id: string;
  kind: EvidenceKind;
  text: string;
}

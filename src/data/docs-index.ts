import { notImplemented } from '../util/stable';
import type { DocKind, DocParagraph } from './schema';
import type { DocHit } from './store';

/** Term-frequency ranking over document paragraphs. No dependency. */
export interface DocsIndex {
  search(query: string, kind: DocKind | undefined, limit: number): DocHit[];
}

export function buildDocsIndex(_docs: readonly DocParagraph[]): DocsIndex {
  return notImplemented('buildDocsIndex');
}

import type { DocKind, DocParagraph } from './schema';
import { DOC_KINDS } from './schema';
import { docId } from '../evidence/ids';

/**
 * Document file format (`data/docs/<slug>.md`):
 *
 *   ---
 *   kind: runbook            one of runbook | catalog | release_note | postmortem
 *   title: Slots runbook
 *   ---
 *   # Heading (not a paragraph)
 *
 *   First paragraph. Lines of one block are joined with single spaces.
 *
 *   <!-- key: inc1042.disconfirmCatalog -->
 *   A paragraph that a key points at. The comment is removed from the text.
 *
 * Paragraphs are blocks separated by blank lines. Heading lines (`#`) are skipped. A bullet list
 * is one block and so one paragraph. Numbering is 1-based over paragraphs only, and the id is
 * `DOC-<slug>-<n>`. Each paragraph is at most 600 characters.
 * Slug conventions: `rb-*` runbook, `catalog`, `rn-*` release_note, `pm-*` postmortem.
 */
export interface ParsedDoc {
  slug: string;
  kind: DocKind;
  title: string;
  paragraphs: DocParagraph[];
  /** key name to paragraph id, from `<!-- key: name -->` markers. */
  keys: Record<string, string>;
}

export const DOC_PARAGRAPH_MAX = 600;

export function parseDocFile(slug: string, content: string): ParsedDoc {
  const src = content.replace(/\r\n/g, '\n');
  const m = /^---\n([\s\S]*?)\n---\n?/.exec(src);
  if (!m) throw new Error(`${slug}: missing front matter`);
  const fm: Record<string, string> = {};
  for (const line of (m[1] as string).split('\n')) {
    const i = line.indexOf(':');
    if (i > 0) fm[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  const kind = fm.kind as DocKind;
  if (!DOC_KINDS.includes(kind)) throw new Error(`${slug}: bad kind "${fm.kind}"`);
  const title = fm.title ?? slug;
  const body = src.slice(m[0].length);

  const paragraphs: DocParagraph[] = [];
  const keys: Record<string, string> = {};
  let n = 0;
  for (const block of body.split(/\n\s*\n/)) {
    const lines = block.split('\n').map((l) => l.trim()).filter((l) => l.length > 0);
    const pendingKeys: string[] = [];
    const textLines: string[] = [];
    for (const line of lines) {
      const km = /^<!--\s*key:\s*([A-Za-z0-9_.]+)\s*-->$/.exec(line);
      if (km) pendingKeys.push(km[1] as string);
      else if (/^#{1,6}\s/.test(line) && textLines.length === 0) continue; // heading line
      else textLines.push(line);
    }
    const text = textLines.join(' ').replace(/\s+/g, ' ').trim();
    if (text.length === 0) continue;
    if (text.length > DOC_PARAGRAPH_MAX) throw new Error(`${slug}: paragraph ${n + 1} is over ${DOC_PARAGRAPH_MAX} characters`);
    n += 1;
    const id = docId(slug, n);
    paragraphs.push({ id, file: slug, kind, title, n, text });
    for (const k of pendingKeys) keys[k] = id;
  }
  return { slug, kind, title, paragraphs, keys };
}

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseDocFile } from '../docs-parse';
import type { DocParagraph } from '../schema';

const DOCS_DIR = fileURLToPath(new URL('../../../data/docs/', import.meta.url));

export interface DocsResult {
  docs: DocParagraph[];
  /** key name to paragraph id, merged over all files. */
  keys: Record<string, string>;
  files: string[];
}

/**
 * Reads `data/docs/*.md` in plain code-unit filename order. A missing or empty folder gives no
 * paragraphs. A file that does not parse throws with its name: skipping it quietly would change
 * the dataset hash without anyone noticing.
 */
export function loadDocs(dir: string = DOCS_DIR): DocsResult {
  const files = existsSync(dir)
    ? readdirSync(dir).filter((f) => f.endsWith('.md')).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    : [];
  const docs: DocParagraph[] = [];
  const keys: Record<string, string> = {};
  for (const f of files) {
    const slug = f.slice(0, -3);
    let parsed;
    try {
      parsed = parseDocFile(slug, readFileSync(join(dir, f), 'utf8'));
    } catch (e) {
      throw new Error(`data/docs/${f}: ${(e as Error).message}`);
    }
    docs.push(...parsed.paragraphs);
    Object.assign(keys, parsed.keys);
  }
  return { docs, keys, files };
}

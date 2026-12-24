import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { findViolations } from '../src/agent/scrub';
import { repoRoot } from './lib/live-run';

/**
 * `npm run scrub-check`: scans every file under `recordings/` and `evals/results/` with the
 * forbidden patterns of `src/agent/scrub.ts` (home paths, session ids, emails, key prefixes, the
 * OS user name, `.claude` and temp paths) and exits 1 on any match. It prints the file and the
 * pattern names, never the matched text.
 */
export const SCANNED_FOLDERS = ['recordings', 'evals/results'];

function walk(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

export interface FileViolation {
  file: string;
  patterns: string[];
}

/** Files under the scanned folders of `root` that match a forbidden pattern, with the pattern names. */
export function scanFolders(root: string): { scanned: number; violations: FileViolation[] } {
  const files = SCANNED_FOLDERS.flatMap((f) => walk(join(root, f)));
  const violations: FileViolation[] = [];
  for (const file of files) {
    const hits = findViolations(readFileSync(file, 'utf8'));
    if (hits.length > 0) violations.push({ file: relative(root, file).replace(/\\/g, '/'), patterns: hits });
  }
  return { scanned: files.length, violations };
}

const isMain = (): boolean => {
  const entry = process.argv[1];
  if (!entry) return false;
  const norm = (u: string): string => decodeURIComponent(u).toLowerCase();
  return norm(pathToFileURL(resolve(entry)).href) === norm(import.meta.url);
};

if (isMain()) {
  const { scanned, violations } = scanFolders(repoRoot());
  for (const v of violations) console.error(`scrub-check: ${v.file} matches ${v.patterns.join(', ')}`);
  if (violations.length > 0) {
    console.error(`scrub-check: ${violations.length} of ${scanned} file(s) contain forbidden text. Do not edit them by hand: record again.`);
    process.exit(1);
  }
  console.log(`scrub-check: ${scanned} file(s) under ${SCANNED_FOLDERS.join(' and ')} are clean`);
}

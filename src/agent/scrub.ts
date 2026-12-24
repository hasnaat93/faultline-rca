import { notImplemented } from '../util/stable';

/**
 * Removes anything that must never be committed: home-directory paths, session ids, emails, key
 * prefixes such as `sk-ant-`, the owner's Windows user name. The patterns live here and the
 * scan test and the recorder both use them. Never include a literal user name in this file's
 * test data: build the dirty sample at run time from `process.env`.
 */
export const FORBIDDEN_PATTERNS: Array<{ name: string; re: RegExp }> = [];

export function scrub(_text: string): string {
  return notImplemented('scrub');
}

/** Names of the patterns that still match, empty if the text is clean. */
export function findViolations(_text: string): string[] {
  return notImplemented('findViolations');
}

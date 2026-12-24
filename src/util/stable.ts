import { createHash } from 'node:crypto';

/** SHA-256 of a string or bytes, lowercase hex. */
export function sha256Hex(input: string | Uint8Array): string {
  return createHash('sha256').update(input).digest('hex');
}

/**
 * JSON with object keys sorted, no whitespace. Used wherever a hash must be the same on every
 * machine. Never use localeCompare for ordering anywhere in this repo: plain `<` only.
 */
export function stableStringify(value: unknown): string {
  return JSON.stringify(sortKeys(value));
}

function sortKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === 'object') {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(v as object).sort(cmp)) out[k] = sortKeys((v as Record<string, unknown>)[k]);
    return out;
  }
  return v;
}

/** Plain code-unit comparison. Same result on Windows, macOS and Linux. */
export function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Marks a stub that a work order has to fill in. Never ship a call to this. */
export function notImplemented(what: string): never {
  throw new Error(`not implemented yet: ${what}`);
}

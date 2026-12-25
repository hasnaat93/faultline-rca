/** Formatting only. Every number shown comes from a recording's own metadata. */

export function formatTokens(n: number): string {
  return new Intl.NumberFormat('en-US').format(Math.round(n));
}

export function formatCost(usd: number): string {
  if (usd === 0) return 'US$0';
  return usd < 0.01 ? 'US$' + usd.toFixed(4) : 'US$' + usd.toFixed(2);
}

/** Short form of a long id or hash for display only. */
export function shortHash(h: string): string {
  return h.slice(0, 8);
}

/** A compact one-line rendering of a tool input, cut at `max` characters. The full JSON stays available. */
export function compactJson(v: unknown, max = 140): { text: string; cut: boolean } {
  let s: string;
  try {
    s = JSON.stringify(v) ?? 'undefined';
  } catch {
    s = '[unprintable]';
  }
  return s.length > max ? { text: s.slice(0, max) + '...', cut: true } : { text: s, cut: false };
}

export function prettyJson(v: unknown): string {
  try {
    return JSON.stringify(v, null, 2) ?? 'undefined';
  } catch {
    return '[unprintable]';
  }
}

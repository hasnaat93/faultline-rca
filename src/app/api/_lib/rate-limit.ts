/**
 * Per-IP rate limit, in memory.
 *
 * BEST EFFORT. On a serverless host every instance has its own map and a cold start empties it,
 * so a determined caller can get past it. It stops accidental loops and the laziest abuse and
 * nothing more. The real controls are the CDN cache on the no-drop replay, the Vercel firewall
 * rule and the size, window and duration limits.
 *
 * The client address is the first hop of `x-forwarded-for`. Behind Vercel that header is set by
 * the platform. Anywhere else a caller can forge it, which only matters for this best-effort
 * limit. Without the header all callers share one bucket named `unknown`.
 */

export interface LimitDecision {
  ok: boolean;
  /** Seconds until a call would be allowed again. Present when `ok` is false. */
  retryAfterS?: number;
}

export interface Limiter {
  check(key: string): LimitDecision;
  reset(): void;
  /** Number of keys held, for tests of the memory bound. */
  size(): number;
}

let clock: () => number = Date.now;
/** Tests replace the clock. Call with no argument to restore the real one. */
export function setClockForTests(fn?: () => number): void {
  clock = fn ?? Date.now;
}

const MAX_KEYS = 2000;

/** Sliding window: at most `max` calls in any `windowMs`. The map never holds more than `maxKeys` keys. */
export function createLimiter(opts: { max: number; windowMs: number; maxKeys?: number }): Limiter {
  const { max, windowMs } = opts;
  const maxKeys = opts.maxKeys ?? MAX_KEYS;
  const hits = new Map<string, number[]>();

  const prune = (now: number): void => {
    for (const [k, list] of hits) {
      const last = list[list.length - 1];
      if (last === undefined || last <= now - windowMs) hits.delete(k);
    }
  };

  return {
    check(key) {
      const now = clock();
      let list = hits.get(key);
      if (list) {
        // Drop the calls that left the window.
        let i = 0;
        while (i < list.length && list[i]! <= now - windowMs) i++;
        if (i > 0) list.splice(0, i);
      }
      if (list && list.length >= max) {
        return { ok: false, retryAfterS: Math.max(1, Math.ceil((list[0]! + windowMs - now) / 1000)) };
      }
      if (!list) {
        if (hits.size >= maxKeys) {
          prune(now);
          // Still full of live keys: forget the oldest one rather than grow without bound.
          if (hits.size >= maxKeys) {
            const oldest = hits.keys().next().value;
            if (oldest !== undefined) hits.delete(oldest);
          }
        }
        list = [];
        hits.set(key, list);
      }
      list.push(now);
      return { ok: true };
    },
    reset() {
      hits.clear();
    },
    size() {
      return hits.size;
    },
  };
}

/** 30 tool calls per minute per IP. */
export const toolLimiter = createLimiter({ max: 30, windowMs: 60_000 });
/** 30 MCP requests per minute per IP, the same budget as the tool route. A batch is refused by the handler, so one request is one message. */
export const mcpLimiter = createLimiter({ max: 30, windowMs: 60_000 });
/** 6 replays per minute per IP for POST, which computes every time (dropped ids, never cached). */
export const replayLimiter = createLimiter({ max: 6, windowMs: 60_000 });
/** 30 replays per minute per IP for GET of an unmodified run. A page load asks for two, and the CDN answers most of them. */
export const replayGetLimiter = createLimiter({ max: 30, windowMs: 60_000 });
/** 30 claim checks per minute per IP, kept apart so typing in the tester does not use up the workbench's calls. */
export const checkLimiter = createLimiter({ max: 30, windowMs: 60_000 });

export function resetLimitersForTests(): void {
  toolLimiter.reset();
  mcpLimiter.reset();
  replayLimiter.reset();
  replayGetLimiter.reset();
  checkLimiter.reset();
}

/** First hop of `x-forwarded-for`, else `x-real-ip`, else `unknown`. At most 64 characters. */
export function clientKey(request: Request): string {
  const xff = request.headers.get('x-forwarded-for');
  const first = xff?.split(',')[0]?.trim();
  const real = request.headers.get('x-real-ip')?.trim();
  return (first || real || 'unknown').slice(0, 64);
}

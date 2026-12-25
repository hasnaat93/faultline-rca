'use client';

import { useEffect, useState, useSyncExternalStore, type RefObject } from 'react';

/** Width from which the evidence panel sits beside the RCA instead of opening as a dialog. */
export const WIDE_QUERY = '(min-width: 640px)';

function subscribe(query: string, cb: () => void): () => void {
  const mq = window.matchMedia(query);
  mq.addEventListener('change', cb);
  return () => mq.removeEventListener('change', cb);
}

/** True when the media query matches. The server and the first client render say `serverValue` so hydration agrees. */
export function useMediaQuery(query: string, serverValue = true): boolean {
  return useSyncExternalStore(
    (cb) => subscribe(query, cb),
    () => window.matchMedia(query).matches,
    () => serverValue,
  );
}

/** True once `ms` milliseconds have passed while `active` stays true. Resets when `active` turns false. */
export function useAfter(ms: number, active: boolean): boolean {
  const [done, setDone] = useState(false);
  useEffect(() => {
    if (!active) {
      setDone(false);
      return;
    }
    const t = setTimeout(() => setDone(true), ms);
    return () => clearTimeout(t);
  }, [ms, active]);
  return done;
}

/** True when the element's text is taller than its clamped box. Re-measured on resize and when `dep` changes. */
export function useOverflow(ref: RefObject<HTMLElement | null>, dep: unknown): boolean {
  const [over, setOver] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setOver(el.scrollHeight > el.clientHeight + 1);
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [ref, dep]);
  return over;
}

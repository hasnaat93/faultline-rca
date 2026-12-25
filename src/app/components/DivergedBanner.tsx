import type { Divergence } from '@/agent/types';

/**
 * Shown when a replay met a tool result that differs from the recording. Only reachable through
 * the API with `drop`, but the component exists and is tested. Step numbers are 1-based here.
 */
export function divergedText(d: Divergence): string {
  return `Diverged at step ${d.seq + 1} (tool ${d.tool}): the tool result differs from the recording. Recorded decisions after this step were replayed against different evidence. Claims were re-checked.`;
}

export function DivergedBanner({ divergence }: { divergence: Divergence }) {
  return (
    <div className="banner is-diverged" role="status">
      {divergedText(divergence)}
    </div>
  );
}

import { useId, useState } from 'react';

/** The most evidence ids one replay may drop (the API refuses more). */
export const MAX_DROP = 10;

export interface ReplayWithoutProps {
  /** Evidence ids the RCA of this run cites, in order of first use. */
  ids: readonly string[];
  busy: boolean;
  onReplay: (drop: string[]) => void;
}

/**
 * Replays the run with chosen evidence items removed from the dataset. The tools then return
 * different results than in the recording, so the replay reports a divergence and the checker
 * re-checks every claim against what is left.
 */
export function ReplayWithout({ ids, busy, onReplay }: ReplayWithoutProps) {
  const [chosen, setChosen] = useState<readonly string[]>([]);
  const base = useId();
  if (ids.length === 0) return null;
  const toggle = (id: string, on: boolean) => setChosen((cur) => (on ? (cur.includes(id) ? cur : [...cur, id]) : cur.filter((x) => x !== id)));
  return (
    <details className="replay-without">
      <summary>Replay without some evidence</summary>
      <p className="small muted">
        Removes the chosen items for one replay, so a tool result differs from the recording. The run reports where it diverged and the checker re-checks the claims. Press Replay afterwards to return to the unmodified recording.
      </p>
      <ul className="plain-list drop-list">
        {ids.slice(0, MAX_DROP).map((id, i) => (
          <li key={id}>
            <label className="switch" htmlFor={`${base}-${i}`}>
              <input id={`${base}-${i}`} type="checkbox" checked={chosen.includes(id)} onChange={(e) => toggle(id, e.target.checked)} />
              <code className="evid-id">{id}</code>
            </label>
          </li>
        ))}
      </ul>
      <button type="button" className="button" disabled={busy || chosen.length === 0} onClick={() => onReplay([...chosen])}>
        Replay without the chosen items
      </button>
    </details>
  );
}

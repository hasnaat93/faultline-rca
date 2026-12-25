import type { PipelineResult } from '@/agent/types';
import { outcomeModel } from '../ui-lib/outcome';

/** The plain-sentence outcome under a heavy rule in the fault colour. */
export function OutcomeLine({ result }: { result: PipelineResult }) {
  const o = outcomeModel(result);
  return (
    <div className={`outcome tone-${o.tone}`}>
      <p className="outcome-sentence">{o.sentence}</p>
      {o.detail && <p className="outcome-detail">{o.detail}</p>}
    </div>
  );
}

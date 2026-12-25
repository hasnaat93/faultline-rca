import type { LabelShape } from '../ui-lib/labels';
import { LABEL_META, type DisplayLabel } from '../ui-lib/labels';

/** A 12 px marker whose shape carries the label: square, half square, hollow square, cross. */
export function ShapeIcon({ shape }: { shape: LabelShape }) {
  return (
    <svg className="shape" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true" focusable="false">
      {shape === 'square' && <rect x="1" y="1" width="10" height="10" fill="currentColor" />}
      {shape === 'half' && (
        <>
          <rect x="1" y="1" width="10" height="10" fill="none" stroke="currentColor" strokeWidth="1.5" />
          <rect x="1" y="1" width="5" height="10" fill="currentColor" />
        </>
      )}
      {shape === 'hollow' && <rect x="1" y="1" width="10" height="10" fill="none" stroke="currentColor" strokeWidth="1.5" />}
      {shape === 'cross' && <path d="M1.5 1.5 L10.5 10.5 M10.5 1.5 L1.5 10.5" stroke="currentColor" strokeWidth="1.75" fill="none" />}
    </svg>
  );
}

export function LabelChip({ label }: { label: DisplayLabel }) {
  const m = LABEL_META[label];
  return (
    <span className={`chip label-chip ${m.className}`} data-label={label}>
      <ShapeIcon shape={m.shape} />
      <span>{m.text}</span>
    </span>
  );
}

/** The kind of an evidence item (log, deploy, config, metric, row, doc). Text only. */
export function KindChip({ kind }: { kind: string | null }) {
  return <span className="chip kind-chip">{kind ?? 'unknown'}</span>;
}

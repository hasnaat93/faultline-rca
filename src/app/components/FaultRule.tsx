import type { DisplayLabel } from '../ui-lib/labels';

/**
 * The fault rule: one claim's segment of the 2 px vertical rule in the left margin of the RCA.
 * Confirmed is unbroken, likely dashed, unverified dotted. A removed claim is sheared: the line
 * breaks and its lower part resumes 6 px to the side. Drawn as inline SVG, so it works without
 * images. The slip-in animation (300 ms) lives in CSS and is switched off under
 * prefers-reduced-motion, which leaves the sheared state drawn in place.
 */
export function FaultRule({ label }: { label: DisplayLabel }) {
  const sheared = label === 'removed';
  return (
    <svg className={`fault-rule rule-${label}`} data-label={label} data-sheared={sheared ? 'true' : 'false'} width="14" aria-hidden="true" focusable="false">
      {sheared ? (
        <>
          <line className="rule-seg" x1="2" x2="2" y1="0" y2="44%" />
          <line className="rule-seg rule-slip" x1="2" x2="2" y1="56%" y2="100%" />
        </>
      ) : (
        <line className="rule-seg" x1="2" x2="2" y1="0" y2="100%" />
      )}
    </svg>
  );
}

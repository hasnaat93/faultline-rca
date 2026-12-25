import type { ReactNode } from 'react';
import { highlightSegments } from './check-model';
import styles from './tools-ui.module.css';

/** Evidence text as React text with the matched spans in `<mark>`. Markup in the text is shown, never interpreted. */
export function Highlighted({ text, spans }: { text: string; spans: ReadonlyArray<readonly [number, number]> }): ReactNode {
  return (
    <>
      {highlightSegments(text, spans).map((seg, i) =>
        seg.mark ? (
          <mark key={i} className={styles.mark}>
            {seg.text}
          </mark>
        ) : (
          <span key={i}>{seg.text}</span>
        ),
      )}
    </>
  );
}

export function LiveBadge(): ReactNode {
  return <span className={styles.liveBadge}>Live, no model</span>;
}

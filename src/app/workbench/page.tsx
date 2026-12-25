import type { Metadata } from 'next';
import { pageMetadata } from '../seo';
import { Workbench } from '../tools-ui/Workbench';
import styles from '../tools-ui/tools-ui.module.css';

export const metadata: Metadata = pageMetadata(
  'Workbench | Faultline',
  'Run the same read-only evidence queries the agent uses on the synthetic Northfield Fresh data. Live, no model.',
);

export default function WorkbenchPage() {
  return (
    <div className={styles.page}>
      <Workbench />
    </div>
  );
}

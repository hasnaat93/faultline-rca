import type { Metadata } from 'next';
import { pageMetadata } from '../seo';
import { CheckClaim } from '../tools-ui/CheckClaim';
import styles from '../tools-ui/tools-ui.module.css';

export const metadata: Metadata = pageMetadata(
  'Check a claim | Faultline',
  'Edit one citation in a claim and watch the real citation checker decide. Live, no model.',
);

export default function CheckPage() {
  return (
    <div className={styles.page}>
      <CheckClaim />
    </div>
  );
}

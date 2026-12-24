import type { ReactNode } from 'react';

export const metadata = {
  title: 'Faultline',
  description: 'Incident investigation over synthetic data: every sentence links to the evidence behind it.',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}

import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import './globals.css';
import { SiteFooter } from './components/SiteFooter';
import { SiteHeader, SkipLink } from './components/SiteHeader';
import { IMAGE_ALT } from './seo';

const TITLE = 'Faultline: incident investigation with checked evidence';
const DESCRIPTION = 'An incident investigation agent over synthetic data. Every sentence links to its evidence, and a deterministic checker verifies the quotes.';

export const metadata: Metadata = {
  // Provisional: the deployed address is filled in by whoever publishes the site.
  metadataBase: new URL('https://faultline-rca.vercel.app'),
  title: TITLE,
  description: DESCRIPTION,
  openGraph: {
    type: 'website',
    siteName: 'Faultline',
    title: TITLE,
    description: DESCRIPTION,
    images: [{ url: '/og.png', width: 1200, height: 630, alt: IMAGE_ALT }],
  },
  twitter: {
    card: 'summary_large_image',
    title: TITLE,
    description: DESCRIPTION,
    images: [{ url: '/og.png', alt: IMAGE_ALT }],
  },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: '#14201c',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <SkipLink />
        <SiteHeader />
        <main id="main" className="page" tabIndex={-1}>
          {children}
        </main>
        <SiteFooter />
      </body>
    </html>
  );
}

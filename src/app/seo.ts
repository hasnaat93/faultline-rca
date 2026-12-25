import type { Metadata } from 'next';

/**
 * Title, description and share image of a page. A page that sets `openGraph` replaces the layout's
 * whole `openGraph` object (Next merges metadata one level deep), so each page repeats the image.
 */
export const IMAGE_ALT = 'Faultline: a vertical line with a sheared segment';

export function pageMetadata(title: string, description: string): Metadata {
  return {
    title,
    description,
    openGraph: { type: 'website', siteName: 'Faultline', title, description, images: [{ url: '/og.png', width: 1200, height: 630, alt: IMAGE_ALT }] },
    twitter: { card: 'summary_large_image', title, description, images: [{ url: '/og.png', alt: IMAGE_ALT }] },
  };
}

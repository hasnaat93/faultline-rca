import Link from 'next/link';
import { NavLinks } from './NavLinks';

/** The mark: a vertical line with a sheared segment. The same shape as the favicon and the share image. */
export function Mark({ size = 20 }: { size?: number }) {
  return (
    <svg className="mark" width={size} height={size} viewBox="0 0 32 32" aria-hidden="true" focusable="false">
      <line x1="13" y1="3" x2="13" y2="15" stroke="currentColor" strokeWidth="3" strokeLinecap="butt" />
      <line x1="19" y1="17" x2="19" y2="29" stroke="currentColor" strokeWidth="3" strokeLinecap="butt" />
    </svg>
  );
}

export function SkipLink() {
  return (
    <a className="skip-link" href="#main">
      Skip to main content
    </a>
  );
}

/** Header band: wordmark, the three pages, and a plain label saying the data is synthetic. */
export function SiteHeader() {
  return (
    <header className="site-header">
      <div className="header-inner">
        <Link className="wordmark" href="/" aria-label="Faultline, home">
          <Mark />
          <span>Faultline</span>
        </Link>
        <p className="data-label">Synthetic data: Northfield Fresh</p>
        <NavLinks />
      </div>
    </header>
  );
}

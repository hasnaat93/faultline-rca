'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

const LINKS = [
  { href: '/', text: 'Investigation' },
  { href: '/workbench', text: 'Workbench' },
  { href: '/check', text: 'Check a claim' },
] as const;

/** The three pages. The current one carries aria-current and an underline, not colour alone. */
export function NavLinks() {
  const pathname = usePathname();
  return (
    <nav className="nav" aria-label="Main">
      <ul>
        {LINKS.map((l) => (
          <li key={l.href}>
            <Link href={l.href} aria-current={pathname === l.href ? 'page' : undefined}>
              {l.text}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}

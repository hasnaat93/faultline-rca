import { describe, expect, it } from 'vitest';
import nextConfig, { SECURITY_HEADERS } from '../next.config';

async function configuredHeaders(): Promise<Map<string, string>> {
  expect(typeof nextConfig.headers).toBe('function');
  const rules = await nextConfig.headers!();
  // One rule covers every path, API routes included.
  const all = rules.filter((r) => r.source === '/:path*');
  expect(all).toHaveLength(1);
  return new Map(all[0]!.headers.map((h) => [h.key.toLowerCase(), h.value]));
}

describe('security headers in next.config.ts (AC18)', () => {
  it('sets the four headers on every path', async () => {
    const h = await configuredHeaders();
    expect(h.get('content-security-policy')).toBe("frame-ancestors 'none'");
    expect(h.get('x-frame-options')).toBe('DENY');
    expect(h.get('x-content-type-options')).toBe('nosniff');
    expect(h.get('referrer-policy')).toBe('strict-origin-when-cross-origin');
  });

  it('sets nothing else: no script CSP that Next inline scripts would break, no fake HSTS', async () => {
    const h = await configuredHeaders();
    expect([...h.keys()].sort()).toEqual(['content-security-policy', 'referrer-policy', 'x-content-type-options', 'x-frame-options']);
    // The only CSP directive is frame-ancestors: the README lists the missing script CSP as a gap.
    expect(h.get('content-security-policy')!.split(';').map((d) => d.trim())).toEqual(["frame-ancestors 'none'"]);
  });

  it('exports the same list that headers() returns', async () => {
    const h = await configuredHeaders();
    for (const { key, value } of SECURITY_HEADERS) expect(h.get(key.toLowerCase())).toBe(value);
    expect(SECURITY_HEADERS).toHaveLength(h.size);
  });

  it('does not advertise the framework', () => {
    expect(nextConfig.poweredByHeader).toBe(false);
  });
});

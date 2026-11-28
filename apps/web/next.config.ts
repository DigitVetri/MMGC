import path from 'node:path';
import type { NextConfig } from 'next';
import createNextIntlPlugin from 'next-intl/plugin';

const withNextIntl = createNextIntlPlugin('./src/i18n/request.ts');

const nextConfig: NextConfig = {
  output: 'standalone',
  outputFileTracingRoot: path.join(process.cwd(), '../..'),
  transpilePackages: [
    '@mmgc/domain', '@mmgc/db', '@mmgc/platform', '@mmgc/lending', '@mmgc/ui', '@mmgc/ai', '@mmgc/customers', '@mmgc/kyc', '@mmgc/imports',
  ],
  serverExternalPackages: ['@node-rs/argon2', 'pg'],
  poweredByHeader: false,
  async headers() {
    return [
      {
        source: '/(.*)',
        headers: [
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'Permissions-Policy', value: 'camera=(self), microphone=(self), geolocation=(self)' },
          { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
          // CSP (per-request nonce) and HSTS (https only) are set at runtime in src/proxy.ts.
        ],
      },
    ];
  },
};

export default withNextIntl(nextConfig);

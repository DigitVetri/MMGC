import path from 'node:path';
import type { NextConfig } from 'next';
import createNextIntlPlugin from 'next-intl/plugin';

const withNextIntl = createNextIntlPlugin('./src/i18n/request.ts');

const nextConfig: NextConfig = {
  output: 'standalone',
  outputFileTracingRoot: path.join(process.cwd(), '../..'),
  transpilePackages: [
    '@mmgc/domain', '@mmgc/db', '@mmgc/platform', '@mmgc/lending', '@mmgc/ui', '@mmgc/ai', '@mmgc/customers', '@mmgc/kyc', '@mmgc/imports',
    '@mmgc/workflow', '@mmgc/ledger', '@mmgc/pdf', '@mmgc/custody', '@mmgc/takeovers', '@mmgc/collection',
  ],
  // T1 (Aadhaar QR): pdf.js loads its worker and @napi-rs/canvas (native) at run time; the QR/JPEG 2000 decoders are
  // wasm/asm.js builds — all are loaded from node_modules rather than bundled.
  serverExternalPackages: ['@node-rs/argon2', 'pg', 'pdfjs-dist', '@napi-rs/canvas', 'zxing-wasm', '@cornerstonejs/codec-openjpeg'],
  // The decoder worker (@mmgc/kyc decode-sandbox) imports these libraries by resolved file path, which file tracing
  // cannot see; list them so the standalone build carries them.
  outputFileTracingIncludes: {
    '/api/aadhaar/decode': [
      './node_modules/zxing-wasm/package.json', './node_modules/zxing-wasm/dist/reader/**', './node_modules/zxing-wasm/dist/cjs/**',
      './node_modules/pdfjs-dist/package.json', './node_modules/pdfjs-dist/legacy/build/pdf.mjs', './node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs',
      './node_modules/@napi-rs/canvas/**', './node_modules/sharp/**',
      // pdf.js loads @napi-rs/canvas itself (its optional dependency, linked next to it by pnpm)
      '../../node_modules/.pnpm/pdfjs-dist@*/node_modules/@napi-rs/canvas/**',
      './node_modules/@cornerstonejs/codec-openjpeg/package.json', './node_modules/@cornerstonejs/codec-openjpeg/dist/openjpegjs_decode.js',
      // Minor 5: the sandbox's worker script is started by file path (not bundled, and so never published under
      // /_next/static/media); the standalone server resolves it through the package export. One standalone tree serves
      // every route, so listing it here also covers the photo conversion and AI image preparation in server actions.
      './node_modules/@mmgc/kyc/package.json', './node_modules/@mmgc/kyc/src/workers/decode-worker.mjs',
    ],
  },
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

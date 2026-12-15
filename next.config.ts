import { withSentryConfig } from '@sentry/nextjs/config';
import type { NextConfig } from "next";
import path from "path";

const isVercel = process.env.VERCEL === '1';
// Optional low-memory build mode (e.g. CI sandboxes with ~4GB RAM):
// MIGO_LOW_MEM_BUILD=1 restricts webpack to a single worker and skips the
// in-build TypeScript check (types are validated separately via `tsc --noEmit`,
// because the TS checker + webpack in one worker exceeds sandbox RAM).
// Vercel builds are unaffected: they keep the full strict check.
const isLowMemBuild = process.env.MIGO_LOW_MEM_BUILD === '1';

// Content-Security-Policy in REPORT-ONLY mode: violations are reported to
// /api/csp-report but nothing is blocked. Tighten and enforce after review.
const cspReportOnly = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://accept.paymob.com https://www.googletagmanager.com",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' data: https://fonts.gstatic.com",
  "img-src 'self' data: blob: https:",
  "media-src 'self' data: blob: https:",
  "connect-src 'self' https://*.supabase.co wss://*.supabase.co https://*.sentry.io https://*.ingest.sentry.io https://*.googleapis.com https://accept.paymob.com https://*.paymob.com https://www.atfawry.com https://atfawry.fawrystaging.com",
  "frame-src 'self' https://accounts.google.com https://docs.google.com https://*.paymob.com https://payments.kashier.io https://*.kashier.io https://www.atfawry.com https://atfawry.fawrystaging.com https://www.youtube.com",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self' https://accept.paymob.com https://www.atfawry.com",
  "frame-ancestors 'self'",
  "report-uri /api/csp-report",
].join('; ');

// Enforced CSP: only the low-risk directives. Resource directives stay report-only above.
const cspEnforced = [
  "object-src 'none'",
  "base-uri 'self'",
  "frame-ancestors 'self'",
].join('; ');

// The pdfjs files that must ship with any serverless function that parses a PDF:
// the legacy build (designed for Node.js, no DOMMatrix dependency) plus the
// standard build as a fallback. Next.js only traces what
// outputFileTracingIncludes names.
// Relative globs (relative to the project root), which is the form Next's
// outputFileTracingIncludes documents. The absolute-path form left the worker
// out of the function bundle and production kept failing to find it.
const pdfjsServerAssets = [
  './node_modules/pdfjs-dist/**/*',
  './node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs',
];

const nextConfig: NextConfig = {
  env: {
    NEXT_PUBLIC_APP_BUILD: (process.env.VERCEL_GIT_COMMIT_SHA || '').slice(0, 7),
  },
  ...(isLowMemBuild ? { experimental: { cpus: 1 } } : {}),
  typescript: {
    // Build should fail on TypeScript errors — fix them instead of hiding them.
    // EXCEPTION: low-mem sandbox builds validate types via a separate `tsc --noEmit`
    // run (see MIGO_LOW_MEM_BUILD above) to stay within RAM limits.
    ignoreBuildErrors: isLowMemBuild,
  },
  reactStrictMode: true,
  outputFileTracingRoot: path.join(__dirname),
  turbopack: {
    root: path.join(__dirname),
  },
  // pdfjs-dist must stay EXTERNAL (do not bundle it).
  // When webpack bundles pdfjs, its internal `import('./pdf.worker.mjs')` is
  // rewritten to a chunk path (.next/server/chunks/pdf.worker.mjs) that is never
  // emitted, so every server-side parse dies with
  //   Setting up fake worker failed: Cannot find module '.../pdf.worker.mjs'
  // — which is exactly what broke every PDF summary on 2026-12-15.
  // External + outputFileTracingIncludes keeps the real package inside the
  // function's node_modules, where the worker sits next to pdf.mjs and the
  // relative import resolves. Checked locally: the same package parses a text
  // PDF in plain Node and returns its text.
  serverExternalPackages: ['pdfjs-dist'],
  outputFileTracingIncludes: {
    // Every server route that parses a PDF needs the pdfjs worker INSIDE its own
    // function bundle. This map used to list only '/api/files/extract-pdf', so
    // '/api/files/extract-pdf-url' shipped without pdf.worker.mjs and died on
    // every call with "Setting up fake worker failed: Cannot find module
    // .../pdf.worker.mjs" — which pushed every summary of an already-uploaded
    // PDF onto the paid AI OCR path. Keep the whole extract-pdf family covered.
    '/api/files/extract-pdf*': pdfjsServerAssets,
    // Explicit keys too: if a future Next version narrows glob matching, the
    // routes that exist today stay covered.
    '/api/files/extract-pdf': pdfjsServerAssets,
    '/api/files/extract-pdf-url': pdfjsServerAssets,
  },
  allowedDevOrigins: [
    '.space.z.ai',
    '.z.ai',
    'localhost',
  ],
  // /download sends people to the download landing page, which explains the app and
  // carries its own download button. That site moved off the paused account and lives
  // on attendo-app-download-zeta.vercel.app.
  //
  // The APK file itself is NOT served from this path: /download/apk is the tracked file
  // route (it logs the visit, then redirects to the release asset on GitHub). The landing
  // page's button calls that, and the installed app pings it as its download beacon, so
  // it has to keep returning the file rather than a page.
  async redirects() {
    return [
      {
        source: '/download',
        destination: 'https://attendo-app-download-zeta.vercel.app',
        permanent: false,
      },
    ];
  },
  // Proxy Socket.IO requests to the chat service on port 3003
  // Only works in local/self-hosted environments (not Vercel)
  async rewrites() {
    if (isVercel) return [];
    return [
      {
        source: '/socket.io',
        destination: 'http://localhost:3003/socket.io',
      },
      {
        source: '/socket.io/:path*',
        destination: 'http://localhost:3003/socket.io/:path*',
      },
    ];
  },
  // Set proper headers for the service worker to prevent caching and allow SW scope
  async headers() {
    return [
      {
        // Baseline security headers for every route.
        source: '/:path*',
        headers: [
          { key: 'Content-Security-Policy', value: cspEnforced },
          { key: 'Content-Security-Policy-Report-Only', value: cspReportOnly },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'Permissions-Policy', value: 'camera=(self), microphone=(self), geolocation=(self), payment=(self)' },
        ],
      },
      {
        source: '/sw.js',
        headers: [
          {
            key: 'Cache-Control',
            value: 'public, max-age=0, must-revalidate',
          },
          {
            key: 'Service-Worker-Allowed',
            value: '/',
          },
        ],
      },
    ];
  },
};

export default withSentryConfig(nextConfig, {
  silent: true,
  sourcemaps: { disable: !process.env.SENTRY_AUTH_TOKEN },
  org: process.env.SENTRY_ORG,
  project: process.env.SENTRY_PROJECT,
  telemetry: false,
});

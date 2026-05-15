import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** @type {import('next').NextConfig} */
const nextConfig = {
  output: 'standalone',

  // Required for monorepos: tells Next.js to trace files from the monorepo root
  // so the standalone output includes shared packages (e.g., @vox-pop/shared).
  outputFileTracingRoot: path.join(__dirname, '../../'),

  typescript: {
    ignoreBuildErrors: false,
  },
  images: {
    remotePatterns: [
      {
        protocol: 'https',
        hostname: 'picsum.photos',
        port: '',
        pathname: '/**',
      },
      {
        protocol: 'https',
        hostname: 'firebasestorage.googleapis.com',
        port: '',
        pathname: '/v0/b/**',
      },
    ],
  },

  async headers() {
    // CSP `connect-src` allowlist. The core-api origin (when set via
    // NEXT_PUBLIC_CORE_API_BASE_URL) is appended dynamically so the policy
    // stays aligned with apps/web/src/lib/api/client.ts:resolveBase. If the
    // env var is unset (today's default), connect-src omits core-api and the
    // client also resolves BASE to a relative path — both halves of the
    // client-caller-split flip stay in lockstep. See specs/client-caller-split.md
    // and specs/auth-architecture.md § Cross-Origin Topology.
    const coreApiBaseUrl = process.env.NEXT_PUBLIC_CORE_API_BASE_URL;
    const connectSrc = [
      "'self'",
      'https://apis.google.com',
      'https://*.googleapis.com',
      'https://*.firebaseio.com',
      'https://*.firebaseapp.com',
      'wss://*.firebaseio.com',
      'https://firebasestorage.googleapis.com',
      'https://identitytoolkit.googleapis.com',
      'https://securetoken.googleapis.com',
      'https://www.google.com',
      'https://www.gstatic.com',
      'https://www.googletagmanager.com',
      'https://www.google-analytics.com',
      coreApiBaseUrl,
    ].filter(Boolean).join(' ');

    const sharedHeaders = [
      { key: 'X-Content-Type-Options', value: 'nosniff' },
      { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
      { key: 'Permissions-Policy', value: 'camera=(), microphone=(self), geolocation=()' },
      {
        key: 'Strict-Transport-Security',
        value: 'max-age=63072000; includeSubDomains; preload',
      },
      {
        key: 'Content-Security-Policy',
        value: [
          "default-src 'self'",
          "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://www.gstatic.com https://apis.google.com https://www.google.com https://www.gstatic.com/recaptcha/ https://www.google.com/recaptcha/ https://www.googletagmanager.com",
          "style-src 'self' 'unsafe-inline'",
          "img-src 'self' data: blob: https://firebasestorage.googleapis.com https://picsum.photos https://www.gstatic.com https://www.googletagmanager.com",
          "font-src 'self'",
          // `https://apis.google.com` is needed for Firebase Auth's popup
          // resolver — it does a runtime `fetch()` to
          // `apis.google.com/js/api.js` on dashboard load. `apis.google.com`
          // is a bare domain (NOT a subdomain of googleapis.com, despite the
          // similar name), so `https://*.googleapis.com` does not cover it.
          // Without this, the fetch is blocked, Firebase Auth client init
          // stalls, and the dashboard hydrates with a tree that disagrees
          // with the server render → React #418.
          `connect-src ${connectSrc}`,
          "frame-src 'self' https://*.firebaseapp.com https://www.google.com https://www.gstatic.com",
          "media-src 'self' blob: https://firebasestorage.googleapis.com",
          "worker-src 'self' blob:",
          "object-src 'none'",
          "base-uri 'self'",
          "report-uri /api/v1/csp-report",
        ].join('; '),
      },
    ];

    return [
      {
        source: '/(.*)',
        headers: [
          // X-Frame-Options is set in middleware to allow embeds on public prompt pages
          ...sharedHeaders,
        ],
      },
    ];
  },
};

const withBundleAnalyzer = process.env.ANALYZE === 'true'
  ? (await import('@next/bundle-analyzer')).default({ enabled: true })
  : (config) => config;

export default withBundleAnalyzer(nextConfig);


import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** @type {import('next').NextConfig} */
const nextConfig = {
  output: 'standalone',

  // Monorepo: trace files from the workspace root so the standalone output
  // includes the source-consumed shared packages (@vox-pop/web-api,
  // @vox-pop/web-auth, @antiphony/shared).
  outputFileTracingRoot: path.join(__dirname, '../../'),

  typescript: {
    ignoreBuildErrors: false,
  },

  images: {
    remotePatterns: [
      {
        protocol: 'https',
        hostname: 'firebasestorage.googleapis.com',
        port: '',
        pathname: '/v0/b/**',
      },
    ],
  },

  // Security headers for the public capture surface. NOTE: `frame-ancestors`
  // (clickjacking control — `'none'` on every page here, since `prompts.`
  // carries the responder session cookie) is set in src/middleware.ts so the
  // deny header travels with dynamic routes too. The embeddable recorder is a
  // separate cookie-less app (apps/embed). See specs/apps-public-split.md.
  async headers() {
    // The BFF is the single API origin the browser talks to (Stream 4 F7 H) —
    // must match the browser client's `resolveBase` or every call is CSP-blocked.
    const voxPopApiBaseUrl = process.env.NEXT_PUBLIC_VOXPOP_API_BASE_URL;

    const storageBucket = process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET;
    const mediaStorageSrc = storageBucket
      ? `https://storage.googleapis.com/${storageBucket}/`
      : 'https://storage.googleapis.com';

    // The reply path runs Firebase phone-OTP in the browser (responder auth),
    // so connect-src must reach the Identity Toolkit / reCAPTCHA hosts the
    // Firebase Auth SDK calls. In emulator mode it hits localhost instead.
    const emulatorConnectSrc =
      process.env.NEXT_PUBLIC_USE_FIREBASE_EMULATOR === 'true'
        ? [
            'http://localhost:9099', 'http://127.0.0.1:9099',
            'http://localhost:9199', 'http://127.0.0.1:9199',
            'http://localhost:8090', 'http://127.0.0.1:8090',
          ]
        : [];

    const connectSrc = [
      "'self'",
      'https://apis.google.com',
      'https://*.googleapis.com',
      'https://identitytoolkit.googleapis.com',
      'https://securetoken.googleapis.com',
      'https://firebasestorage.googleapis.com',
      'https://www.google.com',
      'https://www.gstatic.com',
      voxPopApiBaseUrl,
      ...emulatorConnectSrc,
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
          "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://www.gstatic.com https://apis.google.com https://www.google.com https://www.gstatic.com/recaptcha/ https://www.google.com/recaptcha/",
          "style-src 'self' 'unsafe-inline'",
          "img-src 'self' data: blob: https://firebasestorage.googleapis.com https://www.gstatic.com",
          "font-src 'self'",
          `connect-src ${connectSrc}`,
          "frame-src 'self' https://*.firebaseapp.com https://www.google.com https://www.gstatic.com",
          // Audio comes back as a signed Storage URL on Antiphony's `embed.url`
          // (the core-api audio proxy was deleted in F7 B).
          `media-src 'self' blob: ${mediaStorageSrc} https://firebasestorage.googleapis.com https://storage.googleapis.com/antiphony-core.firebasestorage.app/ https://storage.googleapis.com/antiphony-dev.firebasestorage.app/ https://storage.googleapis.com/antiphony-dev.appspot.com/`.trim(),
          "worker-src 'self' blob:",
          "object-src 'none'",
          "base-uri 'self'",
          // NOTE: `frame-ancestors` intentionally omitted here — set in
          // middleware.ts (uniformly `'none'`) so the deny header travels with
          // dynamic routes.
          "report-uri /api/csp-report",
        ].join('; '),
      },
    ];

    return [
      {
        source: '/(.*)',
        headers: sharedHeaders,
      },
    ];
  },
};

export default nextConfig;

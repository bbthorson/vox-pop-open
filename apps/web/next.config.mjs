import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

/**
 * Every jose dist layout that is a WebCrypto implementation, newest first.
 *
 * v6 collapsed the runtime-specific builds into one — `dist/webapi` is now the
 * only implementation jose ships, and its exports map has a single
 * unconditional `default` pointing at it. v4 and v5 shipped a Node build
 * (`dist/node/*`, the broken one) alongside `dist/browser` (WebCrypto), which
 * is the layout the pin below was written against and which
 * `@atproto/jwk-jose`'s nested jose@5 still has.
 */
const JOSE_WEBCRYPTO_ENTRIES = [
  ['dist', 'webapi', 'index.js'], // jose >= 6
  ['dist', 'browser', 'index.js'], // jose 4.x / 5.x
];

/**
 * Absolute path to `jose`'s WebCrypto build — the one the Cloudflare server
 * bundle must use. See the webpack hook below for why.
 *
 * Resolved through `jose/package.json` (the only subpath besides `.` that
 * jose's exports map exposes) and then joined by hand, because the dist entry
 * is NOT an exported subpath — a deep import would be refused, while a webpack
 * alias to a resolved absolute path is not subject to exports at all.
 *
 * Throws rather than falling back: a jose upgrade that moves this file would
 * otherwise silently reinstate the production breakage this exists to prevent.
 * That is not hypothetical — the v4 → v6 bump moved it, and this threw.
 */
function joseWebcryptoEntry() {
  const joseRoot = path.dirname(require.resolve('jose/package.json'));

  for (const segments of JOSE_WEBCRYPTO_ENTRIES) {
    const entry = path.join(joseRoot, ...segments);
    if (fs.existsSync(entry)) return entry;
  }

  throw new Error(
    `Cannot pin jose to its WebCrypto build: none of ` +
      `${JOSE_WEBCRYPTO_ENTRIES.map((s) => path.join(...s)).join(', ')} exist under ${joseRoot}. ` +
      "jose's dist layout changed — update JOSE_WEBCRYPTO_ENTRIES in " +
      'apps/web/next.config.mjs before shipping to Cloudflare.',
  );
}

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
        // Avatars written before the R2 move (§ 8.3). Kept alongside the R2
        // pattern below rather than replaced: the rewrite filters on our bucket
        // host, and `users.avatar_url` may legitimately hold URLs this app did
        // not author, so the old host has to keep rendering.
        protocol: 'https',
        hostname: 'firebasestorage.googleapis.com',
        port: '',
        pathname: '/v0/b/**',
      },
      {
        // Where avatars are written now — the public R2 custom domain. Must
        // match `AVATAR_PUBLIC_BASE_URL` on the BFF, which is the value baked
        // into every row it writes.
        protocol: 'https',
        hostname: 'avatars.voxpop.audio',
        port: '',
        pathname: '/**',
      },
    ],
  },

  // The `firebase-admin` IgnorePlugin that used to sit here is **gone**, and
  // its absence is the point.
  //
  // PR-F3b stage 5 got the SDK out of every production code path, but three
  // dev/test routes still held a dynamic `await import('firebase-admin')`
  // behind a NODE_ENV guard — and `output: 'standalone'` walks dynamic imports
  // defensively, so the package was traced into
  // `.next/standalone/node_modules/firebase-admin/` anyway. The plugin existed
  // to un-trace it.
  //
  // Drift #8 (2026-08-15) removed the imports themselves: `apps/web/src` has no
  // reference to `firebase-admin` at all, in any branch of any guard, and an
  // ESLint rule with no exemptions keeps it that way. There is nothing left for
  // the tracer to find, so a build-time suppression would only hide a
  // regression that the lint rule should be shouting about.
  webpack: (config, { isServer }) => {
    // ── Cloudflare only: pin `jose` to its WebCrypto build ──────────────────
    //
    // jose 4.x and 5.x ship two implementations, and their exports map has a
    // `workerd` condition pointing at the WebCrypto one. That condition never
    // fires for us: WEBPACK resolves `jose` during `next build`, under the
    // `require` condition, so the Node build is baked into the server bundle
    // long before `opennextjs-cloudflare` runs. OpenNext bundles an
    // already-resolved graph.
    //
    // The Node build signs with `node:crypto` KeyObjects, and workerd's
    // `nodejs_compat` only half-supports them: it GENERATES an EC keypair
    // happily, then rejects the result at the signing call with
    //   TypeError: The "options.key" property must be of type string or an
    //   instance of ArrayBuffer, Buffer, TypedArray, DataView, or Object.
    //   Received an instance of PrivateKeyObject
    // which `@atproto/jwk` catches and rethrows as the far less helpful
    // `JwtCreateError: Unable to create JWT`.
    //
    // That took out Bluesky login on the Worker (every DPoP proof is signed
    // this way, so `authorize-login` 502'd on every handle) and it sits on the
    // session path too — `packages/bff-client/session-verifier.ts` verifies the
    // BFF-signed session JWT through the same library.
    //
    // Note this is invisible to a local `next build`, to `npm test`, and to the
    // App Hosting deploy: all three run on real Node, where the Node build is
    // correct and faster. Only workerd cares.
    //
    // ## Why this survives the jose v6 bump
    //
    // v6 collapsed the two implementations into one — our own jose now has no
    // Node build to resolve to, so for first-party imports this alias is a
    // no-op. It stays because `@atproto/jwk-jose` pins `jose@^5.2.0` and gets
    // its own nested v5 install, which still has the dual layout. A webpack
    // `resolve.alias` is keyed on the REQUEST, not the issuer, so this one
    // catches that import too — which is how it fixed Bluesky login in the
    // first place, and why deleting it as "obsolete under v6" would reopen the
    // bug. `next.config.test.mts` pins that premise so it fails loudly if
    // atproto ever dedupes onto a single WebCrypto build.
    //
    // The side effect is that atproto's DPoP signing runs against OUR jose
    // rather than its own — v4 before the bump, v6 after. It uses only
    // `importJWK`/`exportJWK`/`SignJWT`/`jwtVerify`/`generateKeyPair`, all
    // source-compatible across both, and it was already resolving to a
    // WebCrypto build (v4's `dist/browser`), so `CryptoKey`-vs-`KeyObject` —
    // the one sharp edge in v6 — was already the status quo on this path.
    //
    // `jose$` (exact match, not prefix) because the only consumers import the
    // package root. Scoped to `isServer`: the client bundle already resolves
    // through the `browser` condition, and middleware through `edge-light`.
    if (isServer && process.env.NEXT_BUILD_TARGET === 'cloudflare') {
      config.resolve.alias = {
        ...config.resolve.alias,
        jose$: joseWebcryptoEntry(),
      };
    }

    return config;
  },

  // The in-app Scalar API viewer was retired in favor of the canonical
  // open-core docs site (apps/web is an example app on the open core, not
  // the docs home). The open core graduated to the standalone Antiphony repo,
  // which owns its docs at docs.antiphony.dev. Redirect the legacy `/docs`
  // path — and any internal links still pointing at it — out to that site.
  // Mirrors the `APP_CONFIG.DOCS_URL` default; keep the two in sync.
  async redirects() {
    const docsUrl = process.env.NEXT_PUBLIC_DOCS_URL || 'https://docs.antiphony.dev';
    return [
      { source: '/docs', destination: docsUrl, permanent: false },
      { source: '/docs/:path*', destination: docsUrl, permanent: false },
      // Backward compatibility: redirect legacy /dashboard paths to the root /
      { source: '/dashboard', destination: '/', permanent: false },
      { source: '/dashboard/:path*', destination: '/:path*', permanent: false },
    ];
  },

  async headers() {
    // CSP `connect-src` allowlist. The BFF origin (NEXT_PUBLIC_VOXPOP_API_BASE_URL)
    // is appended dynamically so the policy stays aligned with the browser client's
    // `resolveBase` — the two must move together, or every API call in the app is
    // CSP-blocked. Stream 4 F7 H repointed BOTH from core-api to the BFF; core-api
    // is no longer reachable from the browser at all.
    const voxPopApiBaseUrl = process.env.NEXT_PUBLIC_VOXPOP_API_BASE_URL;
    // Same deal for the telephony service (`@vox-pop/telephony`, a Cloudflare
    // Worker at telephony.voxpop.audio since its Cloud Run service was deleted
    // 2026-08-19):
    // the Settings → call-forwarding flow calls it cross-origin from the
    // browser via `telephonyApi` (client.ts's TELEPHONY_BASE), so its origin
    // must be in `connect-src` or every setup/verify/lookup request is blocked
    // before it leaves the page. Keep this in sync with
    // `NEXT_PUBLIC_TELEPHONY_BASE_URL` where the deploy sets it — that was
    // `apphosting.web.yaml` and is now `apps/web/wrangler.jsonc` vars; same env
    // var either way, which is why it's read here rather than hardcoded. When unset the client
    // falls back to same-origin, which `'self'` already covers.
    const telephonyBaseUrl = process.env.NEXT_PUBLIC_TELEPHONY_BASE_URL;

    // Scope the GCS `media-src` allowance to OUR bucket (least privilege)
    // rather than all of `storage.googleapis.com`. Signed-URL paths are
    // `/<bucket>/<object>`, so the bucket name is the first path segment.
    // The TRAILING SLASH is required: a CSP source whose path ends in `/`
    // matches by prefix (so `/<bucket>/prompts/x.webm` matches), whereas one
    // without it matches the path EXACTLY — which would block every object.
    // Falls back to the bare host if the (normally required) bucket env is
    // unset, so playback never breaks in a misconfigured dev build.
    const storageBucket = process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET;
    const mediaStorageSrc = storageBucket
      ? `https://storage.googleapis.com/${storageBucket}/`
      : 'https://storage.googleapis.com';
    // Antiphony's origin, and it belongs in `media-src` because since its
    // contract 0.5.0 `AudioEmbedView.url` IS its audio proxy
    // (`…/api/v1/audio?url=blobs/{app}/{cid}`) rather than a signed GCS URL.
    // Every `<audio src>` in the inbox points here, so an origin missing from
    // `media-src` blocks playback outright — which is exactly how this broke:
    // the list below outlived the signed-URL model it was written for.
    //
    // `media-src` ONLY. Nothing in the browser `fetch()`es Antiphony — reply
    // downloads stream through the BFF's `/api/v1/media/{token}`, which is
    // already covered by `connect-src` — and the audio route sends no CORS
    // headers, so a `connect-src` entry would grant a capability that does not
    // work anyway.
    const antiphonyBaseUrl = process.env.NEXT_PUBLIC_ANTIPHONY_BASE_URL;
    // Local Firebase emulators: when emulator mode is on, the client SDK hits
    // localhost (auth :9099, firestore :8080, storage :9199) instead of the
    // production `*.googleapis.com` hosts, so connect-src must allow them or
    // client-side auth/data is CSP-blocked. Gated on the emulator flag — this
    // is never true in a production build. (core-api :8090 is already covered
    // via coreApiBaseUrl above.)
    const emulatorConnectSrc =
      process.env.NEXT_PUBLIC_USE_FIREBASE_EMULATOR === 'true'
        ? [
            'http://localhost:9099', 'http://127.0.0.1:9099',
            'http://localhost:8080', 'http://127.0.0.1:8080',
            'http://localhost:9199', 'http://127.0.0.1:9199',
            'http://localhost:5001', 'http://127.0.0.1:5001',
            'ws://localhost:8080', 'ws://127.0.0.1:8080',
          ]
        : [];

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
      // Where the edge-injected Cloudflare Web Analytics beacon POSTs to
      // (the script itself is allowed in `script-src` — see the note there).
      'https://cloudflareinsights.com',
      voxPopApiBaseUrl,
      telephonyBaseUrl,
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
          // `static.cloudflareinsights.com` is NOT in any bundle — Cloudflare
          // Web Analytics injects the beacon <script> at the EDGE, after this
          // header is written, so it appears only on the deployed Worker and
          // never in a local `next build`. Without this source every page load
          // on inbox.voxpop.audio logs a script-src violation and files a
          // report at /api/v1/csp-report. The matching `connect-src` entry is
          // in `connectSrc` — the beacon POSTs its payload back, and script-src
          // alone would block that half.
          "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://www.gstatic.com https://apis.google.com https://www.google.com https://www.gstatic.com/recaptcha/ https://www.google.com/recaptcha/ https://www.googletagmanager.com https://static.cloudflareinsights.com",
          // `fonts.googleapis.com` (stylesheet) + `fonts.gstatic.com` (the
          // woff2 files it points at) are needed by the three self-contained
          // fallback pages — `global-error.tsx`, `public/404.html`,
          // `public/offline.html`. Those render OUTSIDE the root layout, so
          // they can't use the `next/font` self-hosted Rubik/Arvo the rest of
          // the app does, and link the Google-hosted copies instead. Without
          // these two exact hosts the links are CSP-blocked, the branded
          // fallbacks silently render in Times New Roman, and every one of
          // them files a violation report at `/api/v1/csp-report`.
          "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
          // `avatars.voxpop.audio` is the public R2 bucket avatars moved to
          // (§ 8.3); `firebasestorage.googleapis.com` stays for the rows
          // written before that. Both are needed — see the matching
          // `images.remotePatterns` entries and the note there on why the old
          // host cannot simply be swapped out.
          //
          // This value is INLINED AT BUILD TIME, so adding the host here does
          // nothing until apps/web is rebuilt and deployed. That ordering is
          // load-bearing: rewriting `users.avatar_url` to the new origin before
          // this ships would CSP-block every avatar, and — § 8.3's first trap —
          // a row pointing at a blocked host still validates, so nothing would
          // error and there would be no failing read to alert on.
          "img-src 'self' data: blob: https://firebasestorage.googleapis.com https://avatars.voxpop.audio https://picsum.photos https://www.gstatic.com https://www.googletagmanager.com",
          "font-src 'self' https://fonts.gstatic.com",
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
          // Audio comes from Antiphony's audio PROXY (`antiphonyBaseUrl`
          // above), not from a signed Storage URL. That changed in Antiphony
          // 0.5.0 — the proxy streams the bytes because R2 bindings cannot mint
          // presigned URLs — and the three `antiphony-*` GCS buckets that used
          // to be listed here are gone with it: the blobs moved to R2 by Super
          // Slurper and Antiphony's Firebase/GCS adapters were deleted
          // outright, so nothing can emit those origins any more.
          //
          // `mediaStorageSrc` (our own bucket) and
          // `firebasestorage.googleapis.com` stay, for the legacy Vox Pop
          // replies still carrying tokenized Storage URLs and for the local
          // Antiphony stub's seed audio. See `specs/signed-url-migration.md`.
          `media-src 'self' blob: ${mediaStorageSrc} https://firebasestorage.googleapis.com ${antiphonyBaseUrl ?? ''}`.trim(),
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


import { defineConfig } from 'astro/config';
import cloudflare from '@astrojs/cloudflare';
import react from '@astrojs/react';
import tailwind from '@astrojs/tailwind';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadEnv } from 'vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const mode = process.env.NODE_ENV === 'production' ? 'production' : 'development';

/**
 * Every `NEXT_PUBLIC_*` var read by this app or by the workspace packages it
 * pulls in (`@vox-pop/bff-client`, `@vox-pop/web-auth`). Kept explicit rather than
 * "whatever is in the environment" so a stray shell var can never be inlined
 * into a public bundle — the allowlist IS the client-visible surface.
 *
 * Regenerate with:
 *   grep -rho 'process\.env\.NEXT_PUBLIC_[A-Z0-9_]*' packages/bff-client \
 *     packages/web-auth apps/public/src | sort -u
 *
 * ⚠️ That grep OVER-APPROXIMATES: it scans all of `web-auth`, but this app only
 * imports part of it. Since #797 the responder phone-OTP flow here runs on the
 * HTTP adapter (`lib/auth/http-otp-adapter`) against the BFF, and nothing in
 * the import graph reaches `lib/firebase/client` — so the six
 * `NEXT_PUBLIC_FIREBASE_*` keys the grep still reports are dead for this app
 * and are deliberately absent below. Verified against a production build: no
 * Firebase SDK in `dist/` (no `identitytoolkit`/`firebaseapp.com`), and no
 * `SessionVerifier` — the other reader of `NEXT_PUBLIC_FIREBASE_PROJECT_ID`,
 * via `bff-client/session-verifier`, which is likewise tree-shaken out.
 *
 * apps/web is unaffected: it imports `lib/firebase/client` directly and gets
 * these vars through its own Next build. (They came from `apphosting.web.yaml`
 * when this was written; App Hosting is retired and they now come from
 * `apps/web/wrangler.jsonc` vars.)
 *
 * If the Firebase client SDK ever comes back to THIS app, re-add the keys here
 * in the same change — Vite rewrites bare `process.env` to `{}`, so without an
 * entry the config silently reads `undefined` rather than failing loudly.
 */
const PUBLIC_ENV_KEYS = [
  'NEXT_PUBLIC_APP_DOMAIN',
  'NEXT_PUBLIC_APP_NAME',
  'NEXT_PUBLIC_BASE_URL',
  'NEXT_PUBLIC_DEFAULT_ORG_ID',
  'NEXT_PUBLIC_DEFAULT_ORG_NAME',
  'NEXT_PUBLIC_DEFAULT_ORG_SLUG',
  // The landing-hero live demo (components/features/landing/DemoEmbed.astro).
  // Read at BUILD time by a prerendered page — but still needs to be here:
  // without the entry the `define` map never substitutes it, Vite's bare
  // `process.env` → `{}` rewrite wins, and the demo silently never renders.
  'NEXT_PUBLIC_DEMO_HANDLE',
  'NEXT_PUBLIC_DEMO_PROMPT_ID',
  'NEXT_PUBLIC_DOCS_URL',
  'NEXT_PUBLIC_EMBED_BASE_URL',
  // No NEXT_PUBLIC_FIREBASE_* here — see the note above about regenerating.
  'NEXT_PUBLIC_INBOX_BASE_URL',
  'NEXT_PUBLIC_MARKETING_URL',
  'NEXT_PUBLIC_NOREPLY_EMAIL',
  'NEXT_PUBLIC_PUBLIC_BASE_URL',
  'NEXT_PUBLIC_SALES_EMAIL',
  'NEXT_PUBLIC_SUPPORT_EMAIL',
  'NEXT_PUBLIC_TELEPHONY_BASE_URL',
  'NEXT_PUBLIC_USE_FIREBASE_EMULATOR',
  'NEXT_PUBLIC_VOXPOP_API_BASE_URL',
];

/**
 * Build-time inlining of the `NEXT_PUBLIC_*` config, replacing what Next's
 * DefinePlugin used to do.
 *
 * `packages/bff-client/config/app.ts` and `packages/web-auth` are shared with
 * apps/web (still Next), so they read `process.env.NEXT_PUBLIC_*` literals and
 * must keep doing so — Next only inlines the literal form. Vite does NOT: it
 * rewrites bare `process.env` to `{}` in the client bundle, which silently
 * turned every one of these into `undefined`. That took the browser's BFF base
 * down to the relative `/api/v1` (so reply capture, OTP auth and prompt reads
 * all hit this origin, which serves no such route) and pinned
 * `APP_CONFIG.BASE_URL` to its `http://localhost:3000` fallback.
 *
 * Defining the full-length `process.env.NEXT_PUBLIC_X` keys wins over Vite's
 * bare `process.env` rewrite (longer keys are substituted first), so every
 * listed var resolves to a real string. Unset keys deliberately become `''`
 * rather than staying literal: `''` is falsy, so the `|| 'default'` fallbacks
 * in config/app.ts still fire, and `=== 'true'` checks still read false.
 */
const publicEnv = loadEnv(mode, __dirname, 'NEXT_PUBLIC_');
const define = Object.fromEntries(
  PUBLIC_ENV_KEYS.map((key) => [
    `process.env.${key}`,
    JSON.stringify(publicEnv[key] ?? ''),
  ]),
);

/*
 * The Firebase-web-config build guard that used to live here has been removed.
 *
 * It hard-failed a Workers Builds deploy (and warned elsewhere) when any
 * `NEXT_PUBLIC_FIREBASE_*` var was unset, on the premise that "the responder
 * phone-OTP flow cannot initialize, so the reply path dead-ends at sign-in."
 * #797 moved that flow onto the HTTP adapter against the BFF, so this app no
 * longer reads those vars at all (see the PUBLIC_ENV_KEYS note above) — the
 * guard was blocking deploys over a dependency that no longer exists.
 *
 * The silent-failure risk it was written to catch is real and still worth
 * guarding, but it belongs wherever the SDK is actually consumed: apps/web.
 */

/**
 * Server-only config, bridged into `process.env` for local dev.
 *
 * These are deliberately NOT in the `define` map — inlining a secret into a
 * bundle is how they stop being secret. In production they arrive as Workers
 * bindings (`vars` in wrangler.jsonc plus `wrangler secret put`), which
 * Workers auto-populates onto `process.env` under nodejs_compat.
 *
 * `astro dev` has no such mechanism: Vite loads .env files into
 * `import.meta.env`, never `process.env`, so `packages/bff-client` — shared with
 * apps/web, where Next did populate it — read `undefined` and `bffBase()` threw
 * on every `/@handle` request. Copying them across at config load (which runs
 * in plain Node) covers the NODE side. A real environment variable always wins,
 * so `dev:stack` and CI can still override.
 *
 * ⚠️ Since the Astro 7 / @astrojs/cloudflare 14 upgrade this bridge no longer
 * reaches dev SSR: page code runs inside workerd (via @cloudflare/vite-plugin),
 * whose `process.env` is populated from wrangler bindings, not from this Node
 * process. The committed `.dev.vars` carries these keys for that runtime —
 * change the two files together.
 */
const SERVER_ENV_KEYS = [
  'VOXPOP_API_BASE_URL',
  // apps/public's own system-auth secret, plus the legacy shared one it falls
  // back to. This surface reaches exactly `system/rate-limit/check`; the BFF's
  // caller allowlist is what holds it to that once the dedicated secret is
  // provisioned. See `packages/bff-client/system-auth-token.ts`.
  'SYSTEM_AUTH_TOKEN_PUBLIC',
  'SYSTEM_AUTH_TOKEN',
  'SESSION_ENCRYPTION_KEY',
];
const serverEnv = loadEnv(mode, __dirname, SERVER_ENV_KEYS);
for (const key of SERVER_ENV_KEYS) {
  if (process.env[key] === undefined && serverEnv[key] !== undefined) {
    process.env[key] = serverEnv[key];
  }
}

/**
 * Neutralise React's `server-only` marker — but ONLY on the server.
 *
 * `server-only`'s export map is `{ "react-server": "./empty.js", "default":
 * "./index.js" }`, and `index.js` throws on import. Next sets the `react-server`
 * condition for RSC so the marker compiles away; Astro has no such condition, so
 * the throwing branch is what every import resolves to. That makes
 * `@vox-pop/bff-client/server-proxy` — which apps/public genuinely needs for the
 * `[handle]` routes — unimportable, and 500'd every route but `/` in dev.
 *
 * Resolving it to an empty module mirrors what packages/bff-client/vitest.config.ts
 * already does. Scoped to `ssr` so the marker keeps its teeth in the client
 * graph: a browser island that reaches for server-proxy still hits the throwing
 * module instead of silently bundling pino/jose into the page.
 */
function serverOnlyShim() {
  return {
    name: 'vox-pop:server-only-shim',
    enforce: 'pre',
    resolveId(id, _importer, options) {
      if (id !== 'server-only') return null;
      // Vite 6 runs plugins through the Environment API, where `options.ssr` is
      // not always populated — `this.environment.name` is the reliable signal.
      // Treat anything that is not the explicit client graph as server-side.
      const isClient = this.environment?.name === 'client';
      if (options?.ssr || !isClient) {
        return '\0vox-pop:server-only';
      }
      return null;
    },
    load(id) {
      return id === '\0vox-pop:server-only' ? 'export {};' : null;
    },
  };
}

export default defineConfig({
  output: 'server',
  // No sessions in this app, and saying so keeps infrastructure from appearing.
  //
  // @astrojs/cloudflare 13+ configures Astro's session store on Cloudflare KV by
  // default and writes `kv_namespaces: [{ binding: "SESSION" }]` into the
  // wrangler config it generates at build time — which Cloudflare then
  // AUTO-PROVISIONS on deploy. apps/public is a marketing site with no session
  // state anywhere, so that would have silently created (and then required
  // someone to reason about) a KV namespace nothing reads.
  session: false,
  adapter: cloudflare({
    imageService: 'cloudflare',
  }),
  integrations: [
    react(),
    tailwind({
      applyBaseStyles: false,
    }),
  ],
  vite: {
    define,
    plugins: [serverOnlyShim()],
    // Astro 7 bundles SSR with Rolldown, which defaults `platform` to 'node'
    // even when the SSR target is a worker (vitejs/vite#21969). On 'node' it
    // emits an EAGER `createRequire(import.meta.url)` at module scope for CJS
    // interop — and `import.meta.url` is undefined on workerd, so the Worker
    // throws before it starts. 'neutral' emits no such shim.
    build: { rolldownOptions: { platform: 'neutral' } },
    ssr: {
      // Bare node_modules imports are externalized in dev SSR and loaded by Node
      // directly, which resolves `server-only` through its own export map to the
      // throwing `index.js` — before any Vite plugin gets a say. Forcing it
      // through the pipeline is what lets serverOnlyShim() replace it.
      noExternal: ['server-only'],
    },
    /**
     * Dep-optimizer settings, per Vite environment.
     *
     * Since the Astro 7 / @astrojs/cloudflare 14 upgrade, `astro dev` runs SSR
     * inside workerd, and @cloudflare/vite-plugin configures that environment
     * with `optimizeDeps.noDiscovery: false` + `ignoreOutdatedRequests: true`.
     * Those two together are why a LATE-DISCOVERED dependency is fatal here
     * rather than a reload: when the optimizer re-runs it rewrites
     * `node_modules/.vite/deps_ssr` with fresh content-hashed chunk names and
     * deletes the old ones, and the module runner inside workerd — already
     * mid-import against the previous pass — asks for a chunk that no longer
     * exists. Vite normally answers that with "outdated optimized dep, reload";
     * `ignoreOutdatedRequests` turns it into
     *
     *     The file does not exist at ".../deps_ssr/server-BSi1sIAE.js?v=…"
     *     which is in the optimize deps directory.
     *
     * which `astro dev` exits 1 on. Under `npm run dev:stack` that is worse
     * than a dead :3002: `concurrently -k` kills every sibling when any process
     * exits, so apps/public failing to start tore down the BFF and apps/web too
     * — the same blast radius as the ASTRO_DEV_BACKGROUND trap documented in
     * package.json, reached a different way.
     *
     * ── include ───────────────────────────────────────────────────────────
     * These two were the only deps still being discovered late, and NEITHER IS
     * FINDABLE BY THE SCANNER EVEN IN PRINCIPLE: Astro emits both as `import`
     * statements inside VIRTUAL modules — `astro/app/manifest` from
     * `astro/dist/manifest/serialized.js` and `astro/dist/vite-plugin-routes/
     * index.js`, the noop image service from `astro/dist/assets/
     * vite-plugin-assets.js`. The scanner globs files on disk, so a virtual
     * module's imports are invisible to it no matter what `entries` says.
     * `include` is the only lever Vite offers, and pre-declaring them puts both
     * in the FIRST optimizer pass — so there is no second pass, and no deleted
     * chunk for the runner to trip over.
     *
     * ⚠️ Astro-internal specifiers, so an Astro upgrade can move them. That
     * fails LOUDLY and names this list ("Failed to resolve dependency: <x>,
     * present in 'optimizeDeps.include'"), it does not regress silently.
     * Re-derive with `rm -rf apps/public/node_modules/.vite` and
     * `DEBUG=vite:deps npm run dev -w @vox-pop/public`: every
     * `new dependencies found:` line printed AFTER `dependencies optimized`
     * belongs here.
     *
     * ── entries ───────────────────────────────────────────────────────────
     * Astro's own `entries` glob for these two environments covers every
     * `.jsx`/`.tsx`/`.astro` file under `src/` — which matches `*.test.tsx`
     * too, so the scanner followed the component tests and pre-bundled
     * `vitest`, `@testing-library/react` and `@testing-library/user-event`
     * into both the browser bundle AND the workerd SSR bundle. Nothing imports
     * them at runtime; it is ~1s of cold-start work per environment plus a
     * standing hazard, since a test importing something workerd cannot bundle
     * would break `astro dev` for a reason that has nothing to do with the app.
     * `entries` arrays concatenate rather than replace, so a negative pattern
     * is how the tests come back out.
     */
    environments: {
      ssr: {
        optimizeDeps: {
          include: ['astro/app/manifest', 'astro/assets/services/noop'],
          entries: ['!**/*.test.{ts,tsx}'],
        },
      },
      client: {
        optimizeDeps: {
          entries: ['!**/*.test.{ts,tsx}'],
        },
      },
    },
    resolve: {
      alias: {
        // ── pino → its browser build, for workerd ────────────────────────────
        //
        // `packages/bff-client/logger.ts` imports `pino`, and apps/public pulls
        // it in three ways (`/api/csp-report` directly, plus `rate-limit.ts` and
        // `server-proxy-timing.ts`). pino's main build is CJS and `require()`s
        // `node:os`, which workerd will not serve to a `require` call — the
        // Worker throws `Calling \`require\` for "node:os" in an environment that
        // doesn't expose the \`require\` function` on the first SSR request.
        //
        // pino ships `browser.js` for exactly this: same `pino()` factory, same
        // named export, console transport, no node builtins. wrangler/esbuild
        // picks it up automatically via the legacy `browser` field, which is why
        // the BFF runs pino on workerd without help; Vite's SSR resolver does
        // not, so it is named explicitly here.
        //
        // Structured JSON output is preserved — this changes the transport, not
        // the log shape.
        'pino': path.resolve(__dirname, '../../node_modules/pino/browser.js'),
        'shared': path.resolve(__dirname, '../../packages/shared'),
        // `@vox-pop/bff-client` and `@vox-pop/web-auth` are consumed from SOURCE:
        // `main: index.ts`, no `exports` map. Node therefore cannot resolve
        // their subpaths at all (`require.resolve('@vox-pop/bff-client/config/app')`
        // → MODULE_NOT_FOUND — extensionless `.ts` with no exports map), so any
        // import Astro didn't route through the tsconfig `paths` alias fell back
        // to the package root, whose barrel drags in `server-only`. That threw
        // "cannot be imported from a Client Component module" and 500'd every
        // route except `/` in dev. Aliasing here resolves the subpaths directly
        // and keeps dev and build on one resolution path.
        '@vox-pop/bff-client': path.resolve(__dirname, '../../packages/bff-client'),
        '@vox-pop/web-auth': path.resolve(__dirname, '../../packages/web-auth'),
      },
    },
  },
});

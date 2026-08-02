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
 * pulls in (`@vox-pop/web-api`, `@vox-pop/web-auth`). Kept explicit rather than
 * "whatever is in the environment" so a stray shell var can never be inlined
 * into a public bundle — the allowlist IS the client-visible surface.
 *
 * Regenerate with:
 *   grep -rho 'process\.env\.NEXT_PUBLIC_[A-Z0-9_]*' packages/web-api \
 *     packages/web-auth apps/public/src | sort -u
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
  'NEXT_PUBLIC_FIREBASE_API_KEY',
  'NEXT_PUBLIC_FIREBASE_APP_ID',
  'NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN',
  'NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID',
  'NEXT_PUBLIC_FIREBASE_PROJECT_ID',
  'NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET',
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
 * `packages/web-api/config/app.ts` and `packages/web-auth` are shared with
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

/**
 * Make a missing Firebase web config LOUD.
 *
 * These are the only client-visible vars with no safe default — the rest fall
 * back to a sensible URL in config/app.ts. Absent, the app builds and every
 * page renders, but the responder phone-OTP flow cannot initialize, so the
 * reply path dead-ends at sign-in. That is exactly the silent-failure shape
 * this config exists to prevent, so it gets said out loud at build time.
 *
 * HARD FAILURE ON A WORKERS BUILDS DEPLOY, a warning everywhere else.
 *
 * This used to warn everywhere, on the reasoning that "a marketing-only deploy
 * is legitimate and shouldn't be blocked on the capture surface's secrets."
 * That reasoning predates the consolidation: apps/public now serves the
 * marketing apex AND the capture surface from one deploy, so a marketing-only
 * deploy is not a thing that exists — every build here is also the reply path.
 *
 * The move to Workers Builds is what makes this urgent. These values used to
 * come from GitHub Actions secrets; they now come from build variables set in
 * the Cloudflare dashboard, and a deploy-path migration is exactly when such a
 * thing gets forgotten. The failure mode is silent: the site builds green,
 * every page renders, and the reply flow dead-ends at sign-in.
 *
 * Still only a warning off the deploy path, so a contributor without the
 * Firebase config can build and work on the marketing pages.
 */
const missingFirebase = PUBLIC_ENV_KEYS.filter(
  (key) => key.startsWith('NEXT_PUBLIC_FIREBASE_') && !publicEnv[key],
);
if (mode === 'production' && missingFirebase.length > 0) {
  // WORKERS_CI is set only by Workers Builds — i.e. only on a real deploy.
  //
  // Deliberately NOT keyed on the generic `CI`: `astro check` (the typecheck
  // job) evaluates this config with NODE_ENV=production, so a `CI` gate turned
  // every CI run red instead of guarding the deploy. Verified by running
  // `CI=true npm run typecheck -w @vox-pop/public`.
  const isDeploy = process.env.WORKERS_CI === '1';
  const detail =
    `Missing: ${missingFirebase.join(', ')}\n` +
    `    Set these as Workers Builds "Build variables and secrets" on the\n` +
    `    vox-pop-marketing Worker (Settings -> Build). See apps/public/README.md.`;

  if (isDeploy) {
    throw new Error(
      `\n\n❌ [vox-pop] Refusing to build without the Firebase web config.\n\n` +
        `    Responder phone-OTP cannot initialize, so the reply path would\n` +
        `    dead-end at sign-in — on a site that would otherwise look fine.\n` +
        `    ${detail}\n`,
    );
  }

  console.warn(
    `\n⚠️  [vox-pop] Building WITHOUT the Firebase web config — responder phone-OTP will not work.\n` +
      `    ${detail}\n` +
      `    (Not a Workers Builds deploy, so this is a warning only.)\n`,
  );
}

/**
 * Server-only config, bridged into `process.env` for local dev.
 *
 * These are deliberately NOT in the `define` map — inlining a secret into a
 * bundle is how they stop being secret. In production they arrive as Workers
 * bindings (`vars` in wrangler.jsonc plus `wrangler secret put`), which
 * Workers auto-populates onto `process.env` under nodejs_compat.
 *
 * `astro dev` has no such mechanism: Vite loads .env files into
 * `import.meta.env`, never `process.env`, so `packages/web-api` — shared with
 * apps/web, where Next did populate it — read `undefined` and `bffBase()` threw
 * on every `/@handle` request. Copying them across at config load (which runs
 * in plain Node) restores dev parity. A real environment variable always wins,
 * so `dev:stack` and CI can still override.
 */
const SERVER_ENV_KEYS = [
  'VOXPOP_API_BASE_URL',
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
 * `@vox-pop/web-api/server-proxy` — which apps/public genuinely needs for the
 * `[handle]` routes — unimportable, and 500'd every route but `/` in dev.
 *
 * Resolving it to an empty module mirrors what packages/web-api/vitest.config.ts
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
    ssr: {
      // Bare node_modules imports are externalized in dev SSR and loaded by Node
      // directly, which resolves `server-only` through its own export map to the
      // throwing `index.js` — before any Vite plugin gets a say. Forcing it
      // through the pipeline is what lets serverOnlyShim() replace it.
      noExternal: ['server-only'],
    },
    resolve: {
      alias: {
        'shared': path.resolve(__dirname, '../../packages/shared'),
        // `@vox-pop/web-api` and `@vox-pop/web-auth` are consumed from SOURCE:
        // `main: index.ts`, no `exports` map. Node therefore cannot resolve
        // their subpaths at all (`require.resolve('@vox-pop/web-api/config/app')`
        // → MODULE_NOT_FOUND — extensionless `.ts` with no exports map), so any
        // import Astro didn't route through the tsconfig `paths` alias fell back
        // to the package root, whose barrel drags in `server-only`. That threw
        // "cannot be imported from a Client Component module" and 500'd every
        // route except `/` in dev. Aliasing here resolves the subpaths directly
        // and keeps dev and build on one resolution path.
        '@vox-pop/web-api': path.resolve(__dirname, '../../packages/web-api'),
        '@vox-pop/web-auth': path.resolve(__dirname, '../../packages/web-auth'),
      },
    },
  },
});

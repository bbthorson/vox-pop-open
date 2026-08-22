import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * Vite config for apps/embed.
 *
 * Build emits a static SPA to `dist/` which Cloudflare Pages serves as plain
 * assets — no Worker, no adapter (see `wrangler.jsonc`). No SSR: the browser
 * fetches prompt data from the Vox Pop BFF at runtime over CORS.
 *
 * Note on `shared/*` paths: the only consumer in this app is a
 * type-only import (`import type { ProfileView, PromptView } from
 * 'shared/types'`) which TypeScript resolves via tsconfig's `paths`
 * mapping and then erases at compile time, so no runtime alias is
 * needed. If a value import ever appears, add a `resolve.alias`
 * entry mirroring the tsconfig path.
 */
export default defineConfig({
    plugins: [react()],
    resolve: {
        /**
         * Preact, aliased in over React — a ~50 kB gzip saving on a bundle
         * whose own application code is 4 kB.
         *
         * This app is a chrome-less recorder in a 340–480px iframe that a
         * creator's site loads on every page view; React + react-dom was 60 kB
         * gzip of the 127 kB total, for `useState`/`useEffect`/`useRef`/
         * `useCallback` and nothing else (the React 19 surface — Actions,
         * `use()`, RSC — is entirely unused here and in @vox-pop/brand-ui).
         *
         * Scoped to THIS app deliberately. `@vox-pop/brand-ui` keeps its React
         * peer dependency and apps/web + apps/public keep real React; the alias
         * only rewrites what goes into this bundle, so nothing about the shared
         * package changes.
         *
         * `react-dom/client` resolves through `preact/compat` (which re-exports
         * `createRoot`), so main.tsx needs no change.
         */
        alias: {
            react: 'preact/compat',
            'react-dom': 'preact/compat',
            'react-dom/client': 'preact/compat/client',
            'react/jsx-runtime': 'preact/jsx-runtime',
            'react/jsx-dev-runtime': 'preact/jsx-dev-runtime',
        },
    },
    server: {
        // Default Vite port — also the origin we add to core-api's
        // ALLOWED_ORIGINS for local dev. Bump here = bump there.
        port: 5173,
    },
    build: {
        // Output to `dist/` — referenced by `assets.directory` in
        // wrangler.jsonc, which `wrangler deploy` uploads as the Worker's
        // static assets.
        outDir: 'dist',
        // Modest bundle target: the embed is intentionally small.
        // Modern evergreen browsers only; we don't ship the embed
        // to IE11 / pre-2022 Safari.
        target: 'es2022',
    },
});

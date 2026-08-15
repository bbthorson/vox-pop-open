import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import path from 'path';

/**
 * `.wasm` imports, as modules.
 *
 * The OG card renderer imports satori's yoga and resvg's binary directly; in
 * the real build the Cloudflare adapter's loader turns those into
 * `WebAssembly.Module`s. Vitest has no such loader, so the same import would
 * resolve to an asset URL string and the renderer would fail in a way that
 * tells you nothing about your code.
 *
 * Compiling from the file at import time mirrors what the adapter does in dev
 * (`cloudflare-module-loader.js`), and keeps `render-card.ts` under test
 * unmodified — no test-only branch inside the module.
 */
function wasmAsModule() {
    return {
        name: 'vox-pop:wasm-as-module',
        enforce: 'pre' as const,
        load(id: string) {
            if (!id.endsWith('.wasm')) return null;
            return [
                "import { readFileSync } from 'node:fs';",
                `const wasmModule = new WebAssembly.Module(readFileSync(${JSON.stringify(id)}));`,
                'export default wasmModule;',
            ].join('\n');
        },
    };
}

export default defineConfig({
    plugins: [react(), wasmAsModule()],
    test: {
        environment: 'jsdom',
        globals: true,
        setupFiles: './src/test/setup.ts',
        server: {
            deps: {
                // Force the wasm-carrying packages through Vite's pipeline.
                // Vitest externalizes node_modules for SSR by default, which
                // hands `satori/yoga.wasm` straight to Node — and Node reads a
                // .wasm file as an ES module whose imports it then tries to
                // resolve as packages ("Cannot find package 'a'"). Inlining
                // lets `wasmAsModule` above see them.
                inline: ['satori', '@resvg/resvg-wasm'],
            },
        },
        exclude: ['**/node_modules/**', '**/dist/**', '**/.next/**'],
        alias: {
            '@': path.resolve(__dirname, './src'),
            // Resolve the source-consumed packages to their TS source so tests
            // don't depend on a freshly built dist. Mirrors apps/web.
            '@vox-pop/ui': path.resolve(__dirname, '../../packages/ui/src'),
            '@vox-pop/shared': path.resolve(__dirname, '../../packages/shared'),
            'shared': path.resolve(__dirname, '../../packages/shared'),
            // Ditto — and load-bearing for subpath imports like
            // `@vox-pop/bff-client/config/app`. The package is consumed from
            // source (`main: index.ts`, no `exports` map), so without this the
            // subpath only resolves through the workspace symlink in the
            // repo-root node_modules, which is keyed to a single checkout.
            '@vox-pop/bff-client': path.resolve(__dirname, '../../packages/bff-client'),
            '@vox-pop/web-auth': path.resolve(__dirname, '../../packages/web-auth'),
        },
    },
});

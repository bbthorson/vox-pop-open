import path from 'path';
import { reactPreset } from '../../vitest-config/react';
import { sharedExclude } from '../../vitest-config/aliases';

/**
 * Vite externalizes node_modules for SSR by default, which hands
 * `satori/layout.wasm` straight to Node — and Node reads a .wasm file as an ES
 * module whose imports it then tries to resolve as packages ("Cannot find
 * package 'a'"). Inlining those deps below lets this plugin see them first.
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

export default reactPreset({
    plugins: [wasmAsModule()],
    resolve: {
        alias: {
            '@': path.resolve(__dirname, './src'),
        },
    },
    test: {
        setupFiles: './src/test/setup.ts',
        exclude: [...sharedExclude, '**/.next/**', 'e2e/**'],
        server: {
            deps: {
                inline: ['satori', '@resvg/resvg-wasm'],
            },
        },
    },
});

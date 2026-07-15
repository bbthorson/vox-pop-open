import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';
import reactHooks from 'eslint-plugin-react-hooks';

/**
 * ESLint 9 flat config for apps/embed — the standalone Vite + React SPA that
 * serves the chrome-less recorder iframe (embed.voxpop.audio). Deliberately
 * lighter than apps/public's Next config: no `next/core-web-vitals` (this is a
 * static Vite bundle, not a Next app) and no firebase-admin purity guard (the
 * embed is anonymous and never touches any Firebase SDK). Just the JS +
 * TypeScript recommended sets plus the rules-of-hooks checks.
 *
 * Recommended sets are spread in as top-level entries (same style as
 * apps/public). Use react-hooks' `recommended-latest` — it's the flat-config
 * entry (`plugins` is an object); the plain `recommended` export is still the
 * legacy eslintrc shape (`plugins` as a string array) and crashes flat config.
 */
export default tseslint.config(
    { ignores: ['dist/', 'node_modules/'] },
    js.configs.recommended,
    ...tseslint.configs.recommended,
    reactHooks.configs['recommended-latest'],
    {
        files: ['src/**/*.{ts,tsx}'],
        languageOptions: {
            ecmaVersion: 2022,
            globals: globals.browser,
        },
        rules: {
            '@typescript-eslint/no-unused-vars': ['warn', {
                argsIgnorePattern: '^_',
                varsIgnorePattern: '^_',
                caughtErrorsIgnorePattern: '^_',
            }],
        },
    },
);

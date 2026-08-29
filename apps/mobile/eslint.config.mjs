import js from '@eslint/js';
import reactHooks from 'eslint-plugin-react-hooks';
import tseslint from 'typescript-eslint';
import voxPop from '../../eslint-rules/index.mjs';

/**
 * ESLint config for `@vox-pop/mobile`.
 *
 * Beyond the usual TS/hooks rules, this file carries the **import firewall**
 * that makes source-importing from `packages/*` safe.
 *
 * `tsconfig.json` maps `@vox-pop/bff-client/*`, `@vox-pop/web-auth/*` and
 * `@vox-pop/ui/*` so mobile can reuse the pure, platform-agnostic halves of
 * those packages — the Zod view adapters, the auth port, `get-initials`. Those
 * mappings are wide because TypeScript path mapping has no way to expose one
 * file and hide its sibling. The other half of each package is written for a
 * browser running Next.js: it imports the Firebase **JS** SDK, `next/*`,
 * `firebase-admin`, or the DOM. Any of those resolve happily at typecheck time
 * and then blow up in Hermes — or, worse, quietly pull an entire second auth
 * client into the bundle.
 *
 * Since identity phase 4 the firewall also bans `@react-native-firebase/auth`
 * outright. The app authenticates with the session JWT in
 * `src/auth/session-store.ts`; a reintroduced Firebase auth client would be a
 * second session nothing on the server accepts (`sessionVerifier` stopped taking
 * ID tokens in the same phase).
 *
 * So the rules below are the enforcement half of that arrangement: **a path
 * mapping in tsconfig is not permission to import anything under it.** What is
 * allowed is listed in README.md § Import firewall; everything else in those
 * packages is denied here.
 *
 * The second firewall is `react-native`'s styling primitives — see the
 * `no-restricted-imports` block on `View`/`Text`/etc. below.
 */

/** Node's globals, for the build scripts and config files that run under it. */
const nodeGlobals = {
    console: 'readonly',
    process: 'readonly',
    URL: 'readonly',
    Buffer: 'readonly',
    __dirname: 'readonly',
    module: 'writable',
    require: 'readonly',
};

/**
 * React Native's runtime globals. Hermes is not Node and not a browser; it
 * provides a curated subset (a fetch/XHR polyfill, timers, `__DEV__`). Listing
 * them by hand rather than pulling in `globals` keeps it honest about which
 * environment this code actually runs in — `localStorage` and `document` are
 * absent on purpose.
 */
const reactNativeGlobals = {
    console: 'readonly',
    process: 'readonly',
    __DEV__: 'readonly',
    fetch: 'readonly',
    Request: 'readonly',
    Response: 'readonly',
    Headers: 'readonly',
    FormData: 'readonly',
    Blob: 'readonly',
    URL: 'readonly',
    URLSearchParams: 'readonly',
    AbortController: 'readonly',
    AbortSignal: 'readonly',
    setTimeout: 'readonly',
    clearTimeout: 'readonly',
    setInterval: 'readonly',
    clearInterval: 'readonly',
    requestAnimationFrame: 'readonly',
    cancelAnimationFrame: 'readonly',
    globalThis: 'readonly',
    require: 'readonly',
};

/**
 * Barrels and modules banned by exact specifier.
 *
 * These are cases where a sibling path IS allowed, so a glob would be wrong:
 * `@vox-pop/ui` is banned but `@vox-pop/ui/lib/utils/get-initials` is the whole
 * point of the mapping.
 */
const bannedPaths = [
    {
        name: '@vox-pop/ui',
        message:
            "The @vox-pop/ui barrel drags in Radix, clsx and tailwind-merge — a DOM component library. Import the pure leaves by path instead: '@vox-pop/ui/lib/utils/get-initials', '@vox-pop/ui/lib/utils/format-relative'. Presentational primitives are rebuilt in src/components — see README.md § Import firewall.",
    },
    {
        name: '@vox-pop/ui/lib/utils',
        message:
            "lib/utils.ts is the `cn()` module and imports clsx + tailwind-merge. The leaves under lib/utils/ are pure — import '@vox-pop/ui/lib/utils/get-initials' or '@vox-pop/ui/lib/utils/format-relative' directly.",
    },
    {
        name: '@vox-pop/brand-ui',
        message:
            '@vox-pop/brand-ui is DOM-only — framer-motion and <div>, so it typechecks here and then fails in Hermes. Playback on this app is src/components/AudioPlayer.tsx (expo-audio), which is deliberately NOT the Dot: bringing the Dot across means rebuilding it on react-native-reanimated + react-native-svg, the same way src/components/ rebuilt the rest of the design system. That port is decided and pending — see docs/tech-debt.md § Mobile audio player vs. the Dot.',
    },
    {
        name: '@vox-pop/bff-client',
        message:
            "The @vox-pop/bff-client index re-exports the Next-only server modules. Import the pure adapters by path: '@vox-pop/bff-client/bff-reads' or '@vox-pop/bff-client/antiphony-view-adapter'.",
    },
    {
        name: '@vox-pop/web-auth',
        message:
            "The @vox-pop/web-auth index pulls in the Firebase JS SDK adapter and its React components. Import the pure modules by path: '@vox-pop/web-auth/ports/auth-port', '@vox-pop/web-auth/lib/phone-format', '@vox-pop/web-auth/lib/auth/auth-error-messages'.",
    },
];

/** Whole subtrees that are never importable, matched gitignore-style. */
const bannedPatterns = [
    {
        group: [
            'firebase',
            'firebase/*',
            'firebase-admin',
            'firebase-admin/*',
            '@react-native-firebase/auth',
            '@react-native-firebase/auth/*',
        ],
        message:
            'Identity phase 4 took Firebase Auth off the device. The session is the JWT in src/auth/session-store.ts — read it with getSessionToken(), which also renews it, and never build a bearer header in a component. (The Firebase JS SDK and firebase-admin were never importable here either: the JS SDK is browser-shaped, and firebase-admin cannot run on a device at all.)',
    },
    {
        group: ['next', 'next/*'],
        message:
            'next/* is Next.js runtime — there is no Next.js here. Navigation is expo-router (`useRouter`, `useLocalSearchParams` from "expo-router").',
    },
    {
        group: [
            '@vox-pop/web-auth/lib/firebase/**',
            '**/firebase-adapter*',
            '**/recaptcha-init',
            '**/PhoneInput',
            '@vox-pop/web-auth/components/**',
            '@vox-pop/web-auth/services/**',
        ],
        message:
            'This is the browser half of @vox-pop/web-auth: Firebase JS SDK wiring, the reCAPTCHA verifier (a DOM-only prerequisite of web phone auth), and React DOM components. Mobile has its own session handling in src/auth/. Only ports/auth-port, lib/phone-format and lib/auth/auth-error-messages are importable.',
    },
    {
        group: [
            '@vox-pop/bff-client/client',
            '@vox-pop/bff-client/authenticated-client',
            '@vox-pop/bff-client/config/app',
            '@vox-pop/bff-client/constants',
            '@vox-pop/bff-client/server-*',
            '@vox-pop/bff-client/session-*',
            '@vox-pop/bff-client/auth-helper',
            '@vox-pop/bff-client/logger',
            '@vox-pop/bff-client/rate-limit',
            '@vox-pop/bff-client/security',
            '@vox-pop/bff-client/route-envelope',
            '@vox-pop/bff-client/protectedRoute',
            '@vox-pop/bff-client/withErrorHandler',
            '@vox-pop/bff-client/upload-audio',
        ],
        message:
            'These are the server/browser-coupled halves of @vox-pop/bff-client — Next request handlers, cookie sessions, the NEXT_PUBLIC_* config reader, and a Blob-taking uploader React Native cannot satisfy. Mobile has its own transport (src/lib/api-client.ts), config (src/config/app.ts) and uploader (src/lib/upload-audio.ts). Only bff-reads and antiphony-view-adapter are importable.',
    },
];

/*
 * The styling firewall. Metro runs with `globalClassNamePolyfill: false`
 * (metro.config.js), so `className` is NOT patched onto react-native's exports —
 * only the wrappers in src/tw carry it. A react-native <View> with a className
 * renders unstyled and reports nothing: no type error, no runtime warning, no
 * red screen. It just silently looks wrong.
 *
 * Restricting the wrapped names is the only signal that catches it. The rest of
 * react-native (FlatList, ActivityIndicator, StyleSheet, useColorScheme, Modal,
 * …) is unrestricted — those take `style` and were never className-capable.
 */
const bannedReactNativePrimitives = {
    name: 'react-native',
    importNames: ['View', 'Text', 'ScrollView', 'Pressable', 'TextInput', 'TouchableHighlight'],
    message:
        "Import these from '@/tw' instead. react-native's own primitives ignore `className` silently (Metro sets globalClassNamePolyfill: false), so the styles just never apply. Anything not wrapped in src/tw — FlatList, ActivityIndicator, StyleSheet, Modal — imports from 'react-native' as normal.",
};

export default [
    {
        // `android/` and `ios/` are CNG prebuild output — regenerated by
        // `expo prebuild --clean` and gitignored. `.expo/` is Metro's cache.
        ignores: [
            'node_modules/',
            'android/',
            'ios/',
            '.expo/',
            'dist/',
            'expo-env.d.ts',
            'nativewind-env.d.ts',
        ],
    },
    js.configs.recommended,
    ...tseslint.configs.recommended,
    reactHooks.configs['recommended-latest'],
    {
        files: ['**/*.{ts,tsx}'],
        languageOptions: {
            globals: reactNativeGlobals,
            parserOptions: {
                ecmaFeatures: { jsx: true },
            },
        },
        rules: {
            '@typescript-eslint/no-explicit-any': 'warn',
            '@typescript-eslint/no-unused-vars': [
                'warn',
                {
                    argsIgnorePattern: '^_',
                    varsIgnorePattern: '^_',
                    caughtErrorsIgnorePattern: '^_',
                },
            ],
            'no-restricted-imports': [
                'error',
                { paths: bannedPaths, patterns: bannedPatterns },
            ],
        },
    },
    {
        /*
         * Adds the styling firewall on top of the package bans.
         *
         * Flat config REPLACES a rule's options rather than merging them, so
         * this block has to restate `bannedPaths`/`bannedPatterns` — listing
         * only the react-native entry here would silently switch the package
         * firewall off for every file under app/ and src/, which is to say
         * everywhere it matters. That is why the options are module constants
         * and not inline literals.
         *
         * src/tw is exempt: wrapping react-native's primitives is its job.
         */
        files: ['app/**/*.{ts,tsx}', 'src/**/*.{ts,tsx}'],
        ignores: ['src/tw/**'],
        rules: {
            'no-restricted-imports': [
                'error',
                {
                    paths: [...bannedPaths, bannedReactNativePrimitives],
                    patterns: bannedPatterns,
                },
            ],
        },
    },
    /*
     * Design-token discipline (specs/design-system.md § 6). The same class
     * names work here — that's the point of the generated `@theme` block, so a
     * class lifted from apps/web resolves unchanged — which means the same rule
     * applies to the same strings.
     *
     * `src/theme.generated.ts` and `src/styles/tokens.css` are exempt: they ARE
     * the hex, emitted from tokens.ts by `npm run theme`. Hand-editing them is
     * already the thing the spec forbids, and `theme:check` is what enforces it.
     *
     * See the apps/web config for the token gaps these waited on.
     */
    {
        files: ['app/**/*.{ts,tsx}', 'src/**/*.{ts,tsx}'],
        // Tests use these class strings as fixtures — `cn.test.ts` asserts that
        // tailwind-merge collapses `text-[13px]` against `text-sm`, which it
        // can only do by naming the arbitrary value.
        ignores: ['src/theme.generated.ts', '**/*.test.{ts,tsx}'],
        plugins: { 'vox-pop': voxPop },
        rules: {
            'vox-pop/no-hardcoded-colors': 'error',
            'vox-pop/no-arbitrary-font-size': 'error',
        },
    },
    {
        // Sanctioned exceptions, mirroring the web primitives they port:
        // PanelHeader's Arvo small-caps title (§ 7) and StatusBadge's status
        // treatment (§ 8). Both tokenize the size inside the component.
        files: ['src/components/PanelHeader.tsx', 'src/components/StatusBadge.tsx'],
        rules: {
            'vox-pop/no-arbitrary-font-size': 'off',
        },
    },
    {
        // Build tooling: Node ESM/CJS, run by npm scripts and by Metro's config
        // loader — never bundled into the app.
        //
        // `plugins/**` are Expo config plugins. They must stay CommonJS: Expo
        // resolves and `require()`s them during prebuild, so an ESM export
        // fails to load. Hence `sourceType: 'commonjs'` for that directory
        // rather than the module default the rest of this block uses.
        files: ['scripts/**/*.mjs', '*.config.{js,mjs}', '*.js', '*.mjs'],
        languageOptions: {
            globals: nodeGlobals,
            sourceType: 'module',
        },
        rules: {
            // Metro/babel configs are CommonJS and legitimately `require()`.
            '@typescript-eslint/no-require-imports': 'off',
        },
    },
    {
        files: ['plugins/**/*.js'],
        languageOptions: {
            globals: nodeGlobals,
            sourceType: 'commonjs',
        },
        rules: {
            '@typescript-eslint/no-require-imports': 'off',
        },
    },
    {
        // vitest runs with `globals: true` (vitest.config.ts), matching the
        // other workspaces' suites.
        // `.mjs` matters here: the theme-generator test is plain ESM, since the
        // generator it covers is a build script rather than app code.
        files: ['**/*.test.{ts,tsx,mjs}'],
        languageOptions: {
            globals: {
                describe: 'readonly',
                it: 'readonly',
                test: 'readonly',
                expect: 'readonly',
                vi: 'readonly',
                beforeAll: 'readonly',
                afterAll: 'readonly',
                beforeEach: 'readonly',
                afterEach: 'readonly',
            },
        },
    },
];

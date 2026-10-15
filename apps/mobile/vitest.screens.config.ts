import path from 'node:path';
import { reactPreset } from '../../vitest-config/react';
import { sharedExclude } from '../../vitest-config/aliases';

/**
 * Screen tests — render a real route file and drive it.
 *
 * Separate from `vitest.config.ts` (pure modules, node) because this one needs a
 * DOM. The approach is the cheap one: `react-native` is aliased to
 * `react-native-web` and rendered by `@testing-library/react` under jsdom, so
 * there is no second runner (no Jest, no jest-expo, no Metro) and the suite
 * joins the root `vitest run` that CI already executes.
 *
 * What it can and cannot tell you. It checks that a screen renders the right
 * content for the data it is given, and that pressing things navigates or calls
 * the right mutation. It does NOT check native behaviour (audio, op-sqlite,
 * gestures, layout) or className styling — `@/tw` is stubbed to plain
 * react-native-web primitives. Those need a device, i.e. the Maestro flow.
 *
 * The seams are in `src/test/`: `react-native`, `@/tw` and `lucide-react-native` are aliased to
 * stubs, and `screen-setup.ts` mocks the native modules (expo-router,
 * expo-audio, …) globally. Data hooks are mocked per test with `vi.mock`, which
 * keeps op-sqlite and the network out of it.
 */
const src = path.resolve(__dirname, './src');

export default reactPreset({
    // React Native's global; expo-modules-core reads it at import.
    define: { __DEV__: 'true' },
    resolve: {
        // An object, not an array: `reactPreset` spreads it over the workspace
        // aliases. Insertion order is match order, so the specific `@/tw/animated`
        // precedes `@/tw`, and both precede the generic `@` -> src.
        alias: {
            '@/tw/animated': path.join(src, 'test/tw-animated.tsx'),
            '@/tw': path.join(src, 'test/tw.tsx'),
            '@': src,
            'react-native': 'react-native-web',
            'lucide-react-native': path.join(src, 'test/lucide.tsx'),
        },
    },
    test: {
        name: '@vox-pop/mobile (screens)',
        include: ['app/**/*.screen.test.tsx', 'src/**/*.screen.test.tsx'],
        exclude: [...sharedExclude, 'android/**', 'ios/**', '.expo/**'],
        setupFiles: [path.join(src, 'test/screen-setup.ts')],
    },
} as Parameters<typeof reactPreset>[0]);

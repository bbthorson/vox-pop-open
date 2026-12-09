import { afterEach, beforeEach, vi } from 'vitest';
import { cleanup } from '@testing-library/react';
import { resetRouter } from './expo-router-stub';

/**
 * Global mocks for screen tests: every native or navigation module a route file
 * can reach. Per-test data comes from mocking the app's own hooks.
 */
vi.mock('expo-router', async () => await import('./expo-router-stub'));

vi.mock('expo-audio', () => ({
    setAudioModeAsync: vi.fn(async () => undefined),
    useAudioPlayer: () => ({ play: vi.fn(), pause: vi.fn(), seekTo: vi.fn() }),
    useAudioPlayerStatus: () => ({ playing: false, currentTime: 0, duration: 0, isLoaded: false }),
}));

vi.mock('expo-clipboard', () => ({ setStringAsync: vi.fn(async () => true) }));

vi.mock('expo-image', () => ({ Image: () => null }));

vi.mock('react-native-safe-area-context', () => ({
    useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

vi.mock('react-native-reanimated', () => ({
    default: {},
    useSharedValue: (v: unknown) => {
        const shared = {
            value: v,
            set(next: unknown) {
                shared.value = next;
            },
        };
        return shared;
    },
    useAnimatedStyle: () => ({}),
    withRepeat: (v: unknown) => v,
    withTiming: (v: unknown) => v,
    withSequence: (v: unknown) => v,
}));

vi.mock('react-native-svg', () => ({
    default: ({ children }: { children?: unknown }) => children ?? null,
    Svg: ({ children }: { children?: unknown }) => children ?? null,
    Circle: () => null,
    Path: () => null,
}));

// The palette hook reads the OS colour scheme; tests do not care which.
vi.mock('@/hooks/use-theme-colors', async () => {
    const { lightColors } = await import('@/theme.generated');
    return { useThemeColors: () => lightColors };
});

beforeEach(() => resetRouter());
afterEach(() => cleanup());

/**
 * Test double for expo-router. `router` records navigation; `setParams` sets
 * what `useLocalSearchParams` returns. Both are module singletons, shared with
 * the screen under test because `screen-setup.ts` mocks `expo-router` to this
 * file. `resetRouter()` runs before every test.
 */
import React from 'react';
import { vi } from 'vitest';

export const router = {
    push: vi.fn(),
    replace: vi.fn(),
    back: vi.fn(),
    navigate: vi.fn(),
    setParams: vi.fn(),
    canGoBack: vi.fn(() => true),
};

let params: Record<string, string | undefined> = {};

export function setParams(next: Record<string, string | undefined>) {
    params = next;
}

export function resetRouter() {
    Object.values(router).forEach((fn) => fn.mockClear());
    params = {};
}

export const useRouter = () => router;
export const useLocalSearchParams = () => params;

/** Records nothing; renders nothing. Header options are not asserted. */
function Screen(_props: { options?: unknown; name?: string }) {
    return null;
}
export const Stack = Object.assign(({ children }: { children?: React.ReactNode }) => <>{children}</>, {
    Screen,
});
export const Link = ({ children }: { children?: React.ReactNode }) => <>{children}</>;

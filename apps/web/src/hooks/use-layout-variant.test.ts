import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook } from '@testing-library/react';
import { useSelectedLayoutSegments } from 'next/navigation';
import { useLayoutVariant } from './use-layout-variant';

vi.mock('next/navigation', () => ({
    useSelectedLayoutSegments: vi.fn(),
}));

const mockedSegments = vi.mocked(useSelectedLayoutSegments);

describe('useLayoutVariant', () => {
    beforeEach(() => {
        window.history.replaceState(null, '', '/');
        mockedSegments.mockReturnValue([]);
    });

    it('detects dashboard variant', () => {
        mockedSegments.mockReturnValue(['(dashboard)', 'dashboard']);
        const { result } = renderHook(() => useLayoutVariant());
        expect(result.current.variant).toBe('dashboard');
        expect(result.current.isDashboard).toBe(true);
        expect(result.current.isFocus).toBe(false);
        expect(result.current.isLogin).toBe(false);
    });

    it('detects focus variant for /prompts/new', () => {
        mockedSegments.mockReturnValue(['(focus)', 'prompts', 'new']);
        const { result } = renderHook(() => useLayoutVariant());
        expect(result.current.variant).toBe('focus');
        expect(result.current.isFocus).toBe(true);
        expect(result.current.isLogin).toBe(false);
    });

    it('detects focus variant for /settings and /onboard (focus group)', () => {
        for (const segments of [['(focus)', 'settings'], ['(focus)', 'onboard']]) {
            mockedSegments.mockReturnValue(segments);
            const { result } = renderHook(() => useLayoutVariant());
            expect(result.current.variant).toBe('focus');
            expect(result.current.isFocus).toBe(true);
            expect(result.current.isLogin).toBe(false);
        }
    });

    it('flags the (auth) group as login (dvh-pinned focus chrome)', () => {
        // login / dev-login / complete-atproto-login all live in (auth).
        for (const sub of ['login', 'dev-login', 'complete-atproto-login']) {
            mockedSegments.mockReturnValue(['(auth)', sub]);
            const { result } = renderHook(() => useLayoutVariant());
            expect(result.current.isLogin).toBe(true);
            expect(result.current.isFocus).toBe(true);
            expect(result.current.variant).toBe('focus');
        }
    });

    it('does NOT flag focus-group routes as login', () => {
        for (const segments of [['(focus)', 'settings'], ['(focus)', 'onboard'], ['(focus)', 'prompts', 'new']]) {
            mockedSegments.mockReturnValue(segments);
            expect(renderHook(() => useLayoutVariant()).result.current.isLogin).toBe(false);
        }
    });

    it('falls back to focus variant for unknown groups', () => {
        mockedSegments.mockReturnValue(['docs']);
        const { result } = renderHook(() => useLayoutVariant());
        expect(result.current.variant).toBe('focus');
        expect(result.current.isDashboard).toBe(false);
    });
});

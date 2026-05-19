import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { usePathname } from 'next/navigation';
import { useLayoutVariant } from './use-layout-variant';

vi.mock('next/navigation', () => ({
    usePathname: vi.fn(),
}));

const mockedUsePathname = vi.mocked(usePathname);

describe('useLayoutVariant', () => {
    beforeEach(() => {
        window.history.replaceState(null, '', '/');
    });

    it('detects dashboard variant', () => {
        mockedUsePathname.mockReturnValue('/dashboard');
        const { result } = renderHook(() => useLayoutVariant());
        expect(result.current.variant).toBe('dashboard');
        expect(result.current.isDashboard).toBe(true);
        expect(result.current.isFocus).toBe(false);
        expect(result.current.publicHandle).toBeNull();
        expect(result.current.isEditorialPublic).toBe(false);
    });

    it('detects focus variant for /prompts/new', () => {
        mockedUsePathname.mockReturnValue('/prompts/new');
        const { result } = renderHook(() => useLayoutVariant());
        expect(result.current.variant).toBe('focus');
        expect(result.current.isFocus).toBe(true);
    });

    it('detects focus variant for /settings, /onboard, /login', () => {
        for (const path of ['/settings', '/onboard', '/login']) {
            mockedUsePathname.mockReturnValue(path);
            const { result } = renderHook(() => useLayoutVariant());
            expect(result.current.variant).toBe('focus');
        }
    });

    it('detects creator profile page (/@handle)', () => {
        mockedUsePathname.mockReturnValue('/@brad');
        const { result } = renderHook(() => useLayoutVariant());
        expect(result.current.variant).toBe('public');
        expect(result.current.publicHandle).toBe('brad');
        expect(result.current.isPublicPromptPage).toBe(false);
        expect(result.current.isEditorialPublic).toBe(true);
    });

    it('detects creator prompt page (/@handle/promptId)', () => {
        mockedUsePathname.mockReturnValue('/@brad/my-prompt');
        const { result } = renderHook(() => useLayoutVariant());
        expect(result.current.variant).toBe('public');
        expect(result.current.publicHandle).toBe('brad');
        expect(result.current.isPublicPromptPage).toBe(true);
        expect(result.current.isEditorialPublic).toBe(true);
    });

    it('detects bare-handle profile page (/handle without @)', () => {
        mockedUsePathname.mockReturnValue('/brad');
        const { result } = renderHook(() => useLayoutVariant());
        expect(result.current.variant).toBe('public');
        expect(result.current.publicHandle).toBe('brad');
    });

    it('does NOT treat known public app routes as creator handles', () => {
        for (const route of ['/login', '/pricing', '/docs', '/api']) {
            mockedUsePathname.mockReturnValue(route);
            const { result } = renderHook(() => useLayoutVariant());
            expect(result.current.publicHandle).toBeNull();
        }
    });

    it('isEmbed flips after mount when ?mode=embed is in URL', async () => {
        mockedUsePathname.mockReturnValue('/@brad/my-prompt');
        window.history.replaceState(null, '', '/@brad/my-prompt?mode=embed');
        const { result, rerender } = renderHook(() => useLayoutVariant());
        // First render: SSR-shape (isEmbed=false to match server)
        // After useEffect: flips to true
        await act(async () => {
            rerender();
        });
        expect(result.current.isEmbed).toBe(true);
    });
});

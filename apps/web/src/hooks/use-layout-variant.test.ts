import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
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
        expect(result.current.publicHandle).toBeNull();
        expect(result.current.isEditorialPublic).toBe(false);
    });

    it('detects focus variant for /prompts/new', () => {
        mockedSegments.mockReturnValue(['(focus)', 'prompts', 'new']);
        const { result } = renderHook(() => useLayoutVariant());
        expect(result.current.variant).toBe('focus');
        expect(result.current.isFocus).toBe(true);
    });

    it('detects focus variant for /settings, /onboard (focus group) and /login', () => {
        const cases: string[][] = [
            ['(focus)', 'settings'],
            ['(focus)', 'onboard'],
            ['(public)', 'login'],
        ];
        for (const segments of cases) {
            mockedSegments.mockReturnValue(segments);
            const { result } = renderHook(() => useLayoutVariant());
            expect(result.current.variant).toBe('focus');
        }
    });

    it('flags all static public auth routes (not other focus routes) for dvh pinning', () => {
        for (const segments of [['(public)', 'login'], ['(public)', 'dev-login'], ['(public)', 'complete-atproto-login']]) {
            mockedSegments.mockReturnValue(segments);
            expect(renderHook(() => useLayoutVariant()).result.current.isLogin).toBe(true);
        }

        for (const segments of [['(focus)', 'settings'], ['(focus)', 'onboard'], ['(focus)', 'prompts', 'new']]) {
            mockedSegments.mockReturnValue(segments);
            expect(renderHook(() => useLayoutVariant()).result.current.isLogin).toBe(false);
        }
    });

    it('detects creator profile page (/@handle)', () => {
        mockedSegments.mockReturnValue(['(public)', '@brad']);
        const { result } = renderHook(() => useLayoutVariant());
        expect(result.current.variant).toBe('public');
        expect(result.current.publicHandle).toBe('brad');
        expect(result.current.isPublicPromptPage).toBe(false);
        expect(result.current.isEditorialPublic).toBe(true);
    });

    it('detects creator prompt page (/@handle/promptId)', () => {
        mockedSegments.mockReturnValue(['(public)', '@brad', 'my-prompt']);
        const { result } = renderHook(() => useLayoutVariant());
        expect(result.current.variant).toBe('public');
        expect(result.current.publicHandle).toBe('brad');
        expect(result.current.isPublicPromptPage).toBe(true);
        expect(result.current.isEditorialPublic).toBe(true);
    });

    it('detects bare-handle profile page (/handle without @)', () => {
        mockedSegments.mockReturnValue(['(public)', 'brad']);
        const { result } = renderHook(() => useLayoutVariant());
        expect(result.current.variant).toBe('public');
        expect(result.current.publicHandle).toBe('brad');
    });

    it('does NOT treat static public/marketing routes as creator handles', () => {
        const cases: string[][] = [
            ['(public)', 'login'],
            ['(public)', 'dev-login'],
            ['(public)', 'complete-atproto-login'],
            ['(marketing)', 'pricing'],
            ['docs'],
        ];
        for (const segments of cases) {
            mockedSegments.mockReturnValue(segments);
            const { result } = renderHook(() => useLayoutVariant());
            expect(result.current.publicHandle).toBeNull();
        }
    });

    it('isEmbed flips after mount when ?mode=embed is in URL', async () => {
        mockedSegments.mockReturnValue(['(public)', '@brad', 'my-prompt']);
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

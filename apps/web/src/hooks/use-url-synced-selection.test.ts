import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useUrlSyncedSelection } from './use-url-synced-selection';

describe('useUrlSyncedSelection', () => {
    let pushStateSpy: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
        // Reset URL to a known baseline before each test.
        window.history.replaceState(null, '', '/dashboard');
        pushStateSpy = vi.spyOn(window.history, 'pushState');
    });

    afterEach(() => {
        pushStateSpy.mockRestore();
    });

    it('hydrates from initialValue', () => {
        const { result } = renderHook(() => useUrlSyncedSelection('replyId', 'abc'));
        expect(result.current[0]).toBe('abc');
    });

    it('writes the param to the URL on set', () => {
        const { result } = renderHook(() => useUrlSyncedSelection('replyId', null));
        act(() => result.current[1]('xyz'));
        expect(result.current[0]).toBe('xyz');
        expect(pushStateSpy).toHaveBeenCalled();
        expect(window.location.search).toContain('replyId=xyz');
    });

    it('removes the param from the URL on clear (null)', () => {
        window.history.replaceState(null, '', '/dashboard?replyId=xyz&other=keep');
        const { result } = renderHook(() => useUrlSyncedSelection('replyId', 'xyz'));
        act(() => result.current[1](null));
        expect(result.current[0]).toBeNull();
        // Other params are preserved.
        expect(window.location.search).toContain('other=keep');
        expect(window.location.search).not.toContain('replyId');
    });

    it('preserves other URL params when setting', () => {
        window.history.replaceState(null, '', '/dashboard?tab=replies&promptId=p1');
        const { result } = renderHook(() => useUrlSyncedSelection('replyId', null));
        act(() => result.current[1]('r1'));
        expect(window.location.search).toContain('tab=replies');
        expect(window.location.search).toContain('promptId=p1');
        expect(window.location.search).toContain('replyId=r1');
    });

    it('responds to popstate by re-reading the URL', () => {
        const { result } = renderHook(() => useUrlSyncedSelection('replyId', 'a'));
        // Simulate browser back to a URL with a different replyId.
        window.history.replaceState(null, '', '/dashboard?replyId=b');
        act(() => {
            window.dispatchEvent(new PopStateEvent('popstate'));
        });
        expect(result.current[0]).toBe('b');
    });

    it('popstate to a URL without the param clears the selection', () => {
        const { result } = renderHook(() => useUrlSyncedSelection('replyId', 'a'));
        window.history.replaceState(null, '', '/dashboard');
        act(() => {
            window.dispatchEvent(new PopStateEvent('popstate'));
        });
        expect(result.current[0]).toBeNull();
    });

    it('resetSilently nulls the selection without writing the URL', () => {
        window.history.replaceState(null, '', '/dashboard?replyId=xyz');
        const { result } = renderHook(() => useUrlSyncedSelection('replyId', 'xyz'));
        act(() => result.current[2]());
        expect(result.current[0]).toBeNull();
        // The hook must NOT push a history entry — the tab-tap reset path
        // (`switchTab`) already cleaned the param off the URL; the caller owns
        // the URL here. A redundant pushState would add a spurious back stop.
        expect(pushStateSpy).not.toHaveBeenCalled();
        expect(window.location.search).toContain('replyId=xyz');
    });

    it('preserves the URL hash when setting', () => {
        window.history.replaceState(null, '', '/dashboard?tab=replies#settings');
        const { result } = renderHook(() => useUrlSyncedSelection('replyId', null));
        act(() => result.current[1]('r1'));
        expect(window.location.hash).toBe('#settings');
        expect(window.location.search).toContain('replyId=r1');
    });

    it('detaches popstate listener on unmount', () => {
        const { unmount } = renderHook(() => useUrlSyncedSelection('replyId', null));
        const removeSpy = vi.spyOn(window, 'removeEventListener');
        unmount();
        expect(removeSpy).toHaveBeenCalledWith('popstate', expect.any(Function));
        removeSpy.mockRestore();
    });
});

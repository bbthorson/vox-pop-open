import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook } from '@testing-library/react';
import { sendReach, useReachBeacon } from './reach';

/**
 * The beacon's job is to count humans and only humans. Every test here is one
 * of the ways a "view" gets counted that nobody performed — see
 * `specs/prompt-reach-analytics.md` § 5.2.
 */

function setVisibility(state: 'visible' | 'hidden') {
    Object.defineProperty(document, 'visibilityState', {
        value: state,
        configurable: true,
    });
}

describe('sendReach', () => {
    beforeEach(() => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{}')));
    });
    afterEach(() => vi.unstubAllGlobals());

    it('posts the event without credentials and with keepalive', async () => {
        sendReach('p1', 'view');

        expect(fetch).toHaveBeenCalledTimes(1);
        const [url, init] = (fetch as unknown as ReturnType<typeof vi.fn>).mock.calls[0];
        expect(String(url)).toMatch(/\/reach$/);
        expect(init).toMatchObject({ method: 'POST', keepalive: true, credentials: 'omit' });
        expect(JSON.parse(init.body)).toEqual({ promptId: 'p1', kind: 'view' });
    });

    it('swallows a rejected request', async () => {
        vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
        expect(() => sendReach('p1', 'view')).not.toThrow();
    });

    it('swallows a synchronous throw, so a missing fetch cannot break the page', async () => {
        vi.stubGlobal('fetch', () => {
            throw new Error('no fetch here');
        });
        expect(() => sendReach('p1', 'view')).not.toThrow();
    });
});

describe('useReachBeacon', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        sessionStorage.clear();
        setVisibility('visible');
        // No `requestIdleCallback` in jsdom, so the hook takes its setTimeout
        // fallback — which is the path Safari takes too.
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{}')));
    });
    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllGlobals();
    });

    it('does not fire on mount — hydration is not a view', async () => {
        renderHook(() => useReachBeacon('p1'));
        expect(fetch).not.toHaveBeenCalled();

        vi.runAllTimers();
        expect(fetch).toHaveBeenCalledTimes(1);
    });

    it('does not fire while the page is hidden', async () => {
        // A prefetched or prerendered page hydrates in the background. Counting
        // it would credit a view to a link the user never followed.
        setVisibility('hidden');
        renderHook(() => useReachBeacon('p1'));

        vi.runAllTimers();
        expect(fetch).not.toHaveBeenCalled();
    });

    it('fires when a prerendered page is later actually opened', async () => {
        setVisibility('hidden');
        renderHook(() => useReachBeacon('p1'));
        vi.runAllTimers();
        expect(fetch).not.toHaveBeenCalled();

        // The real navigation. THIS is the view.
        setVisibility('visible');
        document.dispatchEvent(new Event('visibilitychange'));
        vi.runAllTimers();
        expect(fetch).toHaveBeenCalledTimes(1);
    });

    it('counts a prompt once per tab, so a refresh is not a second view', async () => {
        const first = renderHook(() => useReachBeacon('p1'));
        vi.runAllTimers();
        first.unmount();

        renderHook(() => useReachBeacon('p1'));
        vi.runAllTimers();

        expect(fetch).toHaveBeenCalledTimes(1);
    });

    it('counts each prompt separately', async () => {
        renderHook(() => useReachBeacon('p1'));
        renderHook(() => useReachBeacon('p2'));
        vi.runAllTimers();

        expect(fetch).toHaveBeenCalledTimes(2);
    });

    it('does nothing without a prompt id', async () => {
        renderHook(() => useReachBeacon(undefined));
        vi.runAllTimers();
        expect(fetch).not.toHaveBeenCalled();
    });

    it('does not fire after unmount', async () => {
        const { unmount } = renderHook(() => useReachBeacon('p1'));
        unmount();
        vi.runAllTimers();
        expect(fetch).not.toHaveBeenCalled();
    });
});

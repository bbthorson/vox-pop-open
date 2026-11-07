import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { setNavUnreadCount, useNavUnreadCount } from './nav-unread-count';

describe('nav unread count', () => {
    it('pushes published counts to subscribers', () => {
        act(() => setNavUnreadCount(0));
        const { result } = renderHook(() => useNavUnreadCount());
        expect(result.current).toBe(0);

        act(() => setNavUnreadCount(5));
        expect(result.current).toBe(5);
    });

    it('treats negative, fractional and non-finite counts as safe values', () => {
        const { result } = renderHook(() => useNavUnreadCount());
        act(() => setNavUnreadCount(-2));
        expect(result.current).toBe(0);
        act(() => setNavUnreadCount(2.7));
        expect(result.current).toBe(2);
        act(() => setNavUnreadCount(Number.NaN));
        expect(result.current).toBe(0);
    });
});

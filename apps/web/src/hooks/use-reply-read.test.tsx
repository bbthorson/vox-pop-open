import React from 'react';
import { renderHook, waitFor, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReplyView } from 'shared/types/views';
import { useReplyRead, useClearUnreadBadgeWhileViewing } from './use-reply-read';
import { applyReplyReadToCaches, isReplyUnreadInCaches } from './reply-cache';

const post = vi.fn();
const del = vi.fn();
let authStatus: 'signed-in' | 'hydrating' = 'signed-in';

vi.mock('@vox-pop/web-auth/components/auth/use-authenticated-api', () => ({
    useAuthenticatedApi: () => ({
        post: (...a: unknown[]) => post(...a),
        delete: (...a: unknown[]) => del(...a),
    }),
}));

const toastError = vi.fn();
vi.mock('sonner', () => ({ toast: { error: (...a: unknown[]) => toastError(...a) } }));
vi.mock('@vox-pop/web-auth/components/auth/auth-adapter-scope', () => ({
    useAuthState: () => ({ status: authStatus }),
}));

function makeReply(id: string, isRead = false): ReplyView {
    return {
        record: { id, promptId: 'p-1', authorId: 'u-2', status: 'live', audioUrl: 'https://x/a.mp3' },
        author: { id: 'u-2', handle: 'bob' },
        isRead,
    } as unknown as ReplyView;
}

const UNREAD_VIEW = { promptId: null, status: 'live', readStatus: 'unread', order: 'newest' };
const LIVE_VIEW = { promptId: null, status: 'live', readStatus: 'all', order: 'newest' };

function setup() {
    const qc = new QueryClient({
        defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    const wrapper = ({ children }: { children: React.ReactNode }) => (
        <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    );
    return { qc, wrapper };
}

function feedItems(qc: QueryClient, view: object) {
    return qc.getQueryData<{ pages: { items: ReplyView[] }[] }>(['replies-feed', view])!.pages[0]
        .items;
}

describe('applyReplyReadToCaches', () => {
    let qc: QueryClient;
    beforeEach(() => {
        qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    });

    it('flips isRead in the feed', () => {
        qc.setQueryData(['replies-feed', LIVE_VIEW], {
            pages: [{ items: [makeReply('r-1'), makeReply('r-2')], nextCursor: null }],
            pageParams: [undefined],
        });

        applyReplyReadToCaches(qc, 'r-1');

        const items = feedItems(qc, LIVE_VIEW);
        expect(items[0].isRead).toBe(true);
        expect(items[1].isRead).toBe(false);
    });

    it('keeps the row in an Unread-filtered view rather than evicting it', () => {
        // Marking on select must not yank the row out from under the detail
        // pane. Marking unread is now available as an explicit undo, but an
        // implicit one that yanks the row is still the wrong default.
        qc.setQueryData(['replies-feed', UNREAD_VIEW], {
            pages: [{ items: [makeReply('r-1')], nextCursor: null }],
            pageParams: [undefined],
        });

        applyReplyReadToCaches(qc, 'r-1');

        const items = feedItems(qc, UNREAD_VIEW);
        expect(items.map((r) => r.record.id)).toEqual(['r-1']);
        expect(items[0].isRead).toBe(true);
    });

    it('flips the single-reply deep-link cache', () => {
        qc.setQueryData(['reply', 'r-1'], makeReply('r-1'));
        applyReplyReadToCaches(qc, 'r-1');
        expect(qc.getQueryData<ReplyView>(['reply', 'r-1'])!.isRead).toBe(true);
    });

    it('is a no-op for a reply that is not cached', () => {
        qc.setQueryData(['replies-feed', LIVE_VIEW], {
            pages: [{ items: [makeReply('r-1')], nextCursor: null }],
            pageParams: [undefined],
        });
        applyReplyReadToCaches(qc, 'nope');
        expect(feedItems(qc, LIVE_VIEW)[0].isRead).toBe(false);
    });

    it('flips back to unread when asked', () => {
        qc.setQueryData(['replies-feed', LIVE_VIEW], {
            pages: [{ items: [makeReply('r-1', true), makeReply('r-2', true)], nextCursor: null }],
            pageParams: [undefined],
        });

        applyReplyReadToCaches(qc, 'r-1', false);

        const items = feedItems(qc, LIVE_VIEW);
        expect(items[0].isRead).toBe(false);
        expect(items[1].isRead).toBe(true);
    });

    it('keeps the row in a Read-filtered view when marking unread', () => {
        // Mirror of the eviction decision above: the row re-bolds where it is
        // rather than teleporting out of the view you're looking at.
        const READ_VIEW = { promptId: null, status: 'live', readStatus: 'read', order: 'newest' };
        qc.setQueryData(['replies-feed', READ_VIEW], {
            pages: [{ items: [makeReply('r-1', true)], nextCursor: null }],
            pageParams: [undefined],
        });

        applyReplyReadToCaches(qc, 'r-1', false);

        const items = feedItems(qc, READ_VIEW);
        expect(items.map((r) => r.record.id)).toEqual(['r-1']);
        expect(items[0].isRead).toBe(false);
    });

    it('flips the single-reply cache back to unread too', () => {
        qc.setQueryData(['reply', 'r-1'], makeReply('r-1', true));
        applyReplyReadToCaches(qc, 'r-1', false);
        expect(qc.getQueryData<ReplyView>(['reply', 'r-1'])!.isRead).toBe(false);
    });
});

describe('isReplyUnreadInCaches', () => {
    let qc: QueryClient;
    beforeEach(() => {
        qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    });

    it('reports unread from the feed', () => {
        qc.setQueryData(['replies-feed', LIVE_VIEW], {
            pages: [{ items: [makeReply('r-1')], nextCursor: null }],
            pageParams: [undefined],
        });
        expect(isReplyUnreadInCaches(qc, 'r-1')).toBe(true);
    });

    it('reports false once already read', () => {
        qc.setQueryData(['replies-feed', LIVE_VIEW], {
            pages: [{ items: [makeReply('r-1', true)], nextCursor: null }],
            pageParams: [undefined],
        });
        expect(isReplyUnreadInCaches(qc, 'r-1')).toBe(false);
    });

    it('falls back to the single-reply cache for deep links past page 1', () => {
        qc.setQueryData(['reply', 'r-9'], makeReply('r-9'));
        expect(isReplyUnreadInCaches(qc, 'r-9')).toBe(true);
    });

    it('reports false for an uncached reply, so no request is spent', () => {
        expect(isReplyUnreadInCaches(qc, 'ghost')).toBe(false);
    });
});

describe('useReplyRead', () => {
    beforeEach(() => {
        post.mockResolvedValue(null);
        authStatus = 'signed-in';
    });

    it('POSTs to the BFF read route and flips the cache', async () => {
        const { qc, wrapper } = setup();
        qc.setQueryData(['replies-feed', LIVE_VIEW], {
            pages: [{ items: [makeReply('r-1')], nextCursor: null }],
            pageParams: [undefined],
        });
        const { result } = renderHook(() => useReplyRead(), { wrapper });

        await act(async () => { result.current.markRead('r-1'); });

        await waitFor(() => expect(post).toHaveBeenCalledWith('/replies/r-1/read', {}));
        expect(feedItems(qc, LIVE_VIEW)[0].isRead).toBe(true);
    });

    it('does not re-POST for a reply already marked in this session', async () => {
        const { qc, wrapper } = setup();
        qc.setQueryData(['replies-feed', LIVE_VIEW], {
            pages: [{ items: [makeReply('r-1')], nextCursor: null }],
            pageParams: [undefined],
        });
        const { result } = renderHook(() => useReplyRead(), { wrapper });

        await act(async () => { result.current.markRead('r-1'); });
        await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
        await act(async () => { result.current.markRead('r-1'); });

        expect(post).toHaveBeenCalledTimes(1);
    });

    it('spends no request on an already-read reply', async () => {
        const { qc, wrapper } = setup();
        qc.setQueryData(['replies-feed', LIVE_VIEW], {
            pages: [{ items: [makeReply('r-1', true)], nextCursor: null }],
            pageParams: [undefined],
        });
        const { result } = renderHook(() => useReplyRead(), { wrapper });

        await act(async () => { result.current.markRead('r-1'); });

        expect(post).not.toHaveBeenCalled();
    });

    it('spends no request when the reply is not cached yet', async () => {
        // The deep-link ordering trap: RepliesTab must key its effect off the
        // resolved reply, not the id, or this early no-op is the only attempt.
        const { wrapper } = setup();
        const { result } = renderHook(() => useReplyRead(), { wrapper });

        await act(async () => { result.current.markRead('r-not-loaded'); });

        expect(post).not.toHaveBeenCalled();
    });

    it('ignores a null/undefined id', async () => {
        const { wrapper } = setup();
        const { result } = renderHook(() => useReplyRead(), { wrapper });

        await act(async () => {
            result.current.markRead(null);
            result.current.markRead(undefined);
        });

        expect(post).not.toHaveBeenCalled();
    });
});

describe('useReplyRead — markUnread', () => {
    beforeEach(() => {
        post.mockResolvedValue(null);
        del.mockResolvedValue(null);
        authStatus = 'signed-in';
    });

    function seedRead() {
        const { qc, wrapper } = setup();
        qc.setQueryData(['replies-feed', LIVE_VIEW], {
            pages: [{ items: [makeReply('r-1', true)], nextCursor: null }],
            pageParams: [undefined],
        });
        return { qc, wrapper };
    }

    it('DELETEs the read route and flips the cache back', async () => {
        const { qc, wrapper } = seedRead();
        const { result } = renderHook(() => useReplyRead(), { wrapper });

        await act(async () => { result.current.markUnread('r-1'); });

        await waitFor(() => expect(del).toHaveBeenCalledWith('/replies/r-1/read'));
        expect(feedItems(qc, LIVE_VIEW)[0].isRead).toBe(false);
    });

    it('blocks the auto mark-on-select from immediately undoing it', async () => {
        // RepliesTab re-runs its mark-on-select effect the moment the optimistic
        // patch produces a new cached object. Without the session guard, the
        // reply would bounce straight back to read.
        const { wrapper } = seedRead();
        const { result } = renderHook(() => useReplyRead(), { wrapper });

        await act(async () => { result.current.markUnread('r-1'); });
        await waitFor(() => expect(del).toHaveBeenCalledTimes(1));
        await act(async () => { result.current.markRead('r-1'); });

        expect(post).not.toHaveBeenCalled();
    });

    it('rolls the row back and tells the user when the write fails', async () => {
        // Unlike mark-read, this one the user asked for — so it can't fail silently.
        del.mockRejectedValue(new Error('500'));
        const { qc, wrapper } = seedRead();
        const { result } = renderHook(() => useReplyRead(), { wrapper });

        await act(async () => { result.current.markUnread('r-1'); });

        await waitFor(() => expect(toastError).toHaveBeenCalledWith('Failed to mark unread'));
        expect(feedItems(qc, LIVE_VIEW)[0].isRead).toBe(true);
    });

    it('ignores a null/undefined id', async () => {
        const { wrapper } = setup();
        const { result } = renderHook(() => useReplyRead(), { wrapper });

        await act(async () => {
            result.current.markUnread(null);
            result.current.markUnread(undefined);
        });

        expect(del).not.toHaveBeenCalled();
    });
});

describe('useClearUnreadBadgeWhileViewing', () => {
    beforeEach(() => {
        post.mockResolvedValue(null);
        authStatus = 'signed-in';
    });

    it('clears the badge once', async () => {
        const { wrapper } = setup();
        const { rerender } = renderHook(() => useClearUnreadBadgeWhileViewing(true), { wrapper });

        await waitFor(() =>
            expect(post).toHaveBeenCalledWith('/users/badges/read', { type: 'unread_reply' }),
        );
        rerender();
        expect(post).toHaveBeenCalledTimes(1);
    });

    it('waits for auth rather than burning the one-shot guard on a 401', async () => {
        authStatus = 'hydrating';
        const { wrapper } = setup();
        const { rerender } = renderHook(() => useClearUnreadBadgeWhileViewing(true), { wrapper });

        expect(post).not.toHaveBeenCalled();

        authStatus = 'signed-in';
        rerender();

        await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    });

    it('does nothing while the inbox is out of view', () => {
        const { wrapper } = setup();
        renderHook(() => useClearUnreadBadgeWhileViewing(false), { wrapper });

        expect(post).not.toHaveBeenCalled();
    });

    // The dashboard keeps every tab mounted, so "mount" is not "looked at":
    // a reply that lands while you are on Prompts must clear on the switch.
    it('clears again each time the inbox comes back into view', async () => {
        const { wrapper } = setup();
        const { rerender } = renderHook(({ viewing }) => useClearUnreadBadgeWhileViewing(viewing), {
            wrapper,
            initialProps: { viewing: true },
        });
        await waitFor(() => expect(post).toHaveBeenCalledTimes(1));

        rerender({ viewing: false });
        rerender({ viewing: true });

        await waitFor(() => expect(post).toHaveBeenCalledTimes(2));
    });

    it('zeroes the cached count at once, before the next poll', async () => {
        const { wrapper, qc } = setup();
        qc.setQueryData(['badge-counts'], { unreadReplyCount: 4 });
        renderHook(() => useClearUnreadBadgeWhileViewing(true), { wrapper });

        await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
        expect(qc.getQueryData<{ unreadReplyCount: number }>(['badge-counts'])?.unreadReplyCount).toBe(0);
    });
});

import React from 'react';
import { renderHook, waitFor, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReplyView } from 'shared/types/views';
import { useReplyStatusMutation } from './use-reply-status';

const patchData = vi.fn();

vi.mock('@vox-pop/web-auth/components/auth/use-authenticated-api', () => ({
    useAuthenticatedApi: () => ({ patchData: (...a: unknown[]) => patchData(...a) }),
}));

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

function makeReply(id: string, status: 'live' | 'archived' = 'live'): ReplyView {
    return {
        record: { id, promptId: 'p-1', authorId: 'u-2', status, audioUrl: 'https://x/a.mp3' },
        author: { id: 'u-2', handle: 'bob' },
        isRead: false,
    } as unknown as ReplyView;
}

const LIVE_VIEW = { promptId: null, status: 'live', readStatus: 'all', order: 'newest' };

function setup() {
    const qc = new QueryClient({
        defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    const wrapper = ({ children }: { children: React.ReactNode }) => (
        <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    );
    const { result } = renderHook(() => useReplyStatusMutation({ activePromptId: null }), {
        wrapper,
    });
    return { qc, result };
}

function feedItems(qc: QueryClient) {
    const data = qc.getQueryData<{ pages: { items: ReplyView[] }[] }>([
        'replies-feed',
        LIVE_VIEW,
    ]);
    return data!.pages[0].items.map((r) => r.record.id);
}

describe('useReplyStatusMutation', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        patchData.mockResolvedValue(null);
    });

    // The regression this hook was rewritten for: it used to write to
    // ['replies', activePromptId] and invalidate ['replies'], neither of which
    // reaches ['replies-feed', …]. Archiving from the inbox left the row in
    // place while showing a success toast.
    it('removes an archived reply from the inbox feed', async () => {
        const { qc, result } = setup();
        qc.setQueryData(['replies-feed', LIVE_VIEW], {
            pages: [{ items: [makeReply('r-1'), makeReply('r-2')], nextCursor: null }],
            pageParams: [undefined],
        });

        await act(async () => {
            result.current.mutate({ replyId: 'r-1', status: 'archived' });
        });

        await waitFor(() => expect(feedItems(qc)).toEqual(['r-2']));
        expect(patchData).toHaveBeenCalledWith('/replies/r-1/status', { status: 'archived' });
    });

    // R6: the only two statuses the BFF's PATCH /replies/:id/status accepts.
    // `'deleted'` used to be reachable from the row menu and 400'd at the
    // schema every time — see the pinned test in the BFF's replies.test.ts.
    it('restores an archived reply and sends a status the BFF accepts', async () => {
        const { qc, result } = setup();
        qc.setQueryData(['replies-feed', LIVE_VIEW], {
            pages: [{ items: [makeReply('r-1')], nextCursor: null }],
            pageParams: [undefined],
        });

        await act(async () => {
            result.current.mutate({ replyId: 'r-2', status: 'live' });
        });

        await waitFor(() =>
            expect(patchData).toHaveBeenCalledWith('/replies/r-2/status', { status: 'live' }),
        );
    });

    it('applies the change before the request resolves (optimistic, not refetch-driven)', async () => {
        const { qc, result } = setup();
        qc.setQueryData(['replies-feed', LIVE_VIEW], {
            pages: [{ items: [makeReply('r-1')], nextCursor: null }],
            pageParams: [undefined],
        });

        // Hold the request open — the row must already be gone.
        let release!: () => void;
        patchData.mockImplementation(
            () => new Promise<null>((res) => { release = () => res(null); }),
        );

        await act(async () => {
            result.current.mutate({ replyId: 'r-1', status: 'archived' });
        });

        await waitFor(() => expect(feedItems(qc)).toEqual([]));

        await act(async () => { release(); });
    });

    it('rolls the row back into the feed when the request fails', async () => {
        const { qc, result } = setup();
        qc.setQueryData(['replies-feed', LIVE_VIEW], {
            pages: [{ items: [makeReply('r-1'), makeReply('r-2')], nextCursor: null }],
            pageParams: [undefined],
        });
        patchData.mockRejectedValue(new Error('boom'));

        await act(async () => {
            result.current.mutate({ replyId: 'r-1', status: 'archived' });
        });

        await waitFor(() => expect(result.current.isError).toBe(true));
        // Restored to the exact pre-mutation list, order included.
        expect(feedItems(qc)).toEqual(['r-1', 'r-2']);
    });

    it('rolls back the single-reply cache too', async () => {
        const { qc, result } = setup();
        qc.setQueryData(['reply', 'r-1'], makeReply('r-1'));
        patchData.mockRejectedValue(new Error('boom'));

        await act(async () => {
            result.current.mutate({ replyId: 'r-1', status: 'archived' });
        });

        await waitFor(() => expect(result.current.isError).toBe(true));
        // Back to 'live' — not merely still present with the optimistic status.
        expect(qc.getQueryData<ReplyView>(['reply', 'r-1'])!.record.status).toBe('live');
    });
});

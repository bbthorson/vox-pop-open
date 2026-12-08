// @vitest-environment node
import { describe, it, expect, beforeEach } from 'vitest';
import { QueryClient } from '@tanstack/react-query';
import type { ReplyView } from 'shared/types/views';
import {
    applyReplyNotesToCaches,
    applyReplyStatusToCaches,
    invalidateReplyCaches,
    restoreReplyCaches,
    snapshotReplyCaches,
} from './reply-cache';

function makeReply(id: string, status: 'live' | 'archived' = 'live'): ReplyView {
    return {
        record: { id, promptId: 'p-1', authorId: 'u-2', status, audioUrl: 'https://x/a.mp3' },
        author: { id: 'u-2', handle: 'bob' },
        isRead: false,
    } as unknown as ReplyView;
}

/** The inbox's infinite-query page shape. */
function feed(...ids: string[]) {
    return {
        pages: [{ items: ids.map((id) => makeReply(id)), nextCursor: null }],
        pageParams: [undefined],
    };
}

const LIVE_VIEW = { promptId: null, status: 'live', readStatus: 'all', order: 'newest' };
const ALL_VIEW = { promptId: null, status: 'all', readStatus: 'all', order: 'newest' };
const ARCHIVED_VIEW = { promptId: null, status: 'archived', readStatus: 'all', order: 'newest' };

describe('reply-cache', () => {
    let qc: QueryClient;

    beforeEach(() => {
        qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    });

    describe('applyReplyStatusToCaches — inbox feed', () => {
        it('evicts an archived reply from a Live-filtered feed', () => {
            qc.setQueryData(['replies-feed', LIVE_VIEW], feed('r-1', 'r-2'));

            applyReplyStatusToCaches(qc, 'r-1', 'archived');

            const data = qc.getQueryData<ReturnType<typeof feed>>(['replies-feed', LIVE_VIEW]);
            expect(data!.pages[0].items.map((r) => r.record.id)).toEqual(['r-2']);
        });

        it('keeps an archived reply in an All-filtered feed, but updates its status', () => {
            qc.setQueryData(['replies-feed', ALL_VIEW], feed('r-1', 'r-2'));

            applyReplyStatusToCaches(qc, 'r-1', 'archived');

            const items = qc.getQueryData<ReturnType<typeof feed>>(['replies-feed', ALL_VIEW])!
                .pages[0].items;
            expect(items.map((r) => r.record.id)).toEqual(['r-1', 'r-2']);
            // The row stays but must now render dimmed (emphasis="subtle").
            expect(items[0].record.status).toBe('archived');
        });

        it('evicts a restored reply from an Archived-filtered feed', () => {
            qc.setQueryData(['replies-feed', ARCHIVED_VIEW], feed('r-1', 'r-2'));

            applyReplyStatusToCaches(qc, 'r-1', 'live');

            const items = qc.getQueryData<ReturnType<typeof feed>>(['replies-feed', ARCHIVED_VIEW])!
                .pages[0].items;
            expect(items.map((r) => r.record.id)).toEqual(['r-2']);
        });

        it('updates every loaded page, not just the first', () => {
            qc.setQueryData(['replies-feed', LIVE_VIEW], {
                pages: [
                    { items: [makeReply('r-1')], nextCursor: 'c1' },
                    { items: [makeReply('r-2')], nextCursor: null },
                ],
                pageParams: [undefined, 'c1'],
            });

            applyReplyStatusToCaches(qc, 'r-2', 'archived');

            const data = qc.getQueryData<ReturnType<typeof feed>>(['replies-feed', LIVE_VIEW]);
            expect(data!.pages[0].items.map((r) => r.record.id)).toEqual(['r-1']);
            expect(data!.pages[1].items).toEqual([]);
        });

        it('leaves unrelated replies untouched', () => {
            qc.setQueryData(['replies-feed', ALL_VIEW], feed('r-1', 'r-2'));

            applyReplyStatusToCaches(qc, 'r-1', 'archived');

            const items = qc.getQueryData<ReturnType<typeof feed>>(['replies-feed', ALL_VIEW])!
                .pages[0].items;
            expect(items[1].record.status).toBe('live');
        });
    });

    describe('applyReplyNotesToCaches', () => {
        it('writes saved notes into every cache that holds the reply', () => {
            // The notes field is keyed by reply and re-seeds from the cache, so
            // a cache left behind made a saved note vanish on return.
            qc.setQueryData(['replies-feed', LIVE_VIEW], feed('r-1', 'r-2'));
            qc.setQueryData(['reply-search', 'hello', LIVE_VIEW], [makeReply('r-1')]);
            qc.setQueryData(['replies', 'p-1', false], [makeReply('r-1')]);
            qc.setQueryData(['reply', 'r-1'], makeReply('r-1'));

            applyReplyNotesToCaches(qc, 'r-1', 'call back Tuesday');

            const items = qc.getQueryData<ReturnType<typeof feed>>(['replies-feed', LIVE_VIEW])!.pages[0].items;
            expect(items.map((r) => r.notes)).toEqual(['call back Tuesday', undefined]);
            expect(qc.getQueryData<ReplyView[]>(['reply-search', 'hello', LIVE_VIEW])![0].notes)
                .toBe('call back Tuesday');
            expect(qc.getQueryData<ReplyView[]>(['replies', 'p-1', false])![0].notes)
                .toBe('call back Tuesday');
            expect(qc.getQueryData<ReplyView>(['reply', 'r-1'])!.notes).toBe('call back Tuesday');
        });
    });

    describe('applyReplyStatusToCaches — other cache families', () => {
        it('evicts from search results whose own filter no longer matches', () => {
            qc.setQueryData(['reply-search', 'hello', LIVE_VIEW], [makeReply('r-1'), makeReply('r-2')]);

            applyReplyStatusToCaches(qc, 'r-1', 'archived');

            const data = qc.getQueryData<ReplyView[]>(['reply-search', 'hello', LIVE_VIEW]);
            expect(data!.map((r) => r.record.id)).toEqual(['r-2']);
        });

        it("evicts from the Prompts tab thread list when it isn't showing archived", () => {
            qc.setQueryData(['replies', 'p-1', false], [makeReply('r-1'), makeReply('r-2')]);
            qc.setQueryData(['replies', 'p-1', true], [makeReply('r-1')]);

            applyReplyStatusToCaches(qc, 'r-1', 'archived');

            expect(qc.getQueryData<ReplyView[]>(['replies', 'p-1', false])!.map((r) => r.record.id))
                .toEqual(['r-2']);
            // showArchived === true keeps it, with the new status applied.
            const shown = qc.getQueryData<ReplyView[]>(['replies', 'p-1', true])!;
            expect(shown.map((r) => r.record.id)).toEqual(['r-1']);
            expect(shown[0].record.status).toBe('archived');
        });

        it('patches the single-reply deep-link cache', () => {
            qc.setQueryData(['reply', 'r-1'], makeReply('r-1'));

            applyReplyStatusToCaches(qc, 'r-1', 'archived');

            expect(qc.getQueryData<ReplyView>(['reply', 'r-1'])!.record.status).toBe('archived');
        });

        // R6: archiving never empties the detail pane. The single-reply cache is
        // always patched, never nulled — the open reply stays readable, and its
        // "Archived" banner is what confirms the action landed.
        it('patches the single-reply cache on archive rather than nulling it', () => {
            qc.setQueryData(['reply', 'r-1'], makeReply('r-1'));

            applyReplyStatusToCaches(qc, 'r-1', 'archived');

            const single = qc.getQueryData<ReplyView>(['reply', 'r-1']);
            expect(single).not.toBeNull();
            expect(single!.record.status).toBe('archived');
        });

        it("does not touch another reply's single-reply cache", () => {
            qc.setQueryData(['reply', 'r-2'], makeReply('r-2'));

            applyReplyStatusToCaches(qc, 'r-1', 'archived');

            expect(qc.getQueryData<ReplyView>(['reply', 'r-2'])!.record.status).toBe('live');
        });

        it('updates the feed and the single-reply cache in one pass', () => {
            qc.setQueryData(['replies-feed', ALL_VIEW], feed('r-1'));
            qc.setQueryData(['reply', 'r-1'], makeReply('r-1'));

            applyReplyStatusToCaches(qc, 'r-1', 'archived');

            expect(
                qc.getQueryData<ReturnType<typeof feed>>(['replies-feed', ALL_VIEW])!.pages[0]
                    .items[0].record.status,
            ).toBe('archived');
            expect(qc.getQueryData<ReplyView>(['reply', 'r-1'])!.record.status).toBe('archived');
        });
    });

    describe('snapshot / restore', () => {
        it('restores every cache family after a failed mutation', () => {
            qc.setQueryData(['replies-feed', LIVE_VIEW], feed('r-1', 'r-2'));
            qc.setQueryData(['reply-search', 'hi', LIVE_VIEW], [makeReply('r-1')]);
            qc.setQueryData(['replies', 'p-1', false], [makeReply('r-1')]);
            qc.setQueryData(['reply', 'r-1'], makeReply('r-1'));

            const snapshot = snapshotReplyCaches(qc);
            applyReplyStatusToCaches(qc, 'r-1', 'archived');

            // Sanity: the optimistic write really happened.
            expect(
                qc.getQueryData<ReturnType<typeof feed>>(['replies-feed', LIVE_VIEW])!.pages[0].items,
            ).toHaveLength(1);

            restoreReplyCaches(qc, snapshot);

            expect(
                qc.getQueryData<ReturnType<typeof feed>>(['replies-feed', LIVE_VIEW])!.pages[0]
                    .items.map((r) => r.record.id),
            ).toEqual(['r-1', 'r-2']);
            expect(qc.getQueryData<ReplyView[]>(['reply-search', 'hi', LIVE_VIEW])).toHaveLength(1);
            expect(qc.getQueryData<ReplyView[]>(['replies', 'p-1', false])).toHaveLength(1);
            expect(qc.getQueryData<ReplyView>(['reply', 'r-1'])!.record.id).toBe('r-1');
        });

        it('snapshots the four prefixes as disjoint sets', () => {
            // `['reply']` must not swallow `['reply-search', …]` — React Query
            // compares key elements, so 'reply' !== 'reply-search'.
            qc.setQueryData(['reply', 'r-1'], makeReply('r-1'));
            qc.setQueryData(['reply-search', 'hi', LIVE_VIEW], [makeReply('r-1')]);

            const keys = snapshotReplyCaches(qc).map(([k]) => k);
            expect(keys.filter((k) => k[0] === 'reply')).toHaveLength(1);
            expect(keys.filter((k) => k[0] === 'reply-search')).toHaveLength(1);
        });
    });

    describe('invalidateReplyCaches', () => {
        it('marks all four families stale', () => {
            qc.setQueryData(['replies-feed', LIVE_VIEW], feed('r-1'));
            qc.setQueryData(['reply-search', 'hi', LIVE_VIEW], [makeReply('r-1')]);
            qc.setQueryData(['replies', 'p-1', false], [makeReply('r-1')]);
            qc.setQueryData(['reply', 'r-1'], makeReply('r-1'));

            invalidateReplyCaches(qc);

            for (const state of qc.getQueryCache().getAll()) {
                expect(state.isStaleByTime(0)).toBe(true);
            }
        });
    });
});

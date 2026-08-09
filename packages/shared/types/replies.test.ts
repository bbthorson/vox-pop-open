import { describe, expect, it } from 'vitest';
import {
    REPLY_VIEW_OPTIONS,
    replyViewFromFilters,
    replyViewToFilters,
    type ReplyFeedView,
} from './replies';

const ALL_VIEWS: readonly ReplyFeedView[] = ['unread', 'live', 'archived', 'all'];

describe('REPLY_VIEW_OPTIONS', () => {
    it('offers exactly the four composed views, in display order', () => {
        expect(REPLY_VIEW_OPTIONS.map((o) => o.value)).toEqual(ALL_VIEWS);
    });
});

describe('replyViewToFilters', () => {
    it('scopes "unread" to the live inbox', () => {
        // An unread reply that was archived should stay archived — otherwise
        // "Unread" quietly resurrects things the owner already filed away.
        expect(replyViewToFilters('unread')).toEqual({ status: 'live', readStatus: 'unread' });
    });

    it('maps the remaining views onto their status', () => {
        expect(replyViewToFilters('live')).toEqual({ status: 'live', readStatus: 'all' });
        expect(replyViewToFilters('archived')).toEqual({ status: 'archived', readStatus: 'all' });
        expect(replyViewToFilters('all')).toEqual({ status: 'all', readStatus: 'all' });
    });
});

describe('replyViewFromFilters', () => {
    it('round-trips every view', () => {
        for (const view of ALL_VIEWS) {
            expect(replyViewFromFilters(replyViewToFilters(view))).toBe(view);
        }
    });

    // Web exposes ?status=&readStatus= directly, so combinations the picker
    // cannot express do reach this. They must resolve to a real option rather
    // than leaving the trigger showing a raw value.
    it('snaps an off-menu combination to the nearest view by status', () => {
        expect(replyViewFromFilters({ status: 'live', readStatus: 'read' })).toBe('live');
        expect(replyViewFromFilters({ status: 'archived', readStatus: 'unread' })).toBe('archived');
        expect(replyViewFromFilters({ status: 'all', readStatus: 'read' })).toBe('all');
    });
});

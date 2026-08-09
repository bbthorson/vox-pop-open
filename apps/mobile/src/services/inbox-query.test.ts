import { describe, expect, it } from 'vitest';
import {
    buildFeedPath,
    buildFeedWhere,
    buildSearchPath,
    DEFAULT_INBOX_FILTERS,
    FEED_PAGE_SIZE,
    inboxFilterKey,
    orderRowsByIds,
    type InboxFilters,
} from './inbox-query';

/** Parse a built path back into its query params, so assertions are order-free. */
function paramsOf(path: string): Record<string, string> {
    return Object.fromEntries(new URLSearchParams(path.slice(path.indexOf('?') + 1)));
}

function filters(overrides: Partial<InboxFilters> = {}): InboxFilters {
    return { ...DEFAULT_INBOX_FILTERS, ...overrides };
}

describe('buildFeedPath', () => {
    it('sends the default view as the BFF filters it expands to', () => {
        const path = buildFeedPath(DEFAULT_INBOX_FILTERS, null);
        expect(path.startsWith('/replies/feed?')).toBe(true);
        expect(paramsOf(path)).toEqual({
            limit: String(FEED_PAGE_SIZE),
            status: 'live',
            readStatus: 'all',
        });
    });

    // The composed view is the whole point of the picker: one selection has to
    // become two wire params, and 'unread' is the one that sets both.
    it('expands the unread view into status + readStatus', () => {
        expect(paramsOf(buildFeedPath(filters({ view: 'unread' }), null))).toMatchObject({
            status: 'live',
            readStatus: 'unread',
        });
    });

    it('expands the archived and all views', () => {
        expect(paramsOf(buildFeedPath(filters({ view: 'archived' }), null))).toMatchObject({
            status: 'archived',
            readStatus: 'all',
        });
        expect(paramsOf(buildFeedPath(filters({ view: 'all' }), null))).toMatchObject({
            status: 'all',
            readStatus: 'all',
        });
    });

    it('omits promptId entirely when unscoped, and sends it when set', () => {
        expect(paramsOf(buildFeedPath(filters(), null))).not.toHaveProperty('promptId');
        expect(paramsOf(buildFeedPath(filters({ promptId: 'prompt-9' }), null))).toMatchObject({
            promptId: 'prompt-9',
        });
    });

    it('omits the cursor on the newest page and sends it on later ones', () => {
        expect(paramsOf(buildFeedPath(filters(), null))).not.toHaveProperty('cursor');
        expect(paramsOf(buildFeedPath(filters(), 'reply-42'))).toMatchObject({ cursor: 'reply-42' });
    });

    it('escapes a prompt id rather than splicing it into the query string', () => {
        const path = buildFeedPath(filters({ promptId: 'a&b=c' }), null);
        expect(path).toContain('promptId=a%26b%3Dc');
        expect(paramsOf(path).promptId).toBe('a&b=c');
    });
});

describe('buildSearchPath', () => {
    it('carries the query plus the same filters the feed sends', () => {
        const path = buildSearchPath('voicemail', filters({ view: 'archived', promptId: 'p1' }));
        expect(path.startsWith('/replies/search?')).toBe(true);
        expect(paramsOf(path)).toEqual({
            q: 'voicemail',
            promptId: 'p1',
            status: 'archived',
            readStatus: 'all',
        });
    });

    // Search is a single bounded server-side scan, not a paginated feed —
    // sending a limit/cursor would imply pagination the endpoint doesn't have.
    it('sends neither limit nor cursor', () => {
        const params = paramsOf(buildSearchPath('hi there', filters()));
        expect(params).not.toHaveProperty('limit');
        expect(params).not.toHaveProperty('cursor');
    });

    it('escapes the query text', () => {
        expect(paramsOf(buildSearchPath('a & b', filters())).q).toBe('a & b');
    });
});

describe('buildFeedWhere', () => {
    // The cache is the render source for filtered views too, so this predicate
    // and `buildFeedPath` have to describe the same set of replies — a drift
    // here shows up as the list changing shape when a refresh lands.
    it('matches everything for the "all" view with no prompt scope', () => {
        expect(buildFeedWhere(filters({ view: 'all' }))).toEqual({ clause: '', params: [] });
    });

    it('binds the status for the live view', () => {
        expect(buildFeedWhere(filters({ view: 'live' }))).toEqual({
            clause: 'WHERE status = ?',
            params: ['live'],
        });
    });

    it('combines status and read-state for the unread view', () => {
        expect(buildFeedWhere(filters({ view: 'unread' }))).toEqual({
            clause: 'WHERE status = ? AND is_unread = 1',
            params: ['live'],
        });
    });

    it('adds the prompt scope as a bound parameter', () => {
        expect(buildFeedWhere(filters({ view: 'archived', promptId: 'prompt-9' }))).toEqual({
            clause: 'WHERE status = ? AND prompt_id = ?',
            params: ['archived', 'prompt-9'],
        });
    });

    it('keeps a prompt scope when the view itself filters nothing', () => {
        expect(buildFeedWhere(filters({ view: 'all', promptId: 'prompt-9' }))).toEqual({
            clause: 'WHERE prompt_id = ?',
            params: ['prompt-9'],
        });
    });

    // Every `?` in the clause must have exactly one bound value or SQLite
    // silently binds NULL and the view returns nothing.
    it('binds one parameter per placeholder for every view', () => {
        for (const view of ['unread', 'live', 'archived', 'all'] as const) {
            for (const promptId of [null, 'prompt-9']) {
                const { clause, params } = buildFeedWhere({ view, promptId });
                expect(clause.split('?').length - 1).toBe(params.length);
            }
        }
    });
});

describe('inboxFilterKey', () => {
    it('projects to a fixed shape so the same filter is the same cache key', () => {
        expect(inboxFilterKey({ view: 'unread', promptId: null })).toEqual({
            view: 'unread',
            promptId: null,
        });
    });

    it('is order-independent for callers that spread the filters', () => {
        const a = inboxFilterKey({ view: 'live', promptId: 'p1' });
        const b = inboxFilterKey({ promptId: 'p1', view: 'live' });
        expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    });
});

describe('orderRowsByIds', () => {
    const rows = [{ id: 'c' }, { id: 'a' }, { id: 'b' }];

    it('reorders cached rows into the server-supplied order', () => {
        expect(orderRowsByIds(rows, ['a', 'b', 'c']).map((r) => r.id)).toEqual(['a', 'b', 'c']);
    });

    // A search hit whose row somehow isn't cached should drop out, not appear
    // as a hole the list has to render around.
    it('skips ids with no cached row', () => {
        expect(orderRowsByIds(rows, ['a', 'missing', 'b']).map((r) => r.id)).toEqual(['a', 'b']);
    });

    it('ignores cached rows the server did not return', () => {
        expect(orderRowsByIds(rows, ['b'])).toEqual([{ id: 'b' }]);
    });

    it('returns nothing for an empty id list', () => {
        expect(orderRowsByIds(rows, [])).toEqual([]);
    });
});

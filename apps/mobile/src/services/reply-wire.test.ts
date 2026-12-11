import { describe, expect, it } from 'vitest';
import {
    ReplyDownloadSchema,
    ReplyFeedSchema,
    ReplySearchSchema,
    ReplyWireSchema,
    postIdFromUri,
    toEpochMs,
    toInboxRow,
    toInboxRows,
} from './reply-wire';

/** A minimal wire item; spread over it to vary one field at a time. */
function wireFixture(overrides: Record<string, unknown> = {}) {
    return {
        uri: 'at://did:plc:abc/dev.antiphony.audio.post/reply-1',
        cid: 'bafy-reply-1',
        authorId: 'caller-uid-1',
        author: { id: 'caller-uid-1', handle: 'caller.bsky.social', displayName: 'Ada' },
        record: {
            text: '',
            reply: {
                root: { uri: 'at://did:plc:owner/dev.antiphony.audio.post/prompt-9' },
                parent: { uri: 'at://did:plc:owner/dev.antiphony.audio.post/prompt-9' },
            },
            createdAt: '2026-08-01T12:00:00.000Z',
        },
        embed: { url: 'https://cdn.example/a.m4a', durationMs: 4200 },
        transcription: 'hello there',
        isRead: false,
        status: 'live',
        aiSummary: 'A greeting.',
        ...overrides,
    };
}

describe('postIdFromUri', () => {
    it('takes the last path segment of an at:// uri', () => {
        expect(postIdFromUri('at://did:plc:abc/dev.antiphony.audio.post/reply-1')).toBe('reply-1');
    });

    it('returns the input unchanged when there is no separator', () => {
        expect(postIdFromUri('reply-1')).toBe('reply-1');
    });
});

describe('toEpochMs', () => {
    it('parses an ISO string', () => {
        expect(toEpochMs('2026-08-01T12:00:00.000Z')).toBe(Date.parse('2026-08-01T12:00:00.000Z'));
    });

    it('passes a number through', () => {
        expect(toEpochMs(1785592800000)).toBe(1785592800000);
    });

    // A NaN here would propagate into `created_at` and corrupt the feed's
    // ORDER BY, so an unparseable value must floor to 0 rather than spread.
    it('floors an unparseable string to 0 instead of NaN', () => {
        expect(toEpochMs('not-a-date')).toBe(0);
    });
});

describe('ReplyWireSchema', () => {
    it('accepts the composed reply shape', () => {
        expect(ReplyWireSchema.parse(wireFixture())).toMatchObject({
            uri: 'at://did:plc:abc/dev.antiphony.audio.post/reply-1',
            authorId: 'caller-uid-1',
        });
    });

    it('defaults isRead and status when the BFF omits them', () => {
        const parsed = ReplyWireSchema.parse(
            wireFixture({ isRead: undefined, status: undefined }),
        );
        expect(parsed.isRead).toBe(false);
        expect(parsed.status).toBe('live');
    });

    it('tolerates a null displayName (stored as null when empty)', () => {
        const parsed = ReplyWireSchema.parse(
            wireFixture({ author: { id: 'u', handle: null, displayName: null } }),
        );
        expect(parsed.author.displayName).toBeNull();
    });

    // Owner-tier fields we don't render yet must not leak into the row; Zod
    // stripping them is what keeps `toInboxRow` honest. `notes` and the AI
    // scores used to be among them and are now modelled; the labels and the
    // processing status are not.
    it('strips unmodelled owner-tier fields', () => {
        const parsed = ReplyWireSchema.parse(
            wireFixture({ aiLabels: ['praise'], aiStatus: 'complete' }),
        );
        expect(parsed).not.toHaveProperty('aiLabels');
        expect(parsed).not.toHaveProperty('aiStatus');
    });

    it('carries owner-tier notes through', () => {
        expect(ReplyWireSchema.parse(wireFixture({ notes: 'call back Tuesday' })).notes).toBe(
            'call back Tuesday',
        );
    });

    it('rejects an item with no uri', () => {
        expect(() => ReplyWireSchema.parse(wireFixture({ uri: undefined }))).toThrow();
    });
});

describe('toInboxRow', () => {
    it('never caches a signed playback URL, which expires within the hour', () => {
        const signed = 'https://api.antiphony.dev/api/v1/audio?url=blobs%2Fvoxpop%2Fcid&exp=1760000000&sig=abc';
        const row = toInboxRow(ReplyWireSchema.parse(wireFixture({ embed: { url: signed, durationMs: 4200 } })), 1_000);
        expect(row.audio_url).toBeNull();
    });

    it('maps a composed reply onto an inbox row', () => {
        const row = toInboxRow(ReplyWireSchema.parse(wireFixture()), 1_000);

        expect(row).toEqual({
            id: 'reply-1',
            prompt_id: 'prompt-9',
            caller_uid: 'caller-uid-1',
            caller_label: 'Ada',
            audio_url: 'https://cdn.example/a.m4a',
            duration_ms: 4200,
            transcript: 'hello there',
            summary: 'A greeting.',
            sentiment: null,
            energy_level: null,
            engagement_score: null,
            is_unread: 1,
            status: 'live',
            notes: null,
            local_dirty: null,
            created_at: Date.parse('2026-08-01T12:00:00.000Z'),
            updated_at: 1_000,
        });
    });

    it('carries the AI scores onto the row', () => {
        const row = toInboxRow(
            ReplyWireSchema.parse(
                wireFixture({ sentiment: 'Positive', energyLevel: 'High', engagementScore: 8 }),
            ),
            1_000,
        );
        expect(row).toMatchObject({ sentiment: 'Positive', energy_level: 'High', engagement_score: 8 });
    });

    // The enums are the BFF's; a value outside them is a contract break, and
    // rejecting it here is what `wire.contract.test.ts` relies on.
    it('rejects a sentiment the BFF never sends', () => {
        expect(ReplyWireSchema.safeParse(wireFixture({ sentiment: 'Ecstatic' })).success).toBe(false);
    });

    // A row off the wire has no unconfirmed local write by definition — the
    // flags are re-applied from the cached copy by `reconcileCachedRow`, not
    // carried in from the network.
    it('never claims a locally-owned field is dirty', () => {
        const row = toInboxRow(
            ReplyWireSchema.parse(wireFixture({ status: 'archived', notes: 'mine' })),
        );
        expect(row.local_dirty).toBeNull();
        expect(row.notes).toBe('mine');
    });

    it('stores absent notes as null rather than undefined', () => {
        // The column is nullable, and `undefined` would bind as a missing
        // parameter rather than as SQL NULL.
        expect(toInboxRow(ReplyWireSchema.parse(wireFixture({ notes: undefined }))).notes).toBeNull();
    });

    // `status` is what makes the archived views answerable from the cache, so
    // it has to survive the projection rather than defaulting to 'live'.
    it('carries the inbox status through to the row', () => {
        const row = toInboxRow(ReplyWireSchema.parse(wireFixture({ status: 'archived' })));
        expect(row.status).toBe('archived');
    });

    // is_unread is the INVERSE of isRead and stored as 0/1, not a boolean —
    // two chances to get it backwards, so pin both directions.
    it('inverts isRead into the 0/1 is_unread column', () => {
        const unread = toInboxRow(ReplyWireSchema.parse(wireFixture({ isRead: false })));
        const read = toInboxRow(ReplyWireSchema.parse(wireFixture({ isRead: true })));
        expect(unread.is_unread).toBe(1);
        expect(read.is_unread).toBe(0);
    });

    it('falls back to the handle when displayName is empty', () => {
        const row = toInboxRow(
            ReplyWireSchema.parse(
                wireFixture({ author: { id: 'u', handle: 'caller.bsky.social', displayName: null } }),
            ),
        );
        expect(row.caller_label).toBe('caller.bsky.social');
    });

    it('leaves caller_label null when neither name nor handle is present', () => {
        const row = toInboxRow(
            ReplyWireSchema.parse(wireFixture({ author: { id: 'u', handle: null, displayName: null } })),
        );
        expect(row.caller_label).toBeNull();
    });

    it('nulls audio fields when the embed is absent', () => {
        const row = toInboxRow(ReplyWireSchema.parse(wireFixture({ embed: undefined })));
        expect(row.audio_url).toBeNull();
        expect(row.duration_ms).toBeNull();
    });

    it('nulls prompt_id when the post carries no reply ref', () => {
        const row = toInboxRow(
            ReplyWireSchema.parse(
                wireFixture({ record: { text: '', createdAt: '2026-08-01T12:00:00.000Z' } }),
            ),
        );
        expect(row.prompt_id).toBeNull();
    });
});

describe('ReplyFeedSchema', () => {
    it('parses a page and defaults a missing cursor to null', () => {
        const feed = ReplyFeedSchema.parse({ items: [wireFixture()] });
        expect(feed.nextCursor).toBeNull();
        expect(feed.items).toHaveLength(1);
    });

    it('maps a whole page with one shared timestamp', () => {
        const feed = ReplyFeedSchema.parse({
            items: [wireFixture(), wireFixture({ uri: 'at://x/y/reply-2' })],
            nextCursor: 'cursor-2',
        });
        const rows = toInboxRows(feed.items, 555);

        expect(rows.map((r) => r.id)).toEqual(['reply-1', 'reply-2']);
        expect(rows.every((r) => r.updated_at === 555)).toBe(true);
    });
});

describe('ReplySearchSchema', () => {
    it('parses a result set and echoes the query', () => {
        const result = ReplySearchSchema.parse({ items: [wireFixture()], query: 'hello' });
        expect(result.query).toBe('hello');
        expect(toInboxRows(result.items).map((r) => r.id)).toEqual(['reply-1']);
    });

    // The search route has no cursor — it is a bounded scan. A schema that
    // defaulted one in would invite a caller to page something unpageable.
    it('has no nextCursor to default', () => {
        expect(ReplySearchSchema.parse({ items: [], query: 'hi' })).not.toHaveProperty(
            'nextCursor',
        );
    });

    it('rejects a response with no query echo', () => {
        expect(() => ReplySearchSchema.parse({ items: [] })).toThrow();
    });
});

describe('ReplyDownloadSchema', () => {
    it('accepts a resolved mp3 rendition', () => {
        expect(
            ReplyDownloadSchema.parse({
                url: 'https://rendition.example/a.mp3?sig=x',
                filename: 'my-show-best-take-ada.mp3',
                format: 'mp3',
            }).format,
        ).toBe('mp3');
    });

    // The route degrades to the raw stored blob when no rendition is available,
    // and the download hook must not reject that.
    it('accepts the original-blob fallback', () => {
        expect(
            ReplyDownloadSchema.parse({
                url: 'https://cdn.example/bafy-abc',
                filename: 'my-show-best-take-ada.mp3',
                format: 'original',
            }).format,
        ).toBe('original');
    });

    it('rejects an unknown format rather than passing it to the OS', () => {
        expect(() =>
            ReplyDownloadSchema.parse({ url: 'https://x/y', filename: 'a.wav', format: 'wav' }),
        ).toThrow();
    });
});

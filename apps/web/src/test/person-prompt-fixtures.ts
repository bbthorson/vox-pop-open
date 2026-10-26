import { EnrichedReplierSchema, type EnrichedReplier } from 'shared/types/views';

/**
 * Fixtures for the Relationships drill-in tests. Built through the real
 * schemas rather than cast, so a fixture that stops matching the shape the
 * app parses fails here instead of passing a test against an impossible object.
 */

const CREATED = '2026-10-01T12:00:00.000Z';

/** One item of `GET /prompts/by-author/{uid}` (or `GET /prompts/{id}`), as the BFF sends it. */
export function wirePrompt(id: string, authorId: string, title: string, replyCount = 0) {
    return {
        uri: `at://did:web:voxpop.audio/dev.antiphony.audio.post/${id}`,
        cid: `bafy${id}`,
        kind: 'prompt',
        authorId,
        record: { text: `${title} body`, title, createdAt: CREATED },
        embed: {
            $type: 'dev.antiphony.embed.audio#view',
            url: `https://audio.example.com/${id}.webm`,
            waveform: [0, 50, 100],
        },
        viewer: { isAuthor: false, canReply: true },
        author: { id: authorId, handle: 'alice' },
        replyCount,
        status: 'live',
    };
}

export const wirePage = (items: unknown[], nextCursor: string | null = null) => ({ items, nextCursor });

/**
 * A replier with a public account AND contact details on the row: the case
 * the drill-in must never leak (§ 4.3). The BFF omits contact PII for handle
 * holders, so `phoneNumber` here is the defence-in-depth fixture, not a shape
 * production sends.
 */
export function personWithHandle(overrides: Partial<EnrichedReplier> = {}): EnrichedReplier {
    return EnrichedReplierSchema.parse({
        profile: { id: 'alice-uid', handle: 'alice', displayName: 'Alice', avatarUrl: null },
        totalReplies: 4,
        firstReplyAt: CREATED,
        lastReplyDate: CREATED,
        phoneNumber: '+15551234567',
        ...overrides,
    });
}

/** A caller-ID contact: `handle: ''`, a phone number, no public account. */
export function personWithoutHandle(handle: '' | undefined = ''): EnrichedReplier {
    return EnrichedReplierSchema.parse({
        profile: { id: 'caller-uid', ...(handle === undefined ? {} : { handle }) },
        totalReplies: 1,
        firstReplyAt: CREATED,
        lastReplyDate: CREATED,
        phoneNumber: '+15559876543',
    });
}

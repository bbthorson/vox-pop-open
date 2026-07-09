import { describe, it, expect } from 'vitest';
import type { ProfileView } from 'shared/types/views';
import type { ReplyAppEnrichmentRecord } from 'shared/types/records';
import type { AntiphonyPostView } from './antiphony-post-view.js';
import { composeReplyViews } from './composed-reply-view.js';

/**
 * Unit tests for the PURE `composeReplyViews` merge (identity + enrichment +
 * transcript + owner-tier gating). The async batched-fetch wrapper
 * (`composeRepliesForView`) is covered indirectly by the route tests.
 */

const CREATED = new Date('2026-07-05T00:00:00Z');

function post(overrides: Partial<AntiphonyPostView> = {}): AntiphonyPostView {
    return {
        uri: 'at://did:web:voxpop.audio/dev.antiphony.audio.post/reply9',
        cid: 'bafyreply',
        kind: 'reply',
        authorId: 'responder-uid',
        record: {
            text: '',
            createdAt: CREATED,
            reply: {
                root: { uri: 'at://x/dev.antiphony.audio.post/prompt1', cid: 'bafyp' },
                parent: { uri: 'at://x/dev.antiphony.audio.post/prompt1', cid: 'bafyp' },
            },
        },
        viewer: { isAuthor: false, canReply: true },
        ...overrides,
    } as AntiphonyPostView;
}

const responderProfile = {
    id: 'responder-uid',
    handle: 'responder.bsky.social',
    displayName: 'Responder',
    phoneNumber: '+15550001111',
} as ProfileView;

function ctx(overrides: {
    identities?: Map<string, ProfileView>;
    enrichments?: Map<string, ReplyAppEnrichmentRecord>;
    isRootAuthor?: boolean;
}) {
    return {
        identities: overrides.identities ?? new Map([['responder-uid', responderProfile]]),
        enrichments: overrides.enrichments ?? new Map(),
        isRootAuthor: overrides.isRootAuthor ?? true,
    };
}

describe('composeReplyViews — identity', () => {
    it('hydrates the flat authorId to the full profile (incl. PII) for the thread-root owner', () => {
        const [view] = composeReplyViews([post()], ctx({ isRootAuthor: true }));
        expect(view.author.id).toBe('responder-uid');
        expect(view.author.handle).toBe('responder.bsky.social');
        expect(view.author.phoneNumber).toBe('+15550001111');
    });

    it('projects the author to the PII-stripped basic shape for a non-owner viewer', () => {
        const [view] = composeReplyViews([post()], ctx({ isRootAuthor: false }));
        expect(view.author.id).toBe('responder-uid');
        expect(view.author.handle).toBe('responder.bsky.social');
        expect(view.author.phoneNumber).toBeUndefined();
    });

    it('falls back to an id-only author when the profile is missing', () => {
        const [view] = composeReplyViews([post()], ctx({ identities: new Map() }));
        expect(view.author).toEqual({ id: 'responder-uid' });
    });
});

describe('composeReplyViews — enrichment (owner-gated)', () => {
    const enr = new Map<string, ReplyAppEnrichmentRecord>([
        ['reply9', {
            id: 'reply9',
            sentiment: 'Positive',
            energyLevel: 'High',
            engagementScore: 9,
            aiSummary: 'A warm note',
            notes: 'Regular caller',
            status: 'archived',
            readAt: CREATED,
        }],
    ]);

    it('folds the private cluster + read-state + status for the owner', () => {
        const [view] = composeReplyViews([post()], ctx({ enrichments: enr, isRootAuthor: true }));
        expect(view.sentiment).toBe('Positive');
        expect(view.engagementScore).toBe(9);
        expect(view.notes).toBe('Regular caller');
        expect(view.status).toBe('archived');
        expect(view.isRead).toBe(true);
    });

    it('withholds the entire private cluster from a non-owner, defaulting status/read', () => {
        const [view] = composeReplyViews([post()], ctx({ enrichments: enr, isRootAuthor: false }));
        expect(view.sentiment).toBeUndefined();
        expect(view.notes).toBeUndefined();
        expect(view.status).toBe('live');
        expect(view.isRead).toBe(false);
    });

    it('defaults isRead=false when the enrichment doc has no readAt', () => {
        const noRead = new Map<string, ReplyAppEnrichmentRecord>([['reply9', { id: 'reply9', sentiment: 'Neutral' }]]);
        const [view] = composeReplyViews([post()], ctx({ enrichments: noRead, isRootAuthor: true }));
        expect(view.isRead).toBe(false);
        expect(view.sentiment).toBe('Neutral');
    });
});

describe('composeReplyViews — transcript (Antiphony-first)', () => {
    const withEmbedTranscript = post({
        embed: {
            $type: 'dev.antiphony.embed.audio#view',
            url: 'https://s/reply.webm',
            transcript: { segments: [], text: 'antiphony transcript' },
        },
    } as Partial<AntiphonyPostView>);

    it('prefers the Antiphony embed transcript over the enrichment fallback', () => {
        const enr = new Map<string, ReplyAppEnrichmentRecord>([['reply9', { id: 'reply9', transcription: 'voxpop fallback' }]]);
        const [view] = composeReplyViews([withEmbedTranscript], ctx({ enrichments: enr }));
        expect(view.transcription).toBe('antiphony transcript');
    });

    it('falls back to the enrichment transcription when Antiphony has none', () => {
        const enr = new Map<string, ReplyAppEnrichmentRecord>([['reply9', { id: 'reply9', transcription: 'voxpop fallback' }]]);
        const [view] = composeReplyViews([post()], ctx({ enrichments: enr }));
        expect(view.transcription).toBe('voxpop fallback');
    });
});

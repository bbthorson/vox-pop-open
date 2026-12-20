import { describe, it, expect } from 'vitest';
import type { ProfileView } from 'shared/types/views';
import type { ReplyAppEnrichmentRecord } from 'shared/types/records';
import type { AntiphonyPostView } from './antiphony-post-view.js';
import { composeReplyViews } from './composed-reply-view.js';
import { expectNoUndeclaredFields } from '../testing/contract.js';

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
    viewerDisplayNames?: Record<string, string>;
    isRootAuthor?: boolean;
}) {
    return {
        identities: overrides.identities ?? new Map([['responder-uid', responderProfile]]),
        enrichments: overrides.enrichments ?? new Map(),
        viewerDisplayNames: overrides.viewerDisplayNames,
        isRootAuthor: overrides.isRootAuthor ?? true,
    };
}

describe('composeReplyViews — identity', () => {
    it('hydrates the flat authorId to the full profile for the thread-root owner', () => {
        const [view] = composeReplyViews([post()], ctx({ isRootAuthor: true }));
        expect(view.author.id).toBe('responder-uid');
        expect(view.author.handle).toBe('responder.bsky.social');
    });

    it('gives the owner only the public profile fields, not the replier\'s private state', () => {
        const rich = {
            ...responderProfile,
            email: 'responder@example.com',
            usageIntent: 'private onboarding answer',
            lastSeenAt: new Date('2026-06-01T00:00:00Z'),
            unreadReplyCount: 4,
            newReplierCount: 2,
            showBlueskyPublicly: false,
            bluesky: { handle: 'r.bsky.social', did: 'did:plc:abc' },
            settings: { theme: 'dark' },
        } as ProfileView;
        const [view] = composeReplyViews(
            [post()],
            ctx({ identities: new Map([['responder-uid', rich]]), isRootAuthor: true }),
        );
        const wireAuthor = JSON.parse(JSON.stringify(view.author));
        for (const field of [
            'usageIntent', 'lastSeenAt', 'unreadReplyCount', 'newReplierCount',
            'showBlueskyPublicly', 'settings', 'tier',
        ]) {
            expect(wireAuthor).not.toHaveProperty(field);
        }
        // The atproto identity is public, so the owner sees who replied.
        expect(wireAuthor.bluesky).toEqual({ handle: 'r.bsky.social', did: 'did:plc:abc' });
    });

    it.each([true, false])('emits only fields /replies/feed declares (isRootAuthor: %s)', (isRootAuthor) => {
        const rich = {
            ...responderProfile,
            email: 'responder@example.com',
            usageIntent: 'private onboarding answer',
            lastSeenAt: new Date('2026-06-01T00:00:00Z'),
            unreadReplyCount: 4,
            tier: 'creator_pro',
        } as ProfileView;
        const views = composeReplyViews(
            [post()],
            ctx({ identities: new Map([['responder-uid', rich]]), isRootAuthor }),
        );
        // Through JSON, as the wire sees it (drops undefined keys, Dates -> strings).
        const body = JSON.parse(JSON.stringify({ success: true, data: { items: views, nextCursor: null } }));
        expectNoUndeclaredFields(body, 'get', '/api/v1/replies/feed');
    });

    it('gives the owner no phone number for an author with a handle', () => {
        const [view] = composeReplyViews(
            [post()],
            ctx({ identities: new Map([['responder-uid', responderProfile]]), isRootAuthor: true }),
        );
        expect(view.author.handle).toBe('responder.bsky.social');
        expect(view.author).not.toHaveProperty('phoneNumber');
    });

    it('keeps the owner-visible phone number for an author with no handle', () => {
        for (const handle of [undefined, '']) {
            const caller = {
                id: 'responder-uid',
                handle,
                phoneNumber: '+15550001111',
            } as ProfileView;
            const [view] = composeReplyViews(
                [post()],
                ctx({ identities: new Map([['responder-uid', caller]]), isRootAuthor: true }),
            );
            expect(view.author.phoneNumber).toBe('+15550001111');
        }
    });

    // The replier's plan is account-management state, not identity. It reaches
    // here because `loadUserProfiles` returns the Self-derived `ProfileView`,
    // and since `tier` gained a `.default('free')` it is now always populated —
    // so without the strip it would ride on every author in every feed page.
    it('strips the account-entitlement cluster from the author, even for the owner', () => {
        const paidResponder = {
            ...responderProfile,
            tier: 'creator_pro',
            tierSource: 'manual_grant',
            tierGrantedBy: 'admin-uid',
        } as ProfileView;

        const [view] = composeReplyViews(
            [post()],
            ctx({
                identities: new Map([['responder-uid', paidResponder]]),
                isRootAuthor: true,
            }),
        );

        // Identity survives...
        expect(view.author.handle).toBe('responder.bsky.social');
        // ...the billing relationship does not.
        for (const field of ['tier', 'tierSource', 'tierGrantedAt', 'tierGrantedBy']) {
            expect(view.author).not.toHaveProperty(field);
        }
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

describe('composeReplyViews — viewerDisplayName', () => {
    it('attaches the viewer-saved display name for matching replier authorId', () => {
        const [view] = composeReplyViews(
            [post({ authorId: 'caller-1' })],
            ctx({ viewerDisplayNames: { 'caller-1': 'Aunt Linda' } }),
        );
        expect(view.viewerDisplayName).toBe('Aunt Linda');
    });

    it('omits viewerDisplayName when none is saved for the author', () => {
        const [view] = composeReplyViews(
            [post({ authorId: 'caller-2' })],
            ctx({ viewerDisplayNames: { 'caller-1': 'Aunt Linda' } }),
        );
        expect(view.viewerDisplayName).toBeUndefined();
    });
});

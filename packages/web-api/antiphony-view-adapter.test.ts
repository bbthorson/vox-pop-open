import { describe, it, expect } from 'vitest';
import { PromptViewSchema, ReplyViewSchema } from 'shared/types/views';
import {
    postIdFromUri,
    promptSummaryToPromptView,
    antiphonyReplyToReplyView,
    PromptSummaryWireSchema,
    ComposedReplyViewWireSchema,
} from './antiphony-view-adapter';

const CREATED = new Date('2026-07-05T00:00:00Z');

function promptWireFixture() {
    return PromptSummaryWireSchema.parse({
        uri: 'at://did:web:voxpop.audio/dev.antiphony.audio.post/prompt123',
        cid: 'bafyprompt',
        kind: 'prompt',
        authorId: 'author-uid',
        authorDid: 'did:plc:author',
        record: { text: 'What did you think of the show?', title: 'The headline', createdAt: CREATED },
        embed: {
            $type: 'dev.antiphony.embed.audio#view',
            url: 'https://signed.example.com/prompt.webm?sig=x',
            durationMs: 12000,
            waveform: [0, 50, 100],
            transcript: { segments: [], text: 'spoken prompt transcript' },
        },
        viewer: { isAuthor: true, canReply: true },
        replyCount: 3,
        lastReplyAt: CREATED,
    });
}

function replyWireFixture(overrides: Record<string, unknown> = {}) {
    // A composed reply from the BFF: flat authorId + hydrated `author`, minimal
    // embed (url + waveform, no durationMs/transcript). The owner-tier private
    // cluster is absent by default; `overrides` populates it for the merge test.
    return ComposedReplyViewWireSchema.parse({
        uri: 'at://did:web:voxpop.audio/dev.antiphony.audio.post/reply9',
        cid: 'bafyreply',
        kind: 'reply',
        authorId: 'responder-uid',
        author: { id: 'responder-uid', handle: 'responder.bsky.social', displayName: 'Responder', phoneNumber: '+15550001111' },
        record: {
            text: '',
            createdAt: CREATED,
            reply: {
                root: { uri: 'at://did:web:voxpop.audio/dev.antiphony.audio.post/prompt123', cid: 'bafyprompt' },
                parent: { uri: 'at://did:web:voxpop.audio/dev.antiphony.audio.post/prompt123', cid: 'bafyprompt' },
            },
        },
        embed: {
            $type: 'dev.antiphony.embed.audio#view',
            url: 'https://signed.example.com/reply.webm?sig=y',
            waveform: [0, 15, 100, 40],
        },
        viewer: { isAuthor: false, canReply: true },
        ...overrides,
    });
}

describe('postIdFromUri', () => {
    it('returns the last path segment of an at:// uri', () => {
        expect(postIdFromUri('at://did:web:voxpop.audio/dev.antiphony.audio.post/abc123')).toBe('abc123');
    });
    it('returns the input unchanged when there is no slash', () => {
        expect(postIdFromUri('abc123')).toBe('abc123');
    });
});

describe('promptSummaryToPromptView', () => {
    it('maps title/body, audio, transcript, and counts onto a valid PromptView', () => {
        const view = promptSummaryToPromptView(promptWireFixture());
        expect(() => PromptViewSchema.parse(view)).not.toThrow();

        expect(view.uri).toBe('at://did:web:voxpop.audio/dev.antiphony.audio.post/prompt123');
        expect(view.record.id).toBe('prompt123');
        expect(view.record.authorId).toBe('author-uid');
        expect(view.author.id).toBe('author-uid');
        // Antiphony `title` → legacy title (headline); `text` → description (body).
        expect(view.record.title).toBe('The headline');
        expect(view.record.description).toBe('What did you think of the show?');
        expect(view.record.audioUrl).toBe('https://signed.example.com/prompt.webm?sig=x');
        // Waveform re-normalized 0–100 → 0–1.
        expect(view.record.waveformPeaks).toEqual([0, 0.5, 1]);
        expect(view.replyCount).toBe(3);
        expect(view.transcription).toBe('spoken prompt transcript');
    });

    it('leaves the F4 enrichment cluster empty', () => {
        const view = promptSummaryToPromptView(promptWireFixture());
        expect(view.analytics).toBeUndefined();
        expect(view.aiSummary).toBeUndefined();
    });

    it('falls back to body text when no title, empty audioUrl when no embed', () => {
        const base = promptWireFixture();
        const view = promptSummaryToPromptView({
            ...base,
            record: { ...base.record, title: undefined },
            embed: undefined,
        });
        expect(view.record.title).toBe('What did you think of the show?');
        expect(view.record.audioUrl).toBe('');
        expect(view.transcription).toBeUndefined();
        expect(view.record.waveformPeaks).toBeUndefined();
    });
});

describe('antiphonyReplyToReplyView', () => {
    it('maps a reply post onto a valid ReplyView with the thread root as promptId', () => {
        const view = antiphonyReplyToReplyView(replyWireFixture(), 'viewer-uid');
        expect(() => ReplyViewSchema.parse(view)).not.toThrow();

        expect(view.record.id).toBe('reply9');
        // promptId is the thread ROOT, not the parent segment.
        expect(view.record.promptId).toBe('prompt123');
        expect(view.record.authorId).toBe('responder-uid');
        // Author is now the BFF-hydrated profile, not an id-only stub.
        expect(view.author.id).toBe('responder-uid');
        expect(view.author.handle).toBe('responder.bsky.social');
        expect(view.record.audioUrl).toBe('https://signed.example.com/reply.webm?sig=y');
        // recipient is the dashboard viewer (the prompt owner).
        expect(view.recipient.id).toBe('viewer-uid');
        // Read-state comes off the composed view; unread by default.
        expect(view.isRead).toBe(false);
        // Minimal embed (no durationMs) → no derived duration.
        expect(view.duration).toBeUndefined();
        expect(view.record.audioDurationSec).toBeUndefined();
    });

    it('folds the F4 enrichment cluster off the composed wire when present', () => {
        const view = antiphonyReplyToReplyView(
            replyWireFixture({
                isRead: true,
                status: 'archived',
                sentiment: 'Positive',
                energyLevel: 'High',
                engagementScore: 8,
                aiSummary: 'A warm thank-you',
                notes: 'Regular caller',
                transcription: 'thanks so much for the show',
            }),
            'viewer-uid',
        );
        expect(() => ReplyViewSchema.parse(view)).not.toThrow();
        expect(view.isRead).toBe(true);
        expect(view.record.status).toBe('archived');
        expect(view.sentiment).toBe('Positive');
        expect(view.energyLevel).toBe('High');
        expect(view.engagementScore).toBe(8);
        expect(view.aiSummary).toBe('A warm thank-you');
        expect(view.notes).toBe('Regular caller');
        expect(view.transcription).toBe('thanks so much for the show');
    });

    it('leaves the enrichment cluster empty for a non-owner (bare) composed reply', () => {
        const view = antiphonyReplyToReplyView(replyWireFixture(), 'viewer-uid');
        expect(view.sentiment).toBeUndefined();
        expect(view.engagementScore).toBeUndefined();
        expect(view.notes).toBeUndefined();
        expect(view.record.status).toBe('live');
    });
});

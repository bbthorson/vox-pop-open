import { describe, it, expect } from 'vitest';
import { PromptViewSchema, ReplyViewSchema } from 'shared/types/views';
import {
    postIdFromUri,
    promptSummaryToPromptView,
    antiphonyReplyToReplyView,
    PromptSummaryWireSchema,
    AntiphonyPostViewSchema,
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

function replyWireFixture() {
    // Mirrors a real anon reply captured from api.antiphony.dev: flat authorId,
    // NO authorDid, minimal embed (url + waveform, no durationMs/transcript).
    return AntiphonyPostViewSchema.parse({
        uri: 'at://did:web:voxpop.audio/dev.antiphony.audio.post/reply9',
        cid: 'bafyreply',
        kind: 'reply',
        authorId: 'responder-uid',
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
        expect(view.author.id).toBe('responder-uid');
        expect(view.record.audioUrl).toBe('https://signed.example.com/reply.webm?sig=y');
        // recipient is the dashboard viewer (the prompt owner).
        expect(view.recipient.id).toBe('viewer-uid');
        // No app-layer read-state on Antiphony reads yet — defaults to unread.
        expect(view.isRead).toBe(false);
        // Minimal embed (no durationMs) → no derived duration.
        expect(view.duration).toBeUndefined();
        expect(view.record.audioDurationSec).toBeUndefined();
    });

    it('leaves the F4 reply enrichment cluster empty', () => {
        const view = antiphonyReplyToReplyView(replyWireFixture(), 'viewer-uid');
        expect(view.sentiment).toBeUndefined();
        expect(view.engagementScore).toBeUndefined();
        expect(view.notes).toBeUndefined();
    });
});

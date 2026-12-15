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
            transcript: {
                segments: [{ startMs: 0, endMs: 1800, text: 'spoken prompt transcript' }],
                text: 'spoken prompt transcript',
            },
            processing: { transcribe: 'ready' },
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
        expect(view.durationMs).toBe(12000);
        // Timed captions and authorship ride through for the share video.
        expect(view.transcriptSegments).toEqual([
            { startMs: 0, endMs: 1800, text: 'spoken prompt transcript' },
        ]);
        expect(view.transcriptStatus).toBe('ready');
        expect(view.viewerIsAuthor).toBe(true);
    });

    it('carries the app-layer status, defaulting to live', () => {
        expect(promptSummaryToPromptView(promptWireFixture()).record.status).toBe('live');
        const archived = PromptSummaryWireSchema.parse({ ...promptWireFixture(), status: 'archived' });
        expect(promptSummaryToPromptView(archived).record.status).toBe('archived');
    });

    it('carries visibility, defaulting to public for a BFF that predates unlisting', () => {
        expect(promptSummaryToPromptView(promptWireFixture()).visibility).toBe('public');
        const unlisted = PromptSummaryWireSchema.parse({ ...promptWireFixture(), visibility: 'unlisted' });
        expect(promptSummaryToPromptView(unlisted).visibility).toBe('unlisted');
    });

    it('leaves analytics undefined when nothing was observed, and aiSummary always', () => {
        const view = promptSummaryToPromptView(promptWireFixture());
        expect(view.analytics).toBeUndefined();
        expect(view.aiSummary).toBeUndefined();
    });

    it('lifts the engagement rollup into analytics, beside reach', () => {
        const wire = PromptSummaryWireSchema.parse({
            ...promptWireFixture(),
            views: 40,
            engagement: {
                avgEngagementScore: 7.25,
                sentimentBreakdown: { positive: 3, neutral: 0, negative: 1 },
                scored: 4,
                pending: 2,
                gated: 0,
            },
        });
        const view = promptSummaryToPromptView(wire);

        expect(() => PromptViewSchema.parse(view)).not.toThrow();
        expect(view.analytics).toEqual({
            views: 40,
            listens: undefined,
            avgEngagementScore: 7.25,
            sentimentBreakdown: { positive: 3, neutral: 0, negative: 1 },
            enrichment: { scored: 4, pending: 2, gated: 0 },
        });
    });

    it('composes analytics from the rollup alone for a prompt reach never saw', () => {
        const wire = PromptSummaryWireSchema.parse({
            ...promptWireFixture(),
            engagement: {
                avgEngagementScore: null,
                sentimentBreakdown: { positive: 0, neutral: 0, negative: 0 },
                scored: 0,
                pending: 0,
                gated: 3,
            },
        });
        const analytics = promptSummaryToPromptView(wire).analytics;

        expect(analytics?.views).toBeUndefined();
        expect(analytics?.avgEngagementScore).toBeNull();
        expect(analytics?.enrichment?.gated).toBe(3);
    });

    it('falls back to body text when no title, empty audioUrl when no embed', () => {
        const base = promptWireFixture();
        const view = promptSummaryToPromptView({
            ...base,
            record: { ...base.record, title: undefined },
            embed: undefined,
        });
        expect(view.record.title).toBe('What did you think of the show?');
        // The body became the headline, so it is not also the description —
        // otherwise every surface prints it twice.
        expect(view.record.description).toBeUndefined();
        expect(view.record.audioUrl).toBe('');
        expect(view.transcription).toBeUndefined();
        expect(view.durationMs).toBeUndefined();
        expect(view.record.waveformPeaks).toBeUndefined();
        expect(view.transcriptSegments).toBeUndefined();
        expect(view.transcriptStatus).toBeUndefined();
    });
});

describe('antiphonyReplyToReplyView', () => {
    it('does not invent private-profile defaults for the author the BFF sent', () => {
        const { author } = replyWireFixture();
        // `tier: 'free'` / `unreadReplyCount: 0` came from parsing the author as the
        // wide profile; the BFF never sends either to a reply's author.
        expect(author).not.toHaveProperty('tier');
        expect(author).not.toHaveProperty('unreadReplyCount');
        expect(author).not.toHaveProperty('newReplierCount');
    });

    it('keeps a reply whose enrichment was gated (owner not on Creator Pro)', () => {
        // This parse used to reject `gated`, and every list read drops a reply
        // that fails to parse, so these vanished from the web inbox.
        const view = antiphonyReplyToReplyView(replyWireFixture({ aiStatus: 'gated' }), 'viewer-uid');
        expect(() => ReplyViewSchema.parse(view)).not.toThrow();
        expect(view.record.id).toBe('reply9');
    });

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

/**
 * The processed-variant alignment (`specs/archive/antiphony-contract-adoption.md` § 5
 * phase 4).
 *
 * **Where the resolution actually happens.** Antiphony's `AudioPostService`
 * hydrator calls `resolveAudioVariant` and serves `url`, `durationMs` and
 * `waveform` already resolved against the processed variant; the variant fields
 * that function needs (`processedBlobCid`, `processedDurationMs`,
 * `waveformPeaks`) are internal storage state that `toProcessingView` strips
 * before anything crosses the wire. So the BFF cannot call `resolveAudioVariant`
 * — it never receives its inputs — and does not need to.
 *
 * What Vox Pop owns is not re-separating them. This adapter is the one place
 * the three come apart: `url` becomes `record.audioUrl`, `waveform` becomes
 * `record.waveformPeaks`, and `durationMs` becomes `duration` /
 * `record.audioDurationSec`. Reading any one of them from somewhere other than
 * this embed — a cached duration from upload time, say — is what would put a
 * scrubber out of alignment with the audio under it. These pin that they are
 * read as a set.
 */
describe('processed audio variants stay aligned', () => {
    /** Post-processing embed: trimmed audio, so URL, duration and peaks all moved. */
    const PROCESSED_EMBED = {
        $type: 'dev.antiphony.embed.audio#view' as const,
        url: 'https://signed.example.com/prompt-denoised.mp3?sig=z',
        // Shorter than the original take: `trim` cut the leading silence.
        durationMs: 9500,
        // Recomputed over the trimmed variant, so a different shape entirely.
        waveform: [10, 90, 40, 0],
        processing: { denoise: 'ready' as const, trim: 'ready' as const, waveform: 'ready' as const },
    };

    it('carries a prompt’s processed url, duration and peaks from one embed', () => {
        const base = promptWireFixture();
        const view = promptSummaryToPromptView(
            PromptSummaryWireSchema.parse({ ...base, embed: PROCESSED_EMBED }),
        );

        expect(view.record.audioUrl).toBe(PROCESSED_EMBED.url);
        // Not the original 12000ms take's peaks — the variant's own.
        expect(view.record.waveformPeaks).toEqual([0.1, 0.9, 0.4, 0]);
    });

    it('derives a reply’s duration from the same embed that supplied the url', () => {
        const view = antiphonyReplyToReplyView(
            replyWireFixture({ embed: { ...PROCESSED_EMBED, url: 'https://signed.example.com/reply-trimmed.mp3' } }),
            'viewer-uid',
        );

        expect(view.record.audioUrl).toBe('https://signed.example.com/reply-trimmed.mp3');
        // 9500ms is the TRIMMED duration. A scrubber drawn against the
        // pre-processing 12000ms would run past the end of the audio served.
        expect(view.duration).toBe(9.5);
        expect(view.record.audioDurationSec).toBe(10);
        expect(view.record.waveformPeaks).toEqual([0.1, 0.9, 0.4, 0]);
    });

    /**
     * The stage map is what a client polls on. It survived being dropped once
     * already (the fork did not model `embed.processing`, and Zod strips unknown
     * keys), so parsing it through the wire schema is worth an assertion.
     */
    it('keeps the per-stage status on the parsed wire view', () => {
        const parsed = PromptSummaryWireSchema.parse({ ...promptWireFixture(), embed: PROCESSED_EMBED });
        expect(parsed.embed?.processing).toEqual({ denoise: 'ready', trim: 'ready', waveform: 'ready' });
    });
});

import { describe, it, expect } from 'vitest';
import {
    StrongRefSchema,
    ReplyRefSchema,
    AudioEmbedSchema,
    AudioEmbedViewSchema,
    TimedTranscriptSchema,
    AudioPostRecordSchema,
    TranscriptEnrichmentRecordSchema,
    ActorProfileRecordSchema,
    AudioPostViewSchema,
    ViewerStateSchema,
} from './audio';
import { CreateAudioPostRequestSchema } from '../api-codecs';

/**
 * Two kinds of test live in this file, and the difference matters now that
 * `types/audio.ts` is a re-export rather than a copy:
 *
 *  1. **Vox Pop's own behaviour** — the `httpsUrl()` tightening on
 *     `AudioEmbedView.url`, and the `CreateAudioPostRequest` codec. Nobody
 *     upstream tests these because they do not exist upstream.
 *  2. **Assertions against the PINNED contract** — the invariants this repo
 *     relies on holding in `@antiphony/shared@0.5.0`. Antiphony tests its own
 *     schemas; these exist so raising that pin has to answer for a behaviour
 *     change here rather than discovering it in production. That is the whole
 *     point of pinning exactly, and a test is what makes the pin mean something.
 */

const STRONGREF = { uri: 'at://did:plc:abc/dev.antiphony.audio.post/3kj', cid: 'bafyabc' };

const AUDIO_EMBED = {
    $type: 'dev.antiphony.embed.audio' as const,
    audio: { $type: 'blob' as const, ref: { $link: 'bafyaudio' }, mimeType: 'audio/webm', size: 1024 },
    durationMs: 12500,
    alt: 'A spoken reply',
    waveform: [0, 50, 100, 25],
};

describe('StrongRef / ReplyRef', () => {
    it('accepts a valid StrongRef', () => {
        expect(StrongRefSchema.parse(STRONGREF)).toEqual(STRONGREF);
    });

    it('rejects a non-at:// uri', () => {
        expect(() => StrongRefSchema.parse({ uri: 'https://x/y', cid: 'b' })).toThrow();
    });

    it('requires both root and parent on a ReplyRef', () => {
        expect(ReplyRefSchema.parse({ root: STRONGREF, parent: STRONGREF })).toBeTruthy();
        expect(() => ReplyRefSchema.parse({ root: STRONGREF })).toThrow();
    });
});

describe('AudioEmbed (record) + AudioEmbedView (hydrated)', () => {
    it('round-trips the stored embed (blob, no transcript)', () => {
        const parsed = AudioEmbedSchema.parse(AUDIO_EMBED);
        // `ref` is the canonical atproto `{ $link: cid }` envelope, not a bare
        // string — Antiphony rejects a string ref (see BlobRefSchema; F7 E1).
        expect(parsed.audio.ref.$link).toBe('bafyaudio');
        expect(parsed.durationMs).toBe(12500);
        // The stored embed has no transcript field — it's lifted onto the view.
        expect('transcript' in parsed).toBe(false);
    });

    it('round-trips the hydrated view (signed url + lifted transcript)', () => {
        const view = {
            $type: 'dev.antiphony.embed.audio#view' as const,
            url: 'https://signed.example.com/audio.webm?sig=x',
            durationMs: 12500,
            transcript: { segments: [{ startMs: 0, endMs: 1000, text: 'Hi' }], text: 'Hi' },
        };
        const parsed = AudioEmbedViewSchema.parse(view);
        expect(parsed.url).toContain('signed');
        expect(parsed.transcript?.segments[0].text).toBe('Hi');
    });

    /**
     * The one field this repo narrows. Upstream types `url` as
     * `z.string().url()`, which is `new URL()` and therefore accepts
     * `javascript:` — the M7 finding. The value reaches `<audio src>`, so the
     * scheme check has to survive the move to the published contract.
     */
    describe('url is narrowed to http(s) — audit M7', () => {
        const view = (url: string) => ({ $type: 'dev.antiphony.embed.audio#view' as const, url });

        it.each(['javascript:alert(1)', 'data:text/html,<script>x</script>', 'file:///etc/passwd'])(
            'rejects %s, which a bare .url() would accept',
            (url) => {
                expect(() => AudioEmbedViewSchema.parse(view(url))).toThrow();
            },
        );

        it('accepts the signed https URL Antiphony actually serves', () => {
            expect(AudioEmbedViewSchema.parse(view('https://r2.example/blob?sig=x')).url).toContain('https://');
        });

        it('trims incidental whitespace rather than rejecting it', () => {
            expect(AudioEmbedViewSchema.parse(view('  https://r2.example/a.webm  ')).url).toBe(
                'https://r2.example/a.webm',
            );
        });
    });

    /**
     * `embed.processing` is the field the hand-maintained copy of this module
     * failed to model, and Zod strips unknown keys — so the BFF was discarding
     * Antiphony's stage state at its own boundary, leaving nothing downstream
     * able to tell "transcript not requested" from "transcript still pending".
     * `reply-enrichment.ts` branches on exactly that distinction.
     */
    it('keeps per-stage processing status instead of stripping it', () => {
        const parsed = AudioEmbedViewSchema.parse({
            $type: 'dev.antiphony.embed.audio#view' as const,
            url: 'https://signed.example.com/a.webm',
            processing: { transcribe: 'pending', denoise: 'ready' },
        });
        expect(parsed.processing).toEqual({ transcribe: 'pending', denoise: 'ready' });
    });
});

describe('TimedTranscript', () => {
    it('round-trips segments + optional rollup', () => {
        const t = { segments: [{ startMs: 0, endMs: 500, text: 'a' }, { startMs: 500, endMs: 900, text: 'b' }], text: 'a b' };
        expect(TimedTranscriptSchema.parse(t).segments).toHaveLength(2);
    });

    it('allows omitting the text rollup', () => {
        const t = { segments: [{ startMs: 0, endMs: 1, text: 'x' }] };
        expect(TimedTranscriptSchema.parse(t).text).toBeUndefined();
    });
});

describe('AudioPostRecord (single collection; reply-presence discriminator)', () => {
    const base = {
        id: 'post1',
        cid: 'bafyrecord',
        originAppId: 'vox-pop',
        authorId: 'user1',
        text: 'What did you think?',
        embed: AUDIO_EMBED,
        createdAt: new Date('2026-06-26T00:00:00Z'),
    };

    it('round-trips a prompt-kind post (no reply)', () => {
        const parsed = AudioPostRecordSchema.parse({ ...base, kind: 'prompt', title: 'A question' });
        expect(parsed.kind).toBe('prompt');
        expect(parsed.reply).toBeUndefined();
        expect(parsed.title).toBe('A question');
    });

    it('round-trips a reply-kind post (with reply StrongRefs)', () => {
        const parsed = AudioPostRecordSchema.parse({
            ...base,
            kind: 'reply',
            text: '',
            reply: { root: STRONGREF, parent: STRONGREF },
            // The recipient facet — denormalized at write time so "replies whose
            // root author is X" is one indexed query rather than a thread walk.
            rootAuthorId: 'creator1',
        });
        expect(parsed.kind).toBe('reply');
        expect(parsed.reply?.root.cid).toBe('bafyabc');
        // Reply text may be empty (pure-audio reply).
        expect(parsed.text).toBe('');
    });

    it('requires the tenancy key (originAppId)', () => {
        const { originAppId, ...noTenancy } = base;
        void originAppId;
        expect(() => AudioPostRecordSchema.parse({ ...noTenancy, kind: 'prompt' })).toThrow();
    });

    /**
     * The record CID is the content address every StrongRef rides on. The copy
     * this module replaced did not model it at all — the clearest single piece
     * of evidence that the fork had stopped tracking the contract.
     */
    it('requires the record cid', () => {
        const { cid, ...noCid } = base;
        void cid;
        expect(() => AudioPostRecordSchema.parse({ ...noCid, kind: 'prompt' })).toThrow();
    });
});

describe('TranscriptEnrichmentRecord (platform enrichment, by StrongRef)', () => {
    it('round-trips a transcript enrichment record', () => {
        const rec = {
            id: 'tr1',
            subject: STRONGREF,
            transcript: { segments: [{ startMs: 0, endMs: 1000, text: 'Hello' }] },
            lang: 'en',
            model: 'whisper-x',
            createdAt: new Date('2026-06-26T00:00:00Z'),
        };
        const parsed = TranscriptEnrichmentRecordSchema.parse(rec);
        expect(parsed.subject.uri).toContain('at://');
        expect(parsed.transcript.segments[0].text).toBe('Hello');
    });
});

describe('ActorProfileRecord', () => {
    it('round-trips an all-optional profile', () => {
        expect(ActorProfileRecordSchema.parse({ handle: 'brad', usageIntent: 'Podcaster' }).handle).toBe('brad');
        expect(ActorProfileRecordSchema.parse({})).toEqual({});
    });
});

describe('AudioPostView (record + viewer state)', () => {
    /**
     * Note the FLAT `authorId`. Antiphony is headless — profiles live in the
     * calling app — so a post view identifies its author by opaque id. The copy
     * this module replaced still modelled a nested `author` object that nothing
     * has produced since #681, which is why both `packages/bff-client` and the
     * BFF had hand-written their own wire schema to say what this one now says.
     */
    it('round-trips a hydrated view with embed view + viewer', () => {
        const view = {
            uri: 'at://did:plc:abc/dev.antiphony.audio.post/3kj',
            cid: 'bafyabc',
            kind: 'prompt' as const,
            authorId: 'user1',
            authorDid: 'did:plc:abc',
            record: { text: 'Q?', title: 'A question', createdAt: new Date('2026-06-26T00:00:00Z') },
            embed: {
                $type: 'dev.antiphony.embed.audio#view' as const,
                url: 'https://signed.example.com/a.webm',
            },
            viewer: { isAuthor: true },
        };
        const parsed = AudioPostViewSchema.parse(view);
        expect(parsed.viewer.isAuthor).toBe(true);
        expect(parsed.embed?.url).toContain('signed');
        expect(parsed.authorId).toBe('user1');
    });

    /** The nested embed is the tightened one, not upstream's bare `.url()`. */
    it('applies the url narrowing through the nested embed', () => {
        const view = {
            uri: 'at://did:plc:abc/dev.antiphony.audio.post/3kj',
            cid: 'bafyabc',
            kind: 'prompt' as const,
            authorId: 'user1',
            record: { text: 'Q?', createdAt: new Date('2026-06-26T00:00:00Z') },
            embed: { $type: 'dev.antiphony.embed.audio#view' as const, url: 'javascript:alert(1)' },
            viewer: {},
        };
        expect(() => AudioPostViewSchema.parse(view)).toThrow();
    });

    it('defaults viewer.isAuthor to false', () => {
        expect(ViewerStateSchema.parse({}).isAuthor).toBe(false);
    });
});

describe('CreateAudioPostRequest codec', () => {
    it('defaults text to empty string and accepts a reply', () => {
        const parsed = CreateAudioPostRequestSchema.parse({
            embed: AUDIO_EMBED,
            reply: { root: STRONGREF, parent: STRONGREF },
        });
        expect(parsed.text).toBe('');
        expect(parsed.reply?.parent.uri).toContain('at://');
    });

    it('accepts a prompt create (title + text, no reply)', () => {
        const parsed = CreateAudioPostRequestSchema.parse({ text: 'desc', title: 'Headline', embed: AUDIO_EMBED });
        expect(parsed.title).toBe('Headline');
        expect(parsed.reply).toBeUndefined();
    });

    it('rejects a reply with a title', () => {
        expect(() => CreateAudioPostRequestSchema.parse({
            embed: AUDIO_EMBED, reply: { root: STRONGREF, parent: STRONGREF }, title: 'nope',
        })).toThrow();
    });

    it('rejects a completely empty post (no text, no embed)', () => {
        expect(() => CreateAudioPostRequestSchema.parse({ text: '   ' })).toThrow();
    });
});

describe('cross-field invariants (Gemini #680)', () => {
    const base = {
        id: 'p', cid: 'bafyrecord', originAppId: 'vox-pop', authorId: 'u', embed: AUDIO_EMBED,
        text: 'x', createdAt: new Date('2026-06-26T00:00:00Z'),
    };
    const REPLY_REF = { root: STRONGREF, parent: STRONGREF };

    it('rejects kind=reply without a reply ref', () => {
        expect(() => AudioPostRecordSchema.parse({ ...base, kind: 'reply' })).toThrow();
    });

    it('rejects kind=reply that carries a title', () => {
        expect(() => AudioPostRecordSchema.parse({
            ...base, kind: 'reply', title: 'no', reply: REPLY_REF, rootAuthorId: 'creator1',
        })).toThrow();
    });

    it('rejects kind=reply that is missing its rootAuthorId recipient facet', () => {
        expect(() => AudioPostRecordSchema.parse({ ...base, kind: 'reply', reply: REPLY_REF })).toThrow();
    });

    it('rejects kind=prompt that carries a reply ref', () => {
        expect(() => AudioPostRecordSchema.parse({ ...base, kind: 'prompt', reply: REPLY_REF })).toThrow();
    });

    it('rejects a transcript segment with endMs < startMs', () => {
        expect(() => TimedTranscriptSchema.parse({ segments: [{ startMs: 1000, endMs: 500, text: 'x' }] })).toThrow();
    });
});

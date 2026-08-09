import { describe, expect, it } from 'vitest';
import type { PromptItem } from './prompt-wire';
import { VoicemailRoutingSchema, resolveVoicemailTarget } from './voicemail-wire';

function prompt(over: Partial<PromptItem> = {}): PromptItem {
    return {
        id: 'p1',
        uri: 'at://did:plc:owner/dev.antiphony.audio.post/p1',
        title: 'Prompt 1',
        audioUrl: null,
        durationMs: null,
        replyCount: 0,
        status: 'live',
        createdAt: 1_000,
        lastReplyAt: null,
        ...over,
    };
}

describe('VoicemailRoutingSchema', () => {
    it('parses the routing payload and defaults the extension map', () => {
        expect(VoicemailRoutingSchema.parse({ defaultPromptId: null })).toEqual({
            defaultPromptId: null,
            extensions: {},
        });
    });

    it('keeps a populated extension map', () => {
        const parsed = VoicemailRoutingSchema.parse({ defaultPromptId: 'p1', extensions: { '2': 'p2' } });
        expect(parsed.extensions['2']).toBe('p2');
    });
});

describe('resolveVoicemailTarget', () => {
    const older = prompt({ id: 'old', title: 'Older', createdAt: 1 });
    const newest = prompt({ id: 'new', title: 'Newest', createdAt: 2 });

    it('names the newest live prompt when nothing is pinned', () => {
        const target = resolveVoicemailTarget({ defaultPromptId: null, extensions: {} }, [
            older,
            newest,
        ]);
        expect(target).toEqual({ kind: 'latest', prompt: newest });
    });

    it('names the pinned prompt when one is set', () => {
        const target = resolveVoicemailTarget({ defaultPromptId: 'old', extensions: {} }, [
            older,
            newest,
        ]);
        expect(target).toEqual({ kind: 'pinned', prompt: older });
    });

    it('resolves a pin to an archived prompt — archiving is not deleting', () => {
        const archived = prompt({ id: 'arch', title: 'Archived', status: 'archived' });
        const target = resolveVoicemailTarget({ defaultPromptId: 'arch', extensions: {} }, [
            archived,
            newest,
        ]);
        expect(target).toEqual({ kind: 'pinned', prompt: archived });
    });

    it('falls back to the newest live prompt when the pin no longer exists', () => {
        // Mirrors the BFF's own rule: a deleted pin is not an error, it is a
        // fallback — and the screen has to say so rather than name the ghost.
        const target = resolveVoicemailTarget({ defaultPromptId: 'deleted', extensions: {} }, [
            older,
            newest,
        ]);
        expect(target).toEqual({ kind: 'stale-pin', prompt: newest });
    });

    it('reports nothing to answer with when there are no live prompts', () => {
        expect(resolveVoicemailTarget({ defaultPromptId: null, extensions: {} }, [])).toEqual({
            kind: 'none',
        });
        expect(
            resolveVoicemailTarget({ defaultPromptId: 'deleted', extensions: {} }, [
                prompt({ status: 'archived' }),
            ]),
        ).toEqual({ kind: 'none' });
    });

    it('treats an unreadable routing config as "nothing pinned"', () => {
        // The read is allowed to fail — the fallback it would have described is
        // what telephony does anyway.
        expect(resolveVoicemailTarget(null, [newest])).toEqual({ kind: 'latest', prompt: newest });
        expect(resolveVoicemailTarget(undefined, [newest])).toEqual({
            kind: 'latest',
            prompt: newest,
        });
    });
});

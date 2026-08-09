import { describe, expect, it } from 'vitest';
import type { PromptItem } from './prompt-wire';
import {
    FOLLOW_LATEST,
    VoicemailDefaultSchema,
    VoicemailRoutingSchema,
    promptIdFromPickerValue,
    resolveVoicemailTarget,
    voicemailPromptChoices,
} from './voicemail-wire';

/**
 * The resolution and eligibility RULES are covered in
 * `packages/shared/types/voicemail.test.ts`, where they now live. What is left
 * for this file is mobile's side of the seam: the wire schemas, and that
 * `PromptItem` actually satisfies the shared generic — a binding that would
 * otherwise only be checked by tsc, and only until someone widened a type.
 */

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

describe('VoicemailDefaultSchema', () => {
    it('parses the PUT echo in both directions', () => {
        expect(VoicemailDefaultSchema.parse({ defaultPromptId: 'p1' }).defaultPromptId).toBe('p1');
        expect(VoicemailDefaultSchema.parse({ defaultPromptId: null }).defaultPromptId).toBeNull();
    });

    it('rejects a missing field rather than reading it as a cleared pin', () => {
        // `undefined` and `null` mean opposite things here — "the server said
        // something we don't understand" vs "there is no pin".
        expect(() => VoicemailDefaultSchema.parse({})).toThrow();
    });
});

describe('the shared rules, bound to PromptItem', () => {
    const older = prompt({ id: 'old', title: 'Older', createdAt: 1 });
    const newest = prompt({ id: 'new', title: 'Newest', createdAt: 2 });

    it('resolves a target over mobile prompt items', () => {
        expect(resolveVoicemailTarget({ defaultPromptId: null, extensions: {} }, [older, newest])).toEqual({
            kind: 'latest',
            prompt: newest,
        });
        expect(resolveVoicemailTarget({ defaultPromptId: 'old', extensions: {} }, [older, newest])).toEqual({
            kind: 'pinned',
            prompt: older,
        });
    });

    it('returns the items themselves as choices, not projections of them', () => {
        // The screen reads `.title` and `.status` off what comes back, so the
        // binding has to preserve identity rather than reshape.
        expect(voicemailPromptChoices([older, newest], null)).toEqual([newest, older]);
    });
});

describe('promptIdFromPickerValue', () => {
    it('maps the sentinel to null and everything else through', () => {
        expect(promptIdFromPickerValue(FOLLOW_LATEST)).toBeNull();
        expect(promptIdFromPickerValue('p1')).toBe('p1');
    });
});

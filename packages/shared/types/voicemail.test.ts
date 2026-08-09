import { describe, expect, it } from 'vitest';
import {
    MAX_EXTENSIONS,
    applyExtensionChange,
    extensionForPrompt,
    newestLivePrompt,
    resolveVoicemailTarget,
    validateExtension,
    voicemailExtensionRows,
    voicemailPromptChoices,
    type VoicemailPromptCandidate,
} from './voicemail';

function prompt(over: Partial<VoicemailPromptCandidate> = {}): VoicemailPromptCandidate {
    return { id: 'p1', title: 'Prompt 1', status: 'live', createdAt: 1_000, ...over };
}

describe('newestLivePrompt', () => {
    it('answers null when nothing is live', () => {
        expect(newestLivePrompt([prompt({ status: 'archived' })])).toBeNull();
        expect(newestLivePrompt([])).toBeNull();
    });

    it('skips archived prompts even when they are newer', () => {
        const live = prompt({ id: 'live', createdAt: 1 });
        expect(newestLivePrompt([prompt({ id: 'arch', status: 'archived', createdAt: 99 }), live])).toBe(
            live,
        );
    });

    it('takes the newest of several live prompts', () => {
        const newest = prompt({ id: 'new', createdAt: 3 });
        expect(newestLivePrompt([prompt({ id: 'a', createdAt: 1 }), newest, prompt({ id: 'b', createdAt: 2 })])).toBe(
            newest,
        );
    });
});

describe('resolveVoicemailTarget', () => {
    const older = prompt({ id: 'old', title: 'Older', createdAt: 1 });
    const newest = prompt({ id: 'new', title: 'Newest', createdAt: 2 });

    it('names the newest live prompt when nothing is pinned', () => {
        expect(resolveVoicemailTarget({ defaultPromptId: null }, [older, newest])).toEqual({
            kind: 'latest',
            prompt: newest,
        });
    });

    it('names the pinned prompt when one resolves', () => {
        expect(resolveVoicemailTarget({ defaultPromptId: 'old' }, [older, newest])).toEqual({
            kind: 'pinned',
            prompt: older,
        });
    });

    it('honours a pin onto an archived prompt — the server still would', () => {
        const archived = prompt({ id: 'arch', status: 'archived', createdAt: 5 });
        expect(resolveVoicemailTarget({ defaultPromptId: 'arch' }, [archived, newest])).toEqual({
            kind: 'pinned',
            prompt: archived,
        });
    });

    it('falls back to the newest live prompt when the pin no longer exists', () => {
        expect(resolveVoicemailTarget({ defaultPromptId: 'deleted' }, [older, newest])).toEqual({
            kind: 'stale-pin',
            prompt: newest,
        });
    });

    it('answers none when there is nothing to reach', () => {
        expect(resolveVoicemailTarget({ defaultPromptId: null }, [])).toEqual({ kind: 'none' });
        expect(resolveVoicemailTarget({ defaultPromptId: 'gone' }, [])).toEqual({ kind: 'none' });
        expect(
            resolveVoicemailTarget({ defaultPromptId: null }, [prompt({ status: 'archived' })]),
        ).toEqual({ kind: 'none' });
    });

    it('treats a missing routing read as unpinned rather than erroring', () => {
        // The screen renders before the routing query resolves, and a failed
        // read means "we can't confirm a pin" — which is the fallback anyway.
        expect(resolveVoicemailTarget(null, [newest])).toEqual({ kind: 'latest', prompt: newest });
        expect(resolveVoicemailTarget(undefined, [newest])).toEqual({ kind: 'latest', prompt: newest });
    });
});

describe('voicemailPromptChoices', () => {
    const live = prompt({ id: 'live', createdAt: 2 });
    const older = prompt({ id: 'older', createdAt: 1 });
    const archived = prompt({ id: 'arch', status: 'archived', createdAt: 3 });

    it('offers live prompts newest first', () => {
        expect(voicemailPromptChoices([older, live], null).map((p) => p.id)).toEqual(['live', 'older']);
    });

    it('does not offer archived prompts', () => {
        expect(voicemailPromptChoices([live, archived], null).map((p) => p.id)).toEqual(['live']);
    });

    it('keeps an archived prompt that is the current pin', () => {
        // Otherwise the picker's value is absent from its own options and the
        // control renders blank or raw — see SheetPicker's unmatched-value note.
        expect(voicemailPromptChoices([live, archived], 'arch').map((p) => p.id)).toEqual([
            'arch',
            'live',
        ]);
    });

    it('does not mutate the caller’s array', () => {
        const input = [older, live];
        voicemailPromptChoices(input, null);
        expect(input.map((p) => p.id)).toEqual(['older', 'live']);
    });
});

describe('extensionForPrompt', () => {
    it('inverts the digits→prompt map', () => {
        expect(extensionForPrompt({ '101': 'a', '2': 'b' }, 'b')).toBe('2');
    });

    it('answers null for a prompt with no code', () => {
        expect(extensionForPrompt({ '101': 'a' }, 'b')).toBeNull();
        expect(extensionForPrompt({}, 'a')).toBeNull();
    });
});

describe('validateExtension', () => {
    it('accepts 1–6 digits', () => {
        expect(validateExtension('1', 'p', {})).toBeNull();
        expect(validateExtension('123456', 'p', {})).toBeNull();
    });

    it('rejects anything that is not dialable digits', () => {
        for (const bad of ['', '1234567', 'abc', '1a', '1 2', '#1', '-1', '1.5']) {
            expect(validateExtension(bad, 'p', {})).toBe('invalid-format');
        }
    });

    it('rejects a code another prompt already holds', () => {
        expect(validateExtension('101', 'p', { '101': 'other' })).toBe('taken');
    });

    it('allows a prompt to keep its own code', () => {
        // Re-saving an unchanged row must not read as a conflict with itself.
        expect(validateExtension('101', 'p', { '101': 'p' })).toBeNull();
    });

    it('rejects a new assignment past the cap', () => {
        const full = Object.fromEntries(
            Array.from({ length: MAX_EXTENSIONS }, (_, i) => [String(i + 1), `p${i}`]),
        );
        expect(validateExtension('999', 'new-prompt', full)).toBe('too-many');
    });

    it('lets a prompt at the cap MOVE its own code — a move is not an addition', () => {
        const full = Object.fromEntries(
            Array.from({ length: MAX_EXTENSIONS }, (_, i) => [String(i + 1), `p${i}`]),
        );
        expect(validateExtension('999', 'p0', full)).toBeNull();
    });
});

describe('applyExtensionChange', () => {
    it('assigns a code to a prompt that had none', () => {
        expect(applyExtensionChange({ '1': 'a' }, 'b', '2')).toEqual({ '1': 'a', '2': 'b' });
    });

    it('MOVES a code rather than leaving the old key dangling', () => {
        // The server does this in a transaction; a client cache that merely
        // added would show the prompt answering to two codes.
        expect(applyExtensionChange({ '101': 'a', '5': 'b' }, 'a', '202')).toEqual({
            '5': 'b',
            '202': 'a',
        });
    });

    it('clears a prompt’s code with null', () => {
        expect(applyExtensionChange({ '101': 'a', '5': 'b' }, 'a', null)).toEqual({ '5': 'b' });
    });

    it('does not mutate the input map', () => {
        const input = { '101': 'a' };
        applyExtensionChange(input, 'a', '202');
        expect(input).toEqual({ '101': 'a' });
    });
});

describe('voicemailExtensionRows', () => {
    const live = prompt({ id: 'live', createdAt: 2 });
    const older = prompt({ id: 'older', createdAt: 1 });
    const archived = prompt({ id: 'arch', status: 'archived', createdAt: 3 });

    it('pairs each live prompt with its code, newest first', () => {
        expect(voicemailExtensionRows([older, live], { '7': 'older' })).toEqual([
            { prompt: live, extension: null },
            { prompt: older, extension: '7' },
        ]);
    });

    it('omits an archived prompt with no code', () => {
        expect(voicemailExtensionRows([live, archived], {}).map((r) => r.prompt.id)).toEqual(['live']);
    });

    it('keeps an archived prompt that still HOLDS a code', () => {
        // That code is still being read out to callers; without a row for it
        // there is nowhere in either app to take it back.
        expect(voicemailExtensionRows([live, archived], { '9': 'arch' })).toEqual([
            { prompt: archived, extension: '9' },
            { prompt: live, extension: null },
        ]);
    });
});

import { describe, it, expect } from 'vitest';
import { fileExtensionFromUri, recordingFileName, resolveRecordingMimeType } from './audio-mime';

describe('fileExtensionFromUri', () => {
    it('reads the extension off an expo-audio file URI', () => {
        expect(fileExtensionFromUri('file:///data/user/0/com.voxpop.mobile/cache/AV/rec.m4a')).toBe(
            'm4a',
        );
    });

    it('lowercases', () => {
        expect(fileExtensionFromUri('file:///cache/REC.M4A')).toBe('m4a');
    });

    it('ignores a query string and fragment', () => {
        expect(fileExtensionFromUri('file:///cache/rec.m4a?v=2#top')).toBe('m4a');
    });

    it('ignores dots in the directory path', () => {
        expect(fileExtensionFromUri('file:///cache/v1.2/recording')).toBe('');
    });

    it('returns empty for a file with no extension', () => {
        expect(fileExtensionFromUri('file:///cache/recording')).toBe('');
    });

    it('does not treat a dotfile as an extension', () => {
        expect(fileExtensionFromUri('file:///cache/.keep')).toBe('');
    });
});

describe('resolveRecordingMimeType', () => {
    it('maps the .m4a the Android recorder produces to audio/mp4', () => {
        // Not `audio/m4a` — see the module comment. The BFF's typeless-upload
        // default is audio/mp4 *because* that is the mobile recorder's shape.
        expect(resolveRecordingMimeType('file:///cache/rec.m4a')).toEqual({
            ok: true,
            mimeType: 'audio/mp4',
            extension: 'm4a',
        });
    });

    it.each([
        ['file:///cache/rec.mp4', 'audio/mp4'],
        ['file:///cache/rec.mp3', 'audio/mpeg'],
        ['file:///cache/rec.wav', 'audio/wav'],
        ['file:///cache/rec.webm', 'audio/webm'],
        ['file:///cache/rec.ogg', 'audio/ogg'],
    ])('maps %s to %s', (uri, expected) => {
        const result = resolveRecordingMimeType(uri);
        expect(result.ok && result.mimeType).toBe(expected);
    });

    it('rejects .3gp rather than guessing — the BFF does not accept it', () => {
        // RecordingPresets.LOW_QUALITY would produce this on Android. Guessing a
        // type here would upload bytes Antiphony cannot decode, which surfaces as
        // a broken prompt instead of a failed upload.
        const result = resolveRecordingMimeType('file:///cache/rec.3gp');
        expect(result.ok).toBe(false);
        expect(!result.ok && result.message).toContain('.3gp');
    });

    it('rejects .caf (the iOS default container) for the same reason', () => {
        expect(resolveRecordingMimeType('file:///cache/rec.caf').ok).toBe(false);
    });

    it('rejects a URI with no extension', () => {
        const result = resolveRecordingMimeType('file:///cache/rec');
        expect(result.ok).toBe(false);
        expect(!result.ok && result.message).toMatch(/no file extension/i);
    });
});

describe('recordingFileName', () => {
    it('builds a labelled filename that keeps the real extension', () => {
        expect(recordingFileName('m4a')).toBe('prompt.m4a');
        expect(recordingFileName('m4a', 'reply')).toBe('reply.m4a');
    });
});

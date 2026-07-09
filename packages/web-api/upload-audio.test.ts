import { describe, it, expect } from 'vitest';
import { normalizeAudioMimeType } from './upload-audio';

describe('normalizeAudioMimeType', () => {
    it('keeps a bare allowed audio type unchanged', () => {
        expect(normalizeAudioMimeType('audio/webm', 'prompt.webm')).toBe('audio/webm');
        expect(normalizeAudioMimeType('audio/m4a', 'prompt.m4a')).toBe('audio/m4a');
    });

    it('strips codec parameters MediaRecorder appends', () => {
        expect(normalizeAudioMimeType('audio/webm;codecs=opus', 'prompt.webm')).toBe('audio/webm');
        expect(normalizeAudioMimeType('audio/mp4; codecs="mp4a.40.2"', 'prompt.m4a')).toBe('audio/mp4');
    });

    it('falls back to the filename extension for a generic/empty type', () => {
        expect(normalizeAudioMimeType('application/octet-stream', 'reply.webm')).toBe('audio/webm');
        expect(normalizeAudioMimeType('', 'reply.m4a')).toBe('audio/m4a');
        expect(normalizeAudioMimeType(undefined, 'reply.webm')).toBe('audio/webm');
    });
});

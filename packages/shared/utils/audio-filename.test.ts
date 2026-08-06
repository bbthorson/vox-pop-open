import { describe, it, expect } from 'vitest';
import { slugifyFilenamePart, buildAudioDownloadFilename } from './audio-filename';

describe('slugifyFilenamePart', () => {
    it('lowercases and separator-joins ordinary text', () => {
        expect(slugifyFilenamePart('My Great Show')).toBe('my-great-show');
    });

    it('folds accented Latin instead of dropping it', () => {
        // The NFKD + combining-mark strip is the whole reason this isn't `caf`.
        expect(slugifyFilenamePart('Café Über')).toBe('cafe-uber');
    });

    it('collapses runs of punctuation into a single separator', () => {
        expect(slugifyFilenamePart('Ep. 12 — "Whatever!!"')).toBe('ep-12-whatever');
    });

    it('never emits a character that could break out of a header or a path', () => {
        const hostile = 'a"b\\c/d\r\nX-Injected: yes\u0000e';
        const slug = slugifyFilenamePart(hostile);
        expect(slug).toBe('a-b-c-d-x-injected-yes-e');
        expect(slug).toMatch(/^[a-z0-9-]*$/);
    });

    it('returns empty for input with nothing transliterable', () => {
        expect(slugifyFilenamePart('日本語')).toBe('');
        expect(slugifyFilenamePart('   ')).toBe('');
        expect(slugifyFilenamePart(null)).toBe('');
        expect(slugifyFilenamePart(undefined)).toBe('');
    });

    it('caps length without leaving a dangling separator', () => {
        const slug = slugifyFilenamePart('aaaaaaaaaa bbbbbbbbbb cccccccccc', 21);
        expect(slug.length).toBeLessThanOrEqual(21);
        expect(slug.endsWith('-')).toBe(false);
    });
});

describe('buildAudioDownloadFilename', () => {
    it('joins show, prompt, and replier in that order', () => {
        expect(
            buildAudioDownloadFilename({ show: 'The Show', prompt: 'Best Concert?', replier: 'alice.bsky.social' }),
        ).toBe('the-show-best-concert-alice-bsky-social.mp3');
    });

    it('drops parts that slugify away rather than emitting empty segments', () => {
        expect(buildAudioDownloadFilename({ show: null, prompt: 'Best Concert?', replier: '   ' })).toBe(
            'best-concert.mp3',
        );
    });

    it('falls back to a generic stem when nothing survives', () => {
        expect(buildAudioDownloadFilename({ show: '日本語', prompt: null })).toBe('audio.mp3');
    });

    it('honours an explicit extension and sanitises it too', () => {
        expect(buildAudioDownloadFilename({ prompt: 'Hi', extension: 'wav' })).toBe('hi.wav');
        // A traversal attempt cannot survive the slug — the dots and slashes
        // become separators and the leading run is trimmed.
        expect(buildAudioDownloadFilename({ prompt: 'Hi', extension: '../etc' })).toBe('hi.etc');
    });
});

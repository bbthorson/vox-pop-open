import { describe, it, expect } from 'vitest';
import { slugifyFilenamePart, buildAudioDownloadFilename, buildContentDisposition } from './audio-filename';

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

describe('buildContentDisposition', () => {
    it('emits both the ASCII fallback and the RFC 5987 form', () => {
        expect(buildContentDisposition('my-show-prompt-alice.mp3')).toBe(
            `attachment; filename="my-show-prompt-alice.mp3"; filename*=UTF-8''my-show-prompt-alice.mp3`,
        );
    });

    it('adds the extension only when it is missing', () => {
        expect(buildContentDisposition('clip')).toContain('filename="clip.mp3"');
        expect(buildContentDisposition('clip.mp3')).toContain('filename="clip.mp3"');
        // Case-insensitively, so an upstream-cased name doesn't get doubled.
        expect(buildContentDisposition('clip.MP3')).toContain('filename="clip.MP3"');
    });

    it('cannot be made to splice a second header', () => {
        // The reason this function exists rather than a template string. CR/LF
        // would end the header and start another one; they must not survive.
        const injected = buildContentDisposition('ok\r\nX-Evil: yes');
        expect(injected).not.toContain('\r');
        expect(injected).not.toContain('\n');
        expect(injected).not.toContain('X-Evil: yes');
        expect(injected).toContain('filename="okX-Evil');
    });

    it('cannot be made to break out of the quoted string', () => {
        const escaped = buildContentDisposition('a"b\\c.mp3');
        // Everything outside `[A-Za-z0-9._-]` becomes `_` in the ASCII token, so
        // there is no quote or backslash left to terminate it early.
        expect(escaped).toContain('filename="a_b-c.mp3"');
        expect(escaped.split('filename=')[1].startsWith('"a_b-c.mp3"')).toBe(true);
    });

    it('treats path separators as name characters, never as directories', () => {
        expect(buildContentDisposition('../../etc/passwd')).toContain('filename="..-..-etc-passwd.mp3"');
    });

    it('percent-encodes the characters encodeURIComponent leaves behind', () => {
        // `'` is the `filename*` parameter's own delimiter, so leaving it raw
        // would truncate the value. `()` and `*` are not `attr-char` either.
        const disposition = buildContentDisposition("it's (a) *take*.mp3");
        const star = disposition.split("filename*=UTF-8''")[1];
        expect(star).not.toMatch(/['()*]/);
        expect(star).toContain('%27');
        expect(star).toContain('%28');
        expect(star).toContain('%2A');
    });

    it('renders a non-Latin name faithfully in filename* and legibly in filename', () => {
        const disposition = buildContentDisposition('日本語.mp3');
        expect(disposition).toContain('filename="___.mp3"');
        expect(disposition).toContain(`filename*=UTF-8''${encodeURIComponent('日本語.mp3')}`);
    });

    it('falls back to a generic name when nothing survives', () => {
        expect(buildContentDisposition('')).toContain('filename="audio.mp3"');
        expect(buildContentDisposition('   ')).toContain('filename="audio.mp3"');
    });

    it('caps the length so a long title cannot bloat the header', () => {
        const disposition = buildContentDisposition(`${'a'.repeat(500)}.mp3`);
        const ascii = /filename="([^"]+)"/.exec(disposition)?.[1] ?? '';
        expect(ascii.length).toBeLessThanOrEqual(124);
    });
});

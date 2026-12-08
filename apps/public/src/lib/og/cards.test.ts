// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { renderCard, CARD_SIZE, type AssetFetcher } from './render-card';
import { promptCard, profileCard, fallbackCard, formatDuration, promptMetaLine } from './cards';

/**
 * End-to-end card rendering: satori lays out the JSX, resvg rasterizes it, and
 * we assert the bytes are a PNG of the declared size.
 *
 * This is deliberately not a snapshot test. The valuable failures here are the
 * ones that took a `wrangler dev` session to find — a font satori's opentype
 * fork can't parse, a WASM module handed to the wrong initializer, a satori
 * layout rule violated by a new card — and every one of them throws rather than
 * producing a subtly different image. Pixel-comparing would add churn on every
 * copy tweak and catch nothing extra.
 *
 * Set `OG_CARD_DUMP=1` to write the rendered cards to `node_modules/.tmp/` for
 * a visual check.
 */

const FONT_DIR = path.resolve(__dirname, '../../../public/fonts');

/**
 * Serve the app's own static assets from disk, standing in for the Workers
 * `ASSETS` binding. The `AssetFetcher` seam exists precisely so this doesn't
 * need a running server.
 */
const fetchAsset: AssetFetcher = async (assetPath) => {
    const file = await readFile(path.join(FONT_DIR, path.basename(assetPath)));
    return new Response(new Uint8Array(file));
};

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

async function expectCard(name: string, node: Parameters<typeof renderCard>[0]) {
    const png = await renderCard(node, fetchAsset);

    expect(Array.from(png.slice(0, 8))).toEqual(PNG_SIGNATURE);

    // IHDR is the first chunk: width and height are big-endian u32 at 16..24.
    const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
    expect(view.getUint32(16)).toBe(CARD_SIZE.width);
    expect(view.getUint32(20)).toBe(CARD_SIZE.height);

    if (process.env.OG_CARD_DUMP) {
        const dir = path.resolve(__dirname, '../../../node_modules/.tmp');
        await mkdir(dir, { recursive: true });
        await writeFile(path.join(dir, `${name}.png`), png);
    }

    return png;
}

describe('OG cards', () => {
    it('renders a prompt card', async () => {
        await expectCard(
            'prompt',
            promptCard({
                title: 'What was the moment you knew you had to leave?',
                handle: 'bradthorson',
                initials: 'BT',
                durationMs: 12_000,
                replyCount: 3,
            }),
        );
    }, 30_000);

    it('renders a prompt card with the creator avatar', async () => {
        // A real PNG (the app icon) through the same data-URI path the route
        // uses, so the <img> inside the brand dot is decoded, not skipped.
        const icon = await readFile(path.resolve(__dirname, '../../../public/icons/icon-192x192.png'));
        await expectCard(
            'prompt-avatar',
            promptCard({
                title: 'What was the moment you knew you had to leave?',
                handle: 'bradthorson',
                initials: 'BT',
                avatarDataUri: `data:image/png;base64,${icon.toString('base64')}`,
                durationMs: 12_000,
                replyCount: 1,
            }),
        );
    }, 30_000);

    it('renders a prompt card with no avatar and no meta line', async () => {
        // Initials in the dot, and no duration or replies to report — the
        // shape of a just-published prompt whose audio is still processing.
        await expectCard(
            'prompt-minimal',
            promptCard({ title: 'One question', handle: 'vox', initials: 'V', avatarDataUri: null }),
        );
    }, 30_000);

    it('survives text far longer than the card', async () => {
        // Satori has no text overflow — an untruncated string doesn't wrap out
        // of view, it breaks layout. The cards truncate before measuring, and
        // this is what proves the truncation still happens.
        await expectCard(
            'prompt-overflow',
            promptCard({
                title: 'A '.repeat(200).trim(),
                handle: 'c'.repeat(60),
                initials: 'CC',
                durationMs: 90_000,
                replyCount: 1_000,
            }),
        );
        await expectCard(
            'prompt-overflow-word',
            promptCard({ title: 'A'.repeat(300), handle: 'x', initials: 'X' }),
        );
    }, 30_000);

    it('renders a profile card', async () => {
        await expectCard(
            'profile',
            profileCard({
                displayName: 'Brad Thorson',
                handle: 'bradthorson',
                bio: 'Host of a show about the things people only say out loud once.',
                initials: 'BT',
                promptCount: 4,
            }),
        );
    }, 30_000);

    it('renders a profile card with no name, bio, or prompts', async () => {
        // The empty-profile path: every optional block absent at once, which is
        // what a just-created account actually looks like.
        await expectCard(
            'profile-empty',
            profileCard({ displayName: null, handle: 'newcomer', bio: null, initials: 'N' }),
        );
    }, 30_000);

    it('renders the fallback card', async () => {
        await expectCard('fallback', fallbackCard());
    }, 30_000);

    it('renders non-Latin text', async () => {
        // Rubik is instanced from a variable font rather than subset, so the
        // Cyrillic and Greek coverage a creator's title might need survives.
        // Tofu wouldn't throw — but a missing table would.
        await expectCard(
            'prompt-cyrillic',
            promptCard({
                title: 'Что вы услышали первым?',
                handle: 'radio',
                initials: 'Р',
            }),
        );
    }, 30_000);
});

describe('prompt card meta line', () => {
    it('formats a duration as m:ss', () => {
        expect(formatDuration(12_000)).toBe('0:12');
        expect(formatDuration(83_400)).toBe('1:23');
        expect(formatDuration(59_600)).toBe('1:00');
        expect(formatDuration(600_000)).toBe('10:00');
    });

    it('has no duration for a missing or sub-second length', () => {
        expect(formatDuration(undefined)).toBeNull();
        expect(formatDuration(null)).toBeNull();
        expect(formatDuration(0)).toBeNull();
        expect(formatDuration(400)).toBeNull();
        expect(formatDuration(Number.NaN)).toBeNull();
    });

    it('shows whichever of duration and reply count it has', () => {
        expect(promptMetaLine({ durationMs: 12_000, replyCount: 3 })).toBe('0:12 voice prompt · 3 replies');
        expect(promptMetaLine({ durationMs: 12_000, replyCount: 1 })).toBe('0:12 voice prompt · 1 reply');
        expect(promptMetaLine({ durationMs: 12_000, replyCount: 0 })).toBe('0:12 voice prompt');
        expect(promptMetaLine({ durationMs: null, replyCount: 2 })).toBe('2 replies');
    });

    it('is omitted entirely when there is nothing to say', () => {
        // "0 replies" on a share card reads as a flop; say nothing instead.
        expect(promptMetaLine({ durationMs: null, replyCount: 0 })).toBeNull();
        expect(promptMetaLine({})).toBeNull();
    });
});

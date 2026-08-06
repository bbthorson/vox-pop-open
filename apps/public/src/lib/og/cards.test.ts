import { describe, it, expect } from 'vitest';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { renderCard, CARD_SIZE, type AssetFetcher } from './render-card';
import { promptCard, profileCard, fallbackCard } from './cards';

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
                description: 'Thirty seconds is plenty. No app, no login.',
                handle: 'bradthorson',
                initials: 'BT',
            }),
        );
    }, 30_000);

    it('renders a prompt card with no description', async () => {
        await expectCard(
            'prompt-no-description',
            promptCard({ title: 'One question', description: null, handle: 'vox', initials: 'V' }),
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
                description: 'B '.repeat(300).trim(),
                handle: 'c'.repeat(60),
                initials: 'CC',
            }),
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
                description: 'Ответьте голосом.',
                handle: 'radio',
                initials: 'Р',
            }),
        );
    }, 30_000);
});

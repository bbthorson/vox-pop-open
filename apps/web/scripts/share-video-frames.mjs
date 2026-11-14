#!/usr/bin/env node
/**
 * Frame snapshot harness for the share video.
 *
 *   node apps/web/scripts/share-video-frames.mjs [--out <dir>]
 *
 * Bundles the real `draw.ts` / `timeline.ts` with esbuild, runs a fixed set of
 * scenarios in headless Chromium (Playwright) in every format, and writes one
 * PNG per scenario under `<out>/<format>/` plus, per format, a full-size
 * contact sheet and one at phone-feed width (`-feed360`). Default output is the OS temp dir, because
 * `apps/web/.share-video-frames/` is not gitignored.
 */
import { readFileSync, mkdirSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../../..');
const require = createRequire(path.join(repo, 'package.json'));
const { build } = require('esbuild');
const { chromium } = require('playwright');

const argIdx = process.argv.indexOf('--out');
const outDir = path.resolve(
    argIdx > -1 && process.argv[argIdx + 1]
        ? process.argv[argIdx + 1]
        : path.join(tmpdir(), 'share-video-frames'),
);
mkdirSync(outDir, { recursive: true });

// --- Bundle -----------------------------------------------------------------
const bundle = await build({
    entryPoints: [path.join(here, 'share-video-frames.entry.ts')],
    bundle: true,
    write: false,
    format: 'iife',
    platform: 'browser',
    target: 'es2022',
    alias: {
        '@vox-pop/design-tokens/tokens': path.join(repo, 'packages/design-tokens/src/tokens.ts'),
        shared: path.join(repo, 'packages/shared'),
    },
    logLevel: 'warning',
});
const script = bundle.outputFiles[0].text;

// --- Fonts ------------------------------------------------------------------
function fontPath(rel) {
    const p = path.join(repo, 'node_modules', rel);
    return existsSync(p) ? p : null;
}
const fontFiles = [
    { family: 'HarnessArvo', weight: '700', file: fontPath('@fontsource/arvo/files/arvo-latin-700-normal.woff2') },
    { family: 'HarnessRubik', weight: '300 900', file: fontPath('@fontsource-variable/rubik/files/rubik-latin-wght-normal.woff2') },
];
const realFonts = fontFiles.every((f) => f.file);
if (!realFonts) {
    console.warn('WARNING: Arvo/Rubik font files not found in node_modules; using system fonts, typography is NOT representative.');
}
const fontCss = realFonts
    ? fontFiles
          .map(
              (f) =>
                  `@font-face{font-family:'${f.family}';font-weight:${f.weight};src:url(data:font/woff2;base64,${readFileSync(f.file).toString('base64')}) format('woff2');}`,
          )
          .join('\n')
    : '';
const fonts = realFonts
    ? { heading: "'HarnessArvo', serif", body: "'HarnessRubik', sans-serif" }
    : { heading: 'serif', body: 'sans-serif' };

// --- Scenarios --------------------------------------------------------------
const AUDIO = 14;
const peaks = Array.from({ length: 100 }, (_, i) => 0.15 + 0.85 * Math.abs(Math.sin(i / 6)));
const shortSegments = [
    { startMs: 0, endMs: 3000, text: 'Hey everyone, thanks for stopping by.' },
    { startMs: 3000, endMs: 9000, text: 'Tell me what you think about the new episode format.' },
];
const longSegments = [
    {
        startMs: 0,
        endMs: 9000,
        text:
            'I have been thinking a lot about how we record these conversations, and honestly the biggest thing is just letting people ramble a little. ' +
            'The second sentence is here so that the chunker has to cut this segment into several cues that each fit the caption box.',
    },
];
const base = {
    audioSeconds: AUDIO,
    handle: 'samplestudio',
    title: 'What is the one thing you wish more podcasters talked about?',
    link: 'voxpop.audio/@samplestudio/3lbx2kq7zcs2a',
    segments: shortSegments,
    avatar: false,
    peaks,
    fonts,
};
const longTitle =
    'If you could ask every listener of this show one single question and hear their honest, unedited answer out loud, what would you ask them and why does it matter so much to you right now?';
const scenarios = [
    // Frame 0 is the feed's poster: it must look finished.
    { name: 'poster-t0', ...base, t: 0 },
    { name: 'mid-caption', ...base, t: 4.2, segments: longSegments },
    { name: 'one-line-title', ...base, t: 1.2, title: 'Best advice you ever got?' },
    { name: 'long-title', ...base, t: 1.5, title: longTitle },
    { name: 'long-title-loud', ...base, t: 5.9, title: longTitle, segments: longSegments },
    { name: 'no-transcript', ...base, t: 4.2, segments: [] },
    { name: 'no-transcript-1line', ...base, t: 9.5, segments: [], title: 'Best advice you ever got?' },
    { name: 'long-handle', ...base, t: 4.2, handle: 'alexandra-the-podcast-producer.bsky.social', link: 'voxpop.audio/@alexandra-the-podcast-producer.bsky.social' },
    { name: 'avatar', ...base, t: 4.2, avatar: true, segments: longSegments },
    { name: 'end+0.3s', ...base, t: AUDIO + 0.3 },
    { name: 'end+0.7s', ...base, t: AUDIO + 0.7, avatar: true },
    { name: 'end+2.5s', ...base, t: AUDIO + 2.5, avatar: true },
    { name: 'end+3.4s', ...base, t: AUDIO + 3.4 },
    { name: 'end-no-transcript', ...base, t: AUDIO + 2.5, segments: [] },
];
const formats = ['square', 'portrait'];

// --- Render -----------------------------------------------------------------
const browser = await chromium.launch();
const written = [];
const sheets = [];
try {
    const page = await browser.newPage({ deviceScaleFactor: 1 });
    await page.setContent(
        `<!doctype html><html><head><style>${fontCss}html,body{margin:0;background:#888}canvas{display:block}</style></head>` +
            `<body><canvas id="c"></canvas></body></html>`,
    );
    await page.addScriptTag({ content: script });
    if (realFonts) {
        // Canvas only uses a face once it is loaded; force every weight used.
        await page.evaluate(async () => {
            await Promise.all([
                document.fonts.load("700 40px 'HarnessArvo'"),
                document.fonts.load("400 24px 'HarnessRubik'"),
                document.fonts.load("500 24px 'HarnessRubik'"),
                document.fonts.load("600 40px 'HarnessRubik'"),
            ]);
        });
    }
    for (const format of formats) {
        const dir = path.join(outDir, format);
        mkdirSync(dir, { recursive: true });
        const shots = [];
        let size = { width: 0, height: 0 };
        for (const { name, ...scenario } of scenarios) {
            size = await page.evaluate((s) => window.shoot(s), { ...scenario, format });
            await page.setViewportSize({ width: size.width, height: size.height });
            const file = path.join(dir, `${name}.png`);
            await page.locator('#c').screenshot({ path: file });
            shots.push({ name, file });
            written.push({ name: `${format}/${name}`, file });
        }
        // Two sheets per format: full size, and at 360 css px wide — what a
        // phone feed shows — for judging caption legibility.
        for (const [suffix, cellW] of [['', size.width], ['-feed360', 360]]) {
            const file = await contactSheet(shots, size, cellW, path.join(outDir, `contact-sheet-${format}${suffix}.png`));
            sheets.push(file);
        }
    }
} finally {
    await browser.close();
}

/** Tile PNGs into one labelled sheet, each cell `cellW` wide. */
async function contactSheet(shots, size, cellW, file) {
    const cellH = Math.round((size.height * cellW) / size.width);
    const cols = cellW >= 700 ? (size.height > size.width ? 5 : 4) : 7;
    const rows = Math.ceil(shots.length / cols);
    const pad = 16;
    const label = 28;
    const sheetW = cols * cellW + (cols + 1) * pad;
    const sheetH = rows * (cellH + label) + (rows + 1) * pad;
    const images = shots.map((w) => ({ name: w.name, src: `data:image/png;base64,${readFileSync(w.file).toString('base64')}` }));
    const sheet = await browser.newPage({ deviceScaleFactor: 1, viewport: { width: sheetW, height: sheetH } });
    await sheet.setContent(
        `<!doctype html><body style="margin:0;background:#2b2b2b;font:20px sans-serif;color:#eee"><div id="g" style="display:grid;grid-template-columns:repeat(${cols},${cellW}px);gap:${pad}px;padding:${pad}px"></div></body>`,
    );
    await sheet.evaluate(
        async ({ imgs, w }) => {
            const g = document.getElementById('g');
            await Promise.all(
                imgs.map(
                    (i) =>
                        new Promise((resolve) => {
                            const cell = document.createElement('div');
                            const cap = document.createElement('div');
                            cap.textContent = i.name;
                            cap.style.cssText = 'height:28px;line-height:28px;font-size:16px';
                            const img = new Image();
                            img.onload = resolve;
                            img.style.width = `${w}px`;
                            img.style.display = 'block';
                            img.src = i.src;
                            cell.append(cap, img);
                            g.append(cell);
                        }),
                ),
            );
        },
        { imgs: images, w: cellW },
    );
    await sheet.screenshot({ path: file });
    await sheet.close();
    return file;
}

console.log(`Fonts: ${realFonts ? 'real Arvo + Rubik' : 'system fallback (NOT representative)'}`);
console.log(`${written.length} frames under ${outDir}/<format>/`);
for (const f of sheets) console.log(f);

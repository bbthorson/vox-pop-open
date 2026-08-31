import satori, { init as initSatori, type SatoriOptions } from 'satori/standalone';
import yogaWasm from 'satori/yoga.wasm';
import { initWasm, Resvg } from '@resvg/resvg-wasm';
import resvgWasm from '@resvg/resvg-wasm/index_bg.wasm';
import { BRAND_FONTS } from '@vox-pop/ui/config/brand';

/**
 * OG card rendering on Cloudflare Workers.
 *
 * Replaces the two `next/og` `ImageResponse` handlers deleted in the Astro
 * migration (`app/[handle]/opengraph-image.tsx` and
 * `app/[handle]/[promptId]/opengraph-image.tsx`), which left every shared
 * prompt and profile link unfurling with no image at all.
 *
 * `next/og` cannot run here — it's a Node/edge-runtime wrapper. Underneath it
 * is **satori** (JSX → SVG), which runs anywhere, plus a rasterizer. This
 * module pairs satori with **resvg-wasm** for the SVG → PNG step, because
 * Workers has no native rasterizer and no `<canvas>`. PNG rather than SVG is
 * not a preference: the major unfurlers (Slack, Discord, iMessage, X,
 * Facebook) don't render SVG `og:image`s.
 *
 * ## The two things that make this fragile, and what we do about them
 *
 * **WASM instantiation — the whole reason this is `satori/standalone`.**
 * Workers refuses to compile WebAssembly from bytes at runtime; only an
 * *imported* module may be instantiated. The default `satori` entry embeds
 * yoga's binary and compiles it itself, which dies on workerd with
 * `CompileError: Wasm code generation disallowed by embedder` — verified
 * against `wrangler dev`, not assumed. `satori/standalone` omits the embedded
 * copy and takes the binary through `init()`, which accepts a
 * `WebAssembly.Module` — so the imported module goes straight to
 * `WebAssembly.instantiate` with nothing to compile. Satori ships the matching
 * `satori/yoga.wasm` for exactly this. resvg was never the problem:
 * `initWasm` already takes a module.
 *
 * Both loads are memoized per isolate (`initWasm` throws outright if called
 * twice) and nulled on failure, so a transient error doesn't poison the isolate
 * for every later request.
 *
 * The `.wasm` imports are turned into `WebAssembly.Module`s by the Cloudflare
 * adapter's module loader (enabled by default via `cloudflareModules`), which
 * emits each payload as a **separate asset** in the build rather than inlining
 * it in the JS bundle — that's what keeps the worker script itself small.
 *
 * **Fonts.** Satori has no system fonts; every face must arrive as an
 * ArrayBuffer. These are fetched from the site's own static assets (through the
 * `ASSETS` binding when Workers provides one, so it never leaves the isolate)
 * and cached per isolate. Deliberately NOT bundled: Rubik-Regular alone is
 * 360 kB, and the worker script is the one budget with a hard ceiling — the
 * asset store is not.
 */

export const CARD_SIZE = { width: 1200, height: 630 } as const;

/**
 * How a caller reaches this app's own static assets. Workers hands us an
 * `ASSETS` binding; `astro dev` doesn't, so the endpoints fall back to an
 * ordinary same-origin fetch.
 */
export type AssetFetcher = (path: string) => Promise<Response>;

let resvgReady: Promise<void> | null = null;

function ensureResvg(): Promise<void> {
    if (!resvgReady) {
        resvgReady = initWasm(resvgWasm).catch((err) => {
            resvgReady = null;
            throw err;
        });
    }
    return resvgReady;
}

let yogaReady: Promise<void> | null = null;

function ensureYoga(): Promise<void> {
    if (!yogaReady) {
        // `init` takes the yoga BINARY (it accepts a `WebAssembly.Module`),
        // not a constructed Yoga instance — passing an instance type-checks
        // against `InitInput` nowhere and fails at runtime with
        // "Argument 0 must be a buffer source", which is a confusing way to
        // learn this.
        yogaReady = initSatori(yogaWasm).catch((err) => {
            yogaReady = null;
            throw err;
        });
    }
    return yogaReady;
}

let fontsReady: Promise<SatoriOptions['fonts']> | null = null;

async function fetchFont(fetchAsset: AssetFetcher, path: string): Promise<ArrayBuffer> {
    const res = await fetchAsset(path);
    if (!res.ok) throw new Error(`Font ${path} responded ${res.status}`);
    return res.arrayBuffer();
}

function loadFonts(fetchAsset: AssetFetcher): Promise<SatoriOptions['fonts']> {
    if (!fontsReady) {
        fontsReady = Promise.all([
            fetchFont(fetchAsset, BRAND_FONTS.files.heading),
            fetchFont(fetchAsset, BRAND_FONTS.files.body),
        ])
            .then(([heading, body]) => [
                { name: BRAND_FONTS.heading, data: heading, style: 'normal' as const, weight: 700 as const },
                { name: BRAND_FONTS.body, data: body, style: 'normal' as const, weight: 400 as const },
            ])
            .catch((err) => {
                fontsReady = null;
                throw err;
            });
    }
    return fontsReady;
}

/**
 * Render a satori node to a 1200×630 PNG.
 *
 * Throws on font-load, layout, or rasterization failure — callers decide what
 * a failed card means (see `ogResponse`, which degrades rather than 500s).
 */
export async function renderCard(
    node: Parameters<typeof satori>[0],
    fetchAsset: AssetFetcher,
): Promise<Uint8Array> {
    const [fonts] = await Promise.all([loadFonts(fetchAsset), ensureYoga(), ensureResvg()]);

    const svg = await satori(node, { ...CARD_SIZE, fonts });

    // `fitTo` width rather than the default: satori emits the SVG at the
    // requested size already, but pinning it here means a future card that
    // renders at a different internal scale still rasterizes to 1200px wide.
    const png = new Resvg(svg, {
        fitTo: { mode: 'width', value: CARD_SIZE.width },
    })
        .render()
        .asPng();

    return png;
}

/**
 * Render `node`, falling back to the generic card and then to a static image.
 *
 * Two failure tiers, because they mean different things: a card we couldn't
 * *compose* (a BFF read failed) still renders — as the brand card — while a
 * card we couldn't *rasterize* means the pipeline itself is broken and there
 * is nothing left to draw with.
 */
export async function renderOrFallback(
    node: Parameters<typeof satori>[0],
    fetchAsset: AssetFetcher,
    origin: string,
    onError: (err: unknown) => void,
): Promise<Response> {
    try {
        return pngResponse(await renderCard(node, fetchAsset));
    } catch (err) {
        onError(err);
        return fallbackImageResponse(origin);
    }
}

/**
 * Build the `AssetFetcher` for a request, preferring the Workers `ASSETS`
 * binding (an in-isolate lookup, no network hop) and falling back to a
 * same-origin fetch in dev.
 */
/**
 * Resolve a fetcher for same-origin static assets (fonts, the fallback avatar).
 *
 * `env` comes from `import { env } from 'cloudflare:workers'` at the call site.
 * It used to come from `Astro.locals.runtime.env`, which
 * **@astrojs/cloudflare 14 replaced with a getter that throws** — and does so
 * invisibly: the property is `enumerable: false` and absent from the exported
 * `Runtime` type, so `locals.runtime?.env` typechecks clean, survives the build,
 * and then throws on the first request. Optional chaining does not help, because
 * `locals.runtime` is defined; it is the `.env` access that throws.
 *
 * Falls back to a plain `fetch` when the binding is missing so a misconfigured
 * environment costs a subrequest rather than the card.
 */
export function assetFetcherFor(origin: string, env: unknown): AssetFetcher {
    const assets = (env as { ASSETS?: { fetch: (req: Request) => Promise<Response> } } | undefined)?.ASSETS;
    if (assets) {
        return (path) => assets.fetch(new Request(new URL(path, origin).href));
    }
    return (path) => fetch(new URL(path, origin).href);
}

/**
 * Cache policy for a card.
 *
 * A card changes only when its title, name, or avatar does, and unfurlers hit
 * it far more often than creators edit — so cache hard at the edge and let
 * stale content serve while a revalidation happens behind it. The short
 * browser `max-age` keeps a creator's own re-share from showing them a stale
 * card for a day.
 */
const CARD_CACHE_CONTROL =
    'public, max-age=300, s-maxage=86400, stale-while-revalidate=604800';

/**
 * Wrap rendered PNG bytes in a response. `Content-Length` is set explicitly
 * because some unfurlers skip images that don't declare one.
 */
export function pngResponse(png: Uint8Array): Response {
    // `Uint8Array` from resvg may be a view over a larger buffer; hand fetch a
    // copy sized to the image so Content-Length can't disagree with the body.
    const body = new Uint8Array(png);
    return new Response(body, {
        status: 200,
        headers: {
            'Content-Type': 'image/png',
            'Content-Length': String(body.byteLength),
            'Cache-Control': CARD_CACHE_CONTROL,
        },
    });
}

/**
 * Last-resort response when rendering itself fails (WASM instantiation, a font
 * the asset store won't serve).
 *
 * Redirects to the static app icon rather than 500ing. A 500 on an `og:image`
 * URL is a *worse* outcome than a generic image: the page has already told the
 * crawler an image exists, and crawlers cache failures. The icon is square
 * rather than 1.91:1, so unfurlers render it as a small thumbnail — degraded,
 * but the card isn't blank.
 */
export function fallbackImageResponse(origin: string): Response {
    return new Response(null, {
        status: 302,
        headers: {
            Location: new URL('/icons/icon-512x512.png', origin).href,
            // Short: this path means something is broken, and we want the fix
            // to take effect without waiting out a long TTL.
            'Cache-Control': 'public, max-age=60',
        },
    });
}

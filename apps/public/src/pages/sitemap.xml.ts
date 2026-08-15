import type { APIRoute } from 'astro';
import { serverProxy } from '@vox-pop/bff-client/server-proxy';
import { APP_CONFIG } from '@vox-pop/bff-client/config/app';

/**
 * Sitemap for the public capture surface. Ported from the Next
 * `app/sitemap.ts` the Astro migration deleted without a replacement — which
 * left `robots.txt` advertising a `/sitemap.xml` that 404'd.
 *
 * Emits BOTH profile and prompt URLs. Prompt pages are the intended share and
 * index target — they carry oEmbed discovery and the prompt's own metadata —
 * and were absent from the sitemap entirely before the Next version added them,
 * so the pages built to be found were the only ones not submitted.
 *
 * Prompt discovery costs one profile fetch per handle (there is no bulk "all
 * live prompts" read on the BFF), so it is bounded three ways: a concurrency
 * limit, a handle cap, and the TTL memo below. Individual failures degrade to
 * "profile only" rather than losing the whole sitemap.
 */

// Live data, so it cannot be prerendered at build time.
export const prerender = false;

/** How long a computed sitemap is reused within a single server instance. */
const MEMO_TTL_MS = 6 * 60 * 60 * 1000; // 6h

/** Parallel profile fetches. Enough to be quick, low enough not to hammer the BFF. */
const FETCH_CONCURRENCY = 8;

/**
 * Ceiling on handles we expand into prompt URLs. Profiles are always all
 * emitted; past this many creators we stop fanning out for prompts rather than
 * turn sitemap generation into an N-request job. Raise it when there is a bulk
 * prompt-listing endpoint to replace the fan-out.
 */
const MAX_HANDLES_TO_EXPAND = 500;

interface SitemapEntry {
    url: string;
    lastModified: Date;
    changeFrequency: 'daily' | 'weekly';
    priority: number;
}

/**
 * Per-instance memo. Absorbs the crawl traffic that actually matters (a crawler
 * re-fetching /sitemap.xml, or several bots at once); a cold isolate pays once.
 */
let memo: { at: number; entries: SitemapEntry[] } | null = null;

export const GET: APIRoute = async () => {
    const entries = await getEntries();

    return new Response(renderXml(entries), {
        headers: {
            'Content-Type': 'application/xml; charset=utf-8',
            'Cache-Control': 'public, s-maxage=86400, stale-while-revalidate=604800',
        },
    });
};

async function getEntries(): Promise<SitemapEntry[]> {
    if (memo && Date.now() - memo.at < MEMO_TTL_MS) {
        return memo.entries;
    }

    const entries = await buildSitemap();

    // Only memoize a non-empty result: an empty list means the handle fetch
    // failed, and caching that for six hours would turn a transient BFF blip
    // into a six-hour empty sitemap.
    if (entries.length > 0) {
        memo = { at: Date.now(), entries };
    }

    return entries;
}

async function buildSitemap(): Promise<SitemapEntry[]> {
    // PUBLIC_BASE_URL, not BASE_URL: this is the public capture origin by
    // definition, and PUBLIC_BASE_URL is the field that says so regardless of
    // which app reads the config.
    const baseUrl = APP_CONFIG.PUBLIC_BASE_URL;
    const now = new Date();

    let handles: string[];
    try {
        handles = await serverProxy.users.getAllPublicHandles();
    } catch (error) {
        console.error('[Sitemap] Failed to fetch handles:', error);
        return [];
    }

    const entries: SitemapEntry[] = handles.map((handle) => ({
        url: `${baseUrl}/@${handle}`,
        lastModified: now,
        changeFrequency: 'weekly',
        priority: 0.8,
    }));

    // Fan out over handles in fixed-size batches to collect live prompt URLs.
    const toExpand = handles.slice(0, MAX_HANDLES_TO_EXPAND);
    for (let i = 0; i < toExpand.length; i += FETCH_CONCURRENCY) {
        const batch = toExpand.slice(i, i + FETCH_CONCURRENCY);
        const results = await Promise.all(
            batch.map(async (handle) => {
                try {
                    const data = await serverProxy.feeds.getCachedUserProfileData(handle);
                    if (!data) return [];
                    // Only `live` prompts are reachable — the profile page
                    // filters to the same status, and a non-live prompt's page
                    // would 404 for a crawler.
                    return data.allPromptsWithReplies
                        .filter((prompt) => prompt.record.status === 'live')
                        .map((prompt): SitemapEntry => ({
                            url: `${baseUrl}/@${handle}/${prompt.record.id}`,
                            lastModified: now,
                            changeFrequency: 'daily',
                            // Below the profile: a prompt is the deeper page,
                            // and an expired one stops accepting replies.
                            priority: 0.6,
                        }));
                } catch (error) {
                    // One bad handle shouldn't cost the whole sitemap — its
                    // profile URL is already in `entries`.
                    console.error(`[Sitemap] Failed to fetch prompts for @${handle}:`, error);
                    return [];
                }
            }),
        );
        entries.push(...results.flat());
    }

    return entries;
}

/**
 * Next's MetadataRoute.Sitemap serialized this for us. Handles are user-chosen,
 * so escape before interpolating — an unescaped `&` alone is enough to make the
 * whole document unparseable to a crawler.
 */
function escapeXml(value: string): string {
    return value
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&apos;');
}

function renderXml(entries: SitemapEntry[]): string {
    const urls = entries
        .map(
            (entry) =>
                `  <url>\n` +
                `    <loc>${escapeXml(entry.url)}</loc>\n` +
                `    <lastmod>${entry.lastModified.toISOString()}</lastmod>\n` +
                `    <changefreq>${entry.changeFrequency}</changefreq>\n` +
                `    <priority>${entry.priority}</priority>\n` +
                `  </url>`,
        )
        .join('\n');

    return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`;
}

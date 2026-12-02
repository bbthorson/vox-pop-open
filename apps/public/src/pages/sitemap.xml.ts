import type { APIRoute } from 'astro';
import { serverProxy } from '@vox-pop/bff-client/server-proxy';
import { APP_CONFIG } from '@vox-pop/bff-client/config/app';
import { helpArticles } from '@/copy/helpCopy';
import { developerGuides, developerReference } from '@/copy/developers';

/**
 * Sitemap for the marketing site and public capture surface.
 *
 * Emits static marketing/help/developer/legal pages alongside dynamic profile
 * and live prompt URLs. `/mvno` is deliberately excluded (direct-link BD page,
 * not in public navigation) and `/account` is disallowed in `robots.txt`.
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
    changeFrequency: 'daily' | 'weekly' | 'monthly';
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

    const { entries, handlesLoaded } = await buildSitemap();

    // Only memoize when the dynamic handle fetch succeeded: a transient BFF
    // blip shouldn't pin a marketing-only sitemap for six hours.
    if (handlesLoaded) {
        memo = { at: Date.now(), entries };
    }

    return entries;
}

function buildStaticEntries(baseUrl: string, now: Date): SitemapEntry[] {
    const coreMarketing: Array<{ path: string; changeFrequency: SitemapEntry['changeFrequency']; priority: number }> = [
        { path: '/', changeFrequency: 'weekly', priority: 1.0 },
        { path: '/pricing', changeFrequency: 'weekly', priority: 0.9 },
        { path: '/growth', changeFrequency: 'monthly', priority: 0.8 },
        { path: '/atproto', changeFrequency: 'monthly', priority: 0.8 },
        { path: '/help', changeFrequency: 'weekly', priority: 0.7 },
        { path: '/developers', changeFrequency: 'weekly', priority: 0.7 },
        { path: '/privacy', changeFrequency: 'monthly', priority: 0.3 },
        { path: '/terms', changeFrequency: 'monthly', priority: 0.3 },
        { path: '/subprocessors', changeFrequency: 'monthly', priority: 0.3 },
    ];

    const entries: SitemapEntry[] = coreMarketing.map(({ path, changeFrequency, priority }) => ({
        url: path === '/' ? `${baseUrl}/` : `${baseUrl}${path}`,
        lastModified: now,
        changeFrequency,
        priority,
    }));

    for (const article of helpArticles) {
        entries.push({
            url: `${baseUrl}/help/${article.slug}`,
            lastModified: now,
            changeFrequency: 'monthly',
            priority: 0.6,
        });
    }

    for (const doc of [...developerGuides, developerReference]) {
        entries.push({
            url: `${baseUrl}/developers/${doc.slug}`,
            lastModified: now,
            changeFrequency: 'weekly',
            priority: 0.6,
        });
    }

    return entries;
}

async function buildSitemap(): Promise<{ entries: SitemapEntry[]; handlesLoaded: boolean }> {
    // PUBLIC_BASE_URL, not BASE_URL: this is the public capture origin by
    // definition, and PUBLIC_BASE_URL is the field that says so regardless of
    // which app reads the config.
    const baseUrl = APP_CONFIG.PUBLIC_BASE_URL;
    const now = new Date();
    const entries = buildStaticEntries(baseUrl, now);

    let handles: string[];
    try {
        handles = await serverProxy.users.getAllPublicHandles();
    } catch (error) {
        console.error('[Sitemap] Failed to fetch handles:', error);
        return { entries, handlesLoaded: false };
    }

    for (const handle of handles) {
        entries.push({
            url: `${baseUrl}/@${handle}`,
            lastModified: now,
            changeFrequency: 'weekly',
            priority: 0.8,
        });
    }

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

    return { entries, handlesLoaded: true };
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

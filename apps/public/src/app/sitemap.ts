import { MetadataRoute } from 'next';
import { serverProxy } from '@vox-pop/web-api/server-proxy';
import { APP_CONFIG } from '@vox-pop/web-api/config/app';

/**
 * Sitemap generator for the public capture surface. Public creator handle
 * pages are the indexable surface this app owns — moved here from apps/web's
 * sitemap as part of the apps/public split (specs/apps-public-split.md § 8).
 *
 * Emits BOTH profile and prompt URLs. Prompt pages are the intended share and
 * index target — they carry dynamic OG images, oEmbed discovery and JSON-LD
 * `Question` schema — and were previously absent entirely, so the pages built
 * to be found were the only ones not submitted.
 *
 * Prompt discovery costs one profile fetch per handle (there's no bulk
 * "all live prompts" read on the BFF), so it's bounded three ways: a
 * concurrency limit, a handle cap, and daily revalidation. Individual failures
 * degrade to "profile only" rather than losing the whole sitemap.
 */

/**
 * Declared for completeness, but it does NOT currently take effect: every
 * `serverProxy` read is a `no-store` fetch, which opts this route out of the
 * full route cache (the build reports it as `ƒ` / dynamic). That's precisely
 * why the module-scope TTL memo below exists — without one, each hit of
 * /sitemap.xml would re-run the whole per-handle fan-out.
 */
export const revalidate = 86400;

/** How long a computed sitemap is reused within a single server instance. */
const MEMO_TTL_MS = 6 * 60 * 60 * 1000; // 6h

/**
 * Per-instance memo. Cloud Run instances are long-lived enough that this
 * absorbs the crawl traffic that actually matters (a crawler re-fetching
 * /sitemap.xml, or several bots at once); a cold instance pays once.
 *
 * Deliberately NOT `unstable_cache`: that wraps a function whose inner
 * `no-store` fetches opt back out, so it wouldn't bound the fan-out here.
 */
let memo: { at: number; entries: MetadataRoute.Sitemap } | null = null;

/** Parallel profile fetches. Enough to be quick, low enough not to hammer the BFF. */
const FETCH_CONCURRENCY = 8;

/**
 * Ceiling on handles we expand into prompt URLs. Profiles are always all
 * emitted; past this many creators we stop fanning out for prompts rather than
 * turn sitemap generation into an N-request job. Raise it when there's a bulk
 * prompt-listing endpoint to replace the fan-out.
 */
const MAX_HANDLES_TO_EXPAND = 500;

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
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

async function buildSitemap(): Promise<MetadataRoute.Sitemap> {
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

    const entries: MetadataRoute.Sitemap = handles.map((handle) => ({
        url: `${baseUrl}/@${handle}`,
        lastModified: now,
        changeFrequency: 'weekly' as const,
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
                        .map((prompt) => ({
                            url: `${baseUrl}/@${handle}/${prompt.record.id}`,
                            lastModified: now,
                            changeFrequency: 'daily' as const,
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

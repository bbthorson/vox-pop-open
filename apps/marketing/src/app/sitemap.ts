import type { MetadataRoute } from 'next';
import { APP_CONFIG } from '@/config/app';
import { helpArticles } from '@/content/helpCopy';

/**
 * Static sitemap for the marketing export.
 *
 * `output: 'export'` renders this to `/sitemap.xml` at build time, so it must
 * not read anything request-scoped. Every URL is absolute against SITE_URL
 * (the marketing apex) — NOT BASE_URL, which is the inbox.
 *
 * Only list pages that exist HERE. App routes (/login, /dashboard) live on
 * another origin and are not ours to advertise; `/open` was deleted 2026-07-28.
 */
/**
 * Required by `output: 'export'` — without it the build fails collecting page
 * data for /sitemap.xml, since Next can't know the route is safe to freeze.
 */
export const dynamic = 'force-static';

export default function sitemap(): MetadataRoute.Sitemap {
    const base = APP_CONFIG.SITE_URL;
    const lastModified = new Date();

    const staticRoutes: MetadataRoute.Sitemap = [
        { url: `${base}/`, lastModified, changeFrequency: 'weekly', priority: 1 },
        { url: `${base}/growth`, lastModified, changeFrequency: 'monthly', priority: 0.8 },
        { url: `${base}/pricing`, lastModified, changeFrequency: 'monthly', priority: 0.8 },
        { url: `${base}/help`, lastModified, changeFrequency: 'monthly', priority: 0.6 },
        { url: `${base}/privacy`, lastModified, changeFrequency: 'yearly', priority: 0.3 },
        { url: `${base}/terms`, lastModified, changeFrequency: 'yearly', priority: 0.3 },
    ];

    const helpRoutes: MetadataRoute.Sitemap = helpArticles.map((article) => ({
        url: `${base}/help/${article.slug}`,
        lastModified,
        changeFrequency: 'monthly',
        priority: 0.5,
    }));

    return [...staticRoutes, ...helpRoutes];
}

import { MetadataRoute } from 'next';

/**
 * Robots policy for the inbox (apps/web). Post apps/public split, this app is
 * the private creator dashboard — there is no public, indexable surface here
 * (creator profiles + prompt pages moved to apps/public, which carries the
 * indexable robots/sitemap). Disallow all crawling. See
 * specs/apps-public-split.md § Gotcha 8.
 */
export default function robots(): MetadataRoute.Robots {
    return {
        rules: {
            userAgent: '*',
            disallow: '/',
        },
    };
}

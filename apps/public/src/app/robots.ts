import { MetadataRoute } from 'next';
import { APP_CONFIG } from '@vox-pop/web-api/config/app';

/**
 * Robots policy for the public capture surface. This is the INDEXABLE half of
 * the split (creator profiles + prompt pages are public content) — contrast
 * apps/web (the inbox), whose robots.ts disallows crawling entirely. The data
 * endpoints (`/api`, `/feeds`) are excluded from indexation.
 */
export default function robots(): MetadataRoute.Robots {
    return {
        rules: {
            userAgent: '*',
            allow: '/',
            disallow: ['/api/'],
        },
        // PUBLIC_BASE_URL, not BASE_URL — this app IS the public origin, and
        // that's the field that means it regardless of which app reads it.
        sitemap: `${APP_CONFIG.PUBLIC_BASE_URL}/sitemap.xml`,
    };
}

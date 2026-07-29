import type { MetadataRoute } from 'next';
import { APP_CONFIG } from '@/config/app';

/**
 * Rendered to a static `/robots.txt` by `output: 'export'`.
 *
 * The whole marketing site is meant to be indexed, so this is permissive; its
 * real job is advertising the sitemap, which lives on the marketing apex
 * (SITE_URL), not the inbox.
 */
/** Required by `output: 'export'` — same reason as sitemap.ts. */
export const dynamic = 'force-static';

export default function robots(): MetadataRoute.Robots {
    return {
        rules: { userAgent: '*', allow: '/' },
        sitemap: `${APP_CONFIG.SITE_URL}/sitemap.xml`,
        host: APP_CONFIG.SITE_URL,
    };
}

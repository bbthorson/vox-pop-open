import { MetadataRoute } from 'next';
import { serverProxy } from '@vox-pop/web-api/server-proxy';
import { APP_CONFIG } from '@vox-pop/web-api/config/app';

/**
 * Sitemap generator for SEO.
 *
 * apps/web (the app at app.voxpop) only owns public *prompt* pages now — the
 * marketing/help/legal surface lives on the canonical marketing site (apps/
 * marketing, at the apex) and is listed in that site's own sitemap. The app
 * root redirects to /dashboard (auth-gated, not indexable), so it's omitted.
 */
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
    const baseUrl = APP_CONFIG.BASE_URL;

    // Public handle pages are the only indexable surface apps/web serves.
    try {
        const handles = await serverProxy.users.getAllPublicHandles();
        return handles.map((handle) => ({
            url: `${baseUrl}/@${handle}`,
            lastModified: new Date(),
            changeFrequency: 'weekly' as const,
            priority: 0.8,
        }));
    } catch (error) {
        console.error('[Sitemap] Failed to fetch handles:', error);
        return [];
    }
}

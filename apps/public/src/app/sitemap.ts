import { MetadataRoute } from 'next';
import { serverProxy } from '@vox-pop/web-api/server-proxy';
import { APP_CONFIG } from '@vox-pop/web-api/config/app';

/**
 * Sitemap generator for the public capture surface. Public creator handle
 * pages are the indexable surface this app owns — moved here from apps/web's
 * sitemap as part of the apps/public split (specs/apps-public-split.md § 8).
 */
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
    const baseUrl = APP_CONFIG.BASE_URL;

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

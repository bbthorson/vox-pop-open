import { MetadataRoute } from 'next';
import { serverProxy } from '@/lib/api/server-proxy';
import { APP_CONFIG } from '@/config/app';

/**
 * Sitemap generator for SEO.
 * Lists the homepage and all public handles.
 */
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
    const baseUrl = APP_CONFIG.BASE_URL;

    // 1. Static Routes
    const staticRoutes: MetadataRoute.Sitemap = [
        {
            url: baseUrl,
            lastModified: new Date(),
            changeFrequency: 'daily',
            priority: 1,
        },
    ];

    // 2. Dynamic Routes (Public Handles)
    try {
        const handles = await serverProxy.users.getAllPublicHandles();
        const handleRoutes: MetadataRoute.Sitemap = handles.map((handle) => ({
            url: `${baseUrl}/@${handle}`,
            lastModified: new Date(),
            changeFrequency: 'weekly',
            priority: 0.8,
        }));

        return [...staticRoutes, ...handleRoutes];
    } catch (error) {
        console.error('[Sitemap] Failed to fetch handles:', error);
        return staticRoutes;
    }
}

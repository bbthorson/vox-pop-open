import { MetadataRoute } from 'next';
import { serverProxy } from '@/lib/api/server-proxy';
import { APP_CONFIG } from '@/config/app';
import { helpArticles } from '@/content/helpCopy';

/**
 * Sitemap generator for SEO.
 * Lists the homepage, the public marketing/help pages, and all public handles.
 */
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
    const baseUrl = APP_CONFIG.BASE_URL;

    // 1. Static Routes — homepage + the public marketing surface. (Developer
    //    docs live off-site on the Starlight docs site, so they're not listed.)
    const marketingPaths = ['/growth', '/open', '/pricing', '/help', '/privacy', '/terms'];
    const staticRoutes: MetadataRoute.Sitemap = [
        {
            url: baseUrl,
            lastModified: new Date(),
            changeFrequency: 'daily',
            priority: 1,
        },
        ...marketingPaths.map((path) => ({
            url: `${baseUrl}${path}`,
            lastModified: new Date(),
            changeFrequency: 'monthly' as const,
            priority: 0.7,
        })),
        ...helpArticles.map((article) => ({
            url: `${baseUrl}/help/${article.slug}`,
            lastModified: new Date(),
            changeFrequency: 'monthly' as const,
            priority: 0.5,
        })),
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

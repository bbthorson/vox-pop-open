import { MetadataRoute } from 'next';
import { APP_CONFIG } from '@vox-pop/web-api/config/app';

export default function robots(): MetadataRoute.Robots {
    return {
        rules: {
            userAgent: '*',
            allow: '/',
            disallow: ['/dashboard/', '/api/', '/settings/'],
        },
        sitemap: `${APP_CONFIG.BASE_URL}/sitemap.xml`,
    };
}

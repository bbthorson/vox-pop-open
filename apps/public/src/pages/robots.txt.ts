import type { APIRoute } from 'astro';
import { APP_CONFIG } from '@vox-pop/bff-client/config/app';

export const prerender = true;

export const GET: APIRoute = () => {
  const content = `User-agent: *
Allow: /
Disallow: /api/
Disallow: /account

Sitemap: ${APP_CONFIG.PUBLIC_BASE_URL}/sitemap.xml
`;

  return new Response(content, {
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
    },
  });
};

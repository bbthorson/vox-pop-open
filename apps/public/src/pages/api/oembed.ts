import type { APIRoute } from 'astro';
import { APP_CONFIG } from '@vox-pop/bff-client/config/app';
import { serverProxy } from '@vox-pop/bff-client/server-proxy';
import { rateLimit, RATE_LIMITS } from '@vox-pop/bff-client/rate-limit';
import {
  canonicalHandle,
  handleKey,
  isPlausibleHandle,
  isPlausiblePromptId,
  promptBelongsTo,
} from '@/lib/public-routes';

export const prerender = false;

export const GET: APIRoute = async ({ request }) => {
  // Unauthenticated, and every hit fans out to two BFF reads — the Next route
  // opened with exactly this check and the Astro port dropped it.
  const rateLimitResult = await rateLimit(request, RATE_LIMITS.read);
  if (rateLimitResult) return rateLimitResult;

  const urlObj = new URL(request.url);
  const url = urlObj.searchParams.get('url');
  const format = urlObj.searchParams.get('format') || 'json';
  const rawMaxWidth = parseInt(urlObj.searchParams.get('maxwidth') || '480', 10);
  const rawMaxHeight = parseInt(urlObj.searchParams.get('maxheight') || '600', 10);
  const maxwidth = Number.isFinite(rawMaxWidth) && rawMaxWidth > 0 ? Math.max(100, rawMaxWidth) : 480;
  const maxheight = Number.isFinite(rawMaxHeight) && rawMaxHeight > 0 ? Math.max(100, rawMaxHeight) : 600;

  if (format !== 'json') {
    return new Response(JSON.stringify({ error: 'Only JSON format is supported' }), {
      status: 501,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  if (!url) {
    return new Response(JSON.stringify({ error: 'Missing required "url" parameter' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const parsed = parsePromptUrl(url);
  if (!parsed) {
    return new Response(JSON.stringify({ error: 'URL does not match a Vox Pop prompt' }), {
      status: 404,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const { handle, promptId } = parsed;

  const [resolution, prompt] = await Promise.all([
    serverProxy.feeds.getCachedHandleResolution(handle),
    serverProxy.prompts.getCachedPromptData(promptId),
  ]);

  // Same ownership rule as the page and its OG card. Without it a URL whose
  // page 404s still unfurled here, crediting the prompt to whichever handle
  // was in it — and the iframe below then rendered "Prompt not found", because
  // the embed checks ownership too. (`promptBelongsTo` is also what keeps org
  // slugs out: the embed resolves user handles only.)
  if (!resolution || !prompt || !promptBelongsTo(resolution, prompt)) {
    return new Response(JSON.stringify({ error: 'Prompt not found' }), {
      status: 404,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  // The stored handle, not the requested casing: one card, one embed URL per
  // prompt, whichever spelling was pasted.
  const canonical = canonicalHandle(resolution, handle);
  const authorName = resolution.type === 'user'
    ? (resolution.profile.displayName || `@${canonical}`)
    : resolution.org.record.name;

  const width = Math.min(maxwidth, 480);
  const height = Math.min(maxheight, 600);
  // No `@` prefix on the embed origin, deliberately — unlike the canonical
  // public URL (`author_url` below), which keeps it.
  //
  // Two reasons. It matches what `widget.js` builds for its iframe
  // (`${origin}/${handle}/${promptId}`), so both embed entry points hit one
  // URL shape. And Workers static assets percent-encodes `@` in an asset path,
  // answering `/@handle/id` with a 307 to `/%40handle/id` — harmless, since the
  // embed's `parseRoute` strips an optional leading `@` either way, but it put
  // a redirect hop inside every unfurled iframe. Measured with `wrangler dev`.
  const embedUrl = `${APP_CONFIG.EMBED_BASE_URL}/${encodeURIComponent(canonical)}/${encodeURIComponent(promptId)}`;

  const response = {
    version: '1.0',
    type: 'rich',
    provider_name: APP_CONFIG.NAME,
    provider_url: APP_CONFIG.PUBLIC_BASE_URL,
    title: prompt.record.title,
    author_name: authorName,
    author_url: `${APP_CONFIG.PUBLIC_BASE_URL}/@${canonical}`,
    width,
    height,
    html: `<iframe src="${embedUrl}" width="${width}" height="${height}" frameborder="0" allow="microphone; screen-wake-lock" style="border-radius:8px;border:1px solid #e5e7eb;"></iframe>`,
    // `thumbnail_url` is back. It was dropped when the Astro migration deleted
    // the Next `ImageResponse` handler it pointed at, leaving the field
    // advertising a URL that 404s; the card now renders on satori + resvg-wasm
    // at `/og/{handle}/{promptId}.png`. The width/height pair is REQUIRED
    // alongside the URL by the oEmbed spec — a thumbnail without dimensions is
    // an invalid response, not a lenient one — and must match CARD_SIZE in
    // lib/og/render-card.ts.
    thumbnail_url: `${APP_CONFIG.PUBLIC_BASE_URL}/og/${encodeURIComponent(canonical)}/${encodeURIComponent(promptId)}.png`,
    thumbnail_width: 1200,
    thumbnail_height: 630,
  };

  return new Response(JSON.stringify(response), {
    status: 200,
    headers: {
      'Content-Type': 'application/json+oembed',
      'Cache-Control': 'public, s-maxage=300, stale-while-revalidate=600',
    },
  });
};

function parsePromptUrl(url: string): { handle: string; promptId: string } | null {
  try {
    const parsed = new URL(url);
    const expectedOrigin = new URL(APP_CONFIG.PUBLIC_BASE_URL).origin;
    if (parsed.origin !== expectedOrigin) return null;

    const segments = parsed.pathname.split('/').filter(Boolean);

    if (segments.length !== 2) return null;

    const handle = handleKey(segments[0]);
    const promptId = segments[1];

    if (!isPlausibleHandle(handle) || !isPlausiblePromptId(promptId)) return null;

    return { handle, promptId };
  } catch {
    return null;
  }
}

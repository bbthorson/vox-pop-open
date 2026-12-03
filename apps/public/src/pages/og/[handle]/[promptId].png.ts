import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { serverProxy } from '@vox-pop/bff-client/server-proxy';
import { rateLimit, RATE_LIMITS } from '@vox-pop/bff-client/rate-limit';
import { getInitials } from '@vox-pop/ui/lib/utils/get-initials';
import { reportError } from 'shared/observability/report-error';
import { promptCard, fallbackCard } from '@/lib/og/cards';
import { assetFetcherFor, renderOrFallback } from '@/lib/og/render-card';
import { normalizeHandle } from '@/lib/og/handle';
import { inlineAvatar } from '@/lib/og/avatar';
import { promptBelongsTo } from '@/lib/public-routes';

export const prerender = false;

/**
 * `GET /og/{handle}/{promptId}.png` — the prompt card, referenced as
 * `og:image` from `/@{handle}/{promptId}`.
 *
 * This is the one that matters most: a shared prompt link is the product's
 * primary distribution surface, and since the Astro migration every one of them
 * has unfurled with no image.
 */
export const GET: APIRoute = async ({ params, url, request }) => {
    const rateLimitResult = await rateLimit(request, RATE_LIMITS.read);
    if (rateLimitResult) return rateLimitResult;

    const handle = normalizeHandle(params.handle);
    const promptId = params.promptId || '';
    const fetchAsset = assetFetcherFor(url.origin, env);

    const node = await buildCard(handle, promptId).catch((err) => {
        reportError(err instanceof Error ? err : new Error(String(err)), {
            source: 'og-prompt-card',
            path: url.pathname,
        });
        return fallbackCard();
    });

    return renderOrFallback(node, fetchAsset, url.origin, (err) => {
        reportError(err instanceof Error ? err : new Error(String(err)), {
            source: 'og-prompt-render',
            path: url.pathname,
        });
    });
};

async function buildCard(handle: string, promptId: string) {
    if (!handle || !promptId) return fallbackCard();

    const [prompt, resolution] = await Promise.all([
        serverProxy.prompts.getCachedPromptData(promptId),
        serverProxy.feeds.getCachedHandleResolution(handle),
    ]);
    if (!prompt || !resolution) return fallbackCard();

    // Mirror the page's ownership check: a prompt id is global, so
    // `/@someone-else/{promptId}` must not render a card for a prompt that
    // handle doesn't own — otherwise the card becomes a way to attribute
    // anyone's prompt to anyone's profile.
    if (!promptBelongsTo(resolution, prompt)) return fallbackCard();

    const displayName =
        resolution.type === 'user'
            ? resolution.profile.displayName || resolution.profile.handle || handle
            : resolution.org.record.name;

    const canonicalHandle =
        resolution.type === 'user'
            ? resolution.profile.handle || handle
            : resolution.org.record.slug;

    // The avatar comes from the handle resolution already in hand — the same
    // profile the page renders — so the only extra request is the image
    // itself. `inlineAvatar` never throws: any failure (none set, non-https,
    // slow, oversized, a format the rasterizer can't draw) is `null`, and the
    // card draws the initials instead.
    const avatarUrl =
        resolution.type === 'user'
            ? resolution.profile.avatarUrl
            : resolution.org.record.avatarUrl;

    return promptCard({
        title: prompt.record.title,
        handle: canonicalHandle,
        initials: getInitials(displayName),
        avatarDataUri: await inlineAvatar(avatarUrl ?? null),
        // Both ride on the prompt read above; neither costs a request.
        durationMs: prompt.durationMs ?? null,
        replyCount: prompt.replyCount,
    });
}

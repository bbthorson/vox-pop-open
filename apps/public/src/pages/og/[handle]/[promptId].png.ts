import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { serverProxy } from '@vox-pop/bff-client/server-proxy';
import { getInitials } from '@vox-pop/ui/lib/utils/get-initials';
import { reportError } from 'shared/observability/report-error';
import { promptCard, fallbackCard } from '@/lib/og/cards';
import { assetFetcherFor, renderOrFallback } from '@/lib/og/render-card';
import { normalizeHandle } from '@/lib/og/handle';

export const prerender = false;

/**
 * `GET /og/{handle}/{promptId}.png` — the prompt card, referenced as
 * `og:image` from `/@{handle}/{promptId}`.
 *
 * This is the one that matters most: a shared prompt link is the product's
 * primary distribution surface, and since the Astro migration every one of them
 * has unfurled with no image.
 */
export const GET: APIRoute = async ({ params, url }) => {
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
    if (resolution.type === 'user') {
        if (prompt.record.authorId !== resolution.profile.id) return fallbackCard();
    } else if (prompt.record.orgId !== resolution.org.record.id) {
        return fallbackCard();
    }

    const displayName =
        resolution.type === 'user'
            ? resolution.profile.displayName || resolution.profile.handle || handle
            : resolution.org.record.name;

    const canonicalHandle =
        resolution.type === 'user'
            ? resolution.profile.handle || handle
            : resolution.org.record.slug;

    return promptCard({
        title: prompt.record.title,
        description: prompt.record.description || null,
        handle: canonicalHandle,
        initials: getInitials(displayName),
    });
}

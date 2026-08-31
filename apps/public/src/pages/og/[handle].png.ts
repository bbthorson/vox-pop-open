import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { serverProxy } from '@vox-pop/bff-client/server-proxy';
import { getInitials } from '@vox-pop/ui/lib/utils/get-initials';
import { reportError } from 'shared/observability/report-error';
import { profileCard, fallbackCard } from '@/lib/og/cards';
import { assetFetcherFor, renderOrFallback } from '@/lib/og/render-card';
import { normalizeHandle } from '@/lib/og/handle';

export const prerender = false;

/**
 * `GET /og/{handle}.png` — the profile card, referenced as `og:image` from
 * `/@{handle}`.
 *
 * Resolves the handle the same way the page does, so an org handle gets the
 * org's name and description rather than being treated as a missing user — the
 * deleted Next handler only knew about users.
 */
export const GET: APIRoute = async ({ params, url }) => {
    const handle = normalizeHandle(params.handle);
    const fetchAsset = assetFetcherFor(url.origin, env);

    const node = await buildCard(handle).catch((err) => {
        // A failed read costs the *specific* card, not the unfurl.
        reportError(err instanceof Error ? err : new Error(String(err)), {
            source: 'og-profile-card',
            path: url.pathname,
        });
        return fallbackCard();
    });

    return renderOrFallback(node, fetchAsset, url.origin, (err) => {
        reportError(err instanceof Error ? err : new Error(String(err)), {
            source: 'og-profile-render',
            path: url.pathname,
        });
    });
};

async function buildCard(handle: string) {
    if (!handle) return fallbackCard();

    const resolution = await serverProxy.feeds.getCachedHandleResolution(handle);
    if (!resolution) return fallbackCard();

    if (resolution.type === 'org') {
        const org = resolution.org.record;
        return profileCard({
            displayName: org.name,
            handle: org.slug,
            bio: org.description ?? null,
            initials: getInitials(org.name || org.slug),
            avatarDataUri: await inlineAvatar(org.avatarUrl ?? null),
        });
    }

    const data = await serverProxy.feeds.getCachedUserProfileData(handle);
    const user = data?.profileUser;
    if (!user) return fallbackCard();

    return profileCard({
        displayName: user.displayName || null,
        handle: user.handle || handle,
        bio: user.bio || null,
        initials: getInitials(user.displayName || user.handle || handle),
        avatarDataUri: await inlineAvatar(user.avatarUrl ?? null),
        promptCount:
            data?.allPromptsWithReplies?.filter((p) => p.record.status === 'live').length ?? 0,
    });
}

/**
 * Inline an avatar as a data URI rather than handing satori a remote URL.
 *
 * Satori fetches remote images itself, and a fetch it can't resolve (expired
 * signed URL, storage hiccup) throws out of the whole render — costing the
 * entire card for one decorative element. Fetching it here means a failure
 * degrades to initials, which is what the card shows anyway when there's no
 * avatar.
 *
 * The content-type guard matters as much as the fetch: satori can only decode
 * raster formats here, and an HTML error page inlined as an image renders as
 * garbage rather than failing loudly.
 */
async function inlineAvatar(avatarUrl: string | null): Promise<string | null> {
    if (!avatarUrl) return null;
    try {
        const res = await fetch(avatarUrl);
        const contentType = res.headers.get('content-type') || '';
        if (!res.ok || !/^image\/(png|jpe?g|webp)$/.test(contentType)) return null;

        const bytes = new Uint8Array(await res.arrayBuffer());
        let binary = '';
        for (const byte of bytes) binary += String.fromCharCode(byte);
        return `data:${contentType};base64,${btoa(binary)}`;
    } catch {
        return null;
    }
}

import { NextRequest } from 'next/server';
import { APP_CONFIG } from '@vox-pop/web-api/config/app';
import { getAudioProxyUrl } from '@vox-pop/web-api/audio';
import type { PromptView, ProfileView, OrganizationView } from 'shared/types/views';

export const revalidate = 60;

/**
 * GET /feeds/@handle/rss
 *
 * Generates an RSS 2.0 feed of prompts for a user or organization.
 * This allows feed readers and platforms like Surf.Social to ingest
 * Vox Pop prompts as a content source.
 *
 * **Transport**: HTTP-only against core-api. PR-F decoupled this route
 * from `@/services/{feeds,prompts}` (the last in-process consumer
 * outside the people/* routes). Two upstream calls per request:
 *
 *   1. `GET /api/v1/resolve/:handle` — figures out whether the handle
 *      maps to a user or an org.
 *   2a. **User**: `GET /api/v1/users/:handle/prompts?limit=50` — uses
 *       `optionalAuth`, and because RSS deliberately forwards no auth
 *       (see below), the response is the public live-only projection.
 *   2b. **Org**: `GET /api/v1/organizations/slug/:slug/profile` —
 *       composite endpoint that returns `{ org, prompts, rssSummary }`.
 *       Public. We discard `rssSummary` (RSS feeds don't embed other
 *       RSS feeds) and ignore the redundantly-fetched `org` (we already
 *       have it from the resolve call).
 *
 * **No auth forwarding.** Although `coreApiFetch` in
 * `lib/api/core-api-fetch.ts` automatically forwards the inbound
 * session cookie for orchestrators, we explicitly do NOT use it here.
 * RSS must always render the public view regardless of which (if any)
 * user happens to be hitting it — forwarding the owner's cookie would
 * leak archived prompts into the feed.
 *
 * Caching: `revalidate = 60` on the Next.js route, plus a
 * `Cache-Control` header on the response. Both layers help RSS reader
 * polling stay cheap.
 */
export async function GET(
    _req: NextRequest,
    { params }: { params: Promise<{ handle: string }> }
) {
    const { handle: rawHandle } = await params;
    const handle = decodeURIComponent(rawHandle).toLowerCase().replace(/^@/, '');

    const resolution = await resolveHandleViaHttp(handle);
    if (!resolution) {
        return new Response('Not Found', { status: 404 });
    }

    let name: string;
    let description: string;
    let avatarUrl: string | undefined;
    let prompts: PromptView[];

    if (resolution.type === 'user') {
        const { profile } = resolution;
        name = profile.displayName || profile.handle || handle;
        description = profile.bio || `Audio prompts from ${name}`;
        avatarUrl = profile.avatarUrl || undefined;
        prompts = await fetchUserPromptsViaHttp(profile.handle || handle);
    } else {
        const { org } = resolution;
        name = org.record.name;
        description = org.record.description || `Audio prompts from ${name}`;
        avatarUrl = org.record.avatarUrl || undefined;
        prompts = await fetchOrgPromptsViaHttp(org.record.slug);
    }

    const feedUrl = `${APP_CONFIG.BASE_URL}/feeds/@${handle}/rss`;
    const profileUrl = `${APP_CONFIG.BASE_URL}/@${handle}`;

    const xml = generateRss({
        title: `${name}'s Prompts on Vox Pop`,
        link: profileUrl,
        description,
        feedUrl,
        imageUrl: avatarUrl,
        handle,
        prompts,
    });

    return new Response(xml, {
        headers: {
            'Content-Type': 'application/rss+xml; charset=utf-8',
            'Cache-Control': 'public, s-maxage=60, stale-while-revalidate=300',
        },
    });
}

// ---------------------------------------------------------------------------
// HTTP fetches against core-api
// ---------------------------------------------------------------------------

/**
 * Per-request timeout for core-api fetches from this route. Matches
 * `lib/api/core-api-fetch.ts`'s 15s default — generous enough that a
 * healthy round-trip never times out, tight enough that one stuck
 * upstream can't hold a Next.js handler slot for its full 30s ceiling
 * and chain resource exhaustion under RSS-reader polling.
 */
const FETCH_TIMEOUT_MS = 15_000;

/**
 * Error class for upstream RSS fetch failures. Carries the status (or 0
 * for network/timeout failures) so the catch site can map appropriately.
 * Throwing rather than returning `[]` on `!res.ok` is important: an
 * empty array would render a syntactically-valid-but-empty RSS feed,
 * which RSS readers would happily cache — masking the outage. Throwing
 * surfaces as a 500 (Next.js default), which readers retry.
 */
class RssUpstreamError extends Error {
    constructor(public readonly status: number, public readonly path: string, message: string) {
        super(message);
        this.name = 'RssUpstreamError';
    }
}

/**
 * core-api base URL resolver. `CORE_API_BASE_URL` is set in
 * apphosting.yaml in production; absent in dev it falls back to
 * `APP_CONFIG.BASE_URL` for same-origin (used when running everything
 * locally on apps/web's port for the rare dev-mode where core-api isn't
 * separately running). Strips any trailing slash so path joins stay
 * tidy.
 */
function coreApiBase(): string {
    const base = process.env.CORE_API_BASE_URL || APP_CONFIG.BASE_URL;
    return base.replace(/\/$/, '');
}

type HandleResolution =
    | { type: 'user'; profile: ProfileView }
    | { type: 'org'; org: OrganizationView };

/**
 * Fetch a core-api endpoint with a bounded timeout. Throws
 * `RssUpstreamError` on non-2xx or network/timeout failure. Callers
 * decide how to interpret specific statuses (e.g. resolve treats 404
 * as a legit not-found, not an error).
 */
async function coreApiGet<T>(path: string): Promise<{ res: Response; body: T }> {
    const url = `${coreApiBase()}${path}`;
    let res: Response;
    try {
        res = await fetch(url, {
            cache: 'no-store',
            signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        });
    } catch (err) {
        // AbortError on timeout, TypeError on network failure, etc. —
        // surface them all uniformly so the route handler can 500.
        const message =
            err instanceof Error && err.name === 'TimeoutError'
                ? `core-api request timed out after ${FETCH_TIMEOUT_MS}ms on ${path}`
                : `core-api network failure on ${path}: ${err instanceof Error ? err.message : String(err)}`;
        throw new RssUpstreamError(0, path, message);
    }
    if (!res.ok) {
        throw new RssUpstreamError(res.status, path, `core-api ${res.status} on ${path}`);
    }
    const body = (await res.json()) as T;
    return { res, body };
}

async function resolveHandleViaHttp(handle: string): Promise<HandleResolution | null> {
    // Resolve is the one endpoint where 404 is a legit return value
    // (user typed a handle that doesn't exist) — distinguish from
    // upstream failure by handling it inline rather than letting
    // coreApiGet throw.
    const path = `/api/v1/resolve/${encodeURIComponent(handle)}`;
    const url = `${coreApiBase()}${path}`;
    let res: Response;
    try {
        res = await fetch(url, {
            cache: 'no-store',
            signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        });
    } catch (err) {
        const message =
            err instanceof Error && err.name === 'TimeoutError'
                ? `core-api request timed out after ${FETCH_TIMEOUT_MS}ms on ${path}`
                : `core-api network failure on ${path}: ${err instanceof Error ? err.message : String(err)}`;
        throw new RssUpstreamError(0, path, message);
    }
    if (res.status === 404) return null;
    if (!res.ok) {
        throw new RssUpstreamError(res.status, path, `core-api ${res.status} on ${path}`);
    }
    const body = (await res.json()) as { success: boolean; data: HandleResolution | null };
    return body.data;
}

async function fetchUserPromptsViaHttp(handle: string): Promise<PromptView[]> {
    // Paginated shape post envelope-Phase-3: `data.items` holds the array,
    // `data.nextCursor` the cursor (unused here — RSS reads a single page).
    const { body } = await coreApiGet<{
        success: boolean;
        data: { items: PromptView[]; nextCursor: string | null };
    }>(`/api/v1/users/${encodeURIComponent(handle)}/prompts?limit=50`);
    return body.data?.items ?? [];
}

async function fetchOrgPromptsViaHttp(slug: string): Promise<PromptView[]> {
    // The org-profile endpoint returns the composite payload — we only
    // need the prompts subset. `getOrgProfileData` fetches up to 100 live
    // prompts; we slice to 50 to match the original behavior.
    const { body } = await coreApiGet<{
        success: boolean;
        data: { prompts: PromptView[] };
    }>(`/api/v1/organizations/slug/${encodeURIComponent(slug)}/profile`);
    return (body.data?.prompts ?? []).slice(0, 50);
}

// --- RSS XML generation ---

function escapeXml(str: string): string {
    return str
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&apos;');
}

function toRfc2822(date: Date | string): string {
    const d = typeof date === 'string' ? new Date(date) : date;
    return d.toUTCString();
}

interface RssOptions {
    title: string;
    link: string;
    description: string;
    feedUrl: string;
    imageUrl?: string;
    handle: string;
    prompts: PromptView[];
}

function generateRss(opts: RssOptions): string {
    const items = opts.prompts.map((p) => {
        const itemLink = `${APP_CONFIG.BASE_URL}/@${opts.handle}/${p.record.id}`;
        const itemDescription = p.record.description || p.record.aiSummary || '';
        const pubDate = toRfc2822(p.record.createdAt);

        // Route the enclosure through the audio proxy (Step C of
        // specs/signed-url-migration.md) so the URL podcast clients fetch is
        // a stable proxy URL that 302s to a fresh signed URL per request.
        // Required before the storage.rules lockdown — once direct
        // firebasestorage access is denied + tokens revoked, the raw
        // `p.record.audioUrl` would 403 for podcast clients. The proxy
        // generates a signed URL (GCS-signature-validated, rules-independent)
        // on each fetch. `getAudioProxyUrl` yields an absolute URL in prod
        // (NEXT_PUBLIC_CORE_API_BASE_URL = the core-api origin) — required
        // since RSS enclosures are consumed by external clients.
        let enclosure = '';
        if (p.record.audioUrl) {
            // `getAudioProxyUrl` is absolute in prod (NEXT_PUBLIC_CORE_API_BASE_URL
            // = the core-api origin), but returns a relative `/api/v1/audio?...`
            // if that var is unset (local dev / config omission). A relative URL
            // is fine for in-app playback (the browser resolves it) but INVALID
            // in an RSS enclosure — external podcast clients can't resolve it.
            // Force absolute by prepending apps/web's origin when relative; in
            // dev, apps/web and core-api are same-origin so this resolves
            // correctly, and in prod the proxy URL is already absolute (no-op).
            let proxyUrl = getAudioProxyUrl(p.record.audioUrl);
            if (proxyUrl.startsWith('/')) {
                proxyUrl = `${APP_CONFIG.BASE_URL}${proxyUrl}`;
            }
            enclosure = `<enclosure url="${escapeXml(proxyUrl)}" type="audio/mpeg" length="0" />`;
        }

        return `    <item>
      <title>${escapeXml(p.record.title)}</title>
      <description>${escapeXml(itemDescription)}</description>
      <link>${escapeXml(itemLink)}</link>
      <guid isPermaLink="true">${escapeXml(itemLink)}</guid>
      <pubDate>${pubDate}</pubDate>
      ${enclosure}
    </item>`;
    });

    const imageBlock = opts.imageUrl
        ? `    <image>
      <url>${escapeXml(opts.imageUrl)}</url>
      <title>${escapeXml(opts.title)}</title>
      <link>${escapeXml(opts.link)}</link>
    </image>`
        : '';

    return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>${escapeXml(opts.title)}</title>
    <link>${escapeXml(opts.link)}</link>
    <description>${escapeXml(opts.description)}</description>
    <language>en</language>
    <atom:link href="${escapeXml(opts.feedUrl)}" rel="self" type="application/rss+xml" />
${imageBlock}
${items.join('\n')}
  </channel>
</rss>`;
}

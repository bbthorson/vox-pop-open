import { NextRequest, NextResponse } from 'next/server';
import { buildAtprotoClientMetadata, resolveAtprotoBaseUrl } from '@/lib/atproto/client';

export const dynamic = 'force-dynamic';

/**
 * GET /api/v1/atproto/client-metadata.json
 * Serves the AT Protocol OAuth client metadata.
 * The PDS fetches this URL to validate the OAuth client during authorization.
 *
 * The body comes from `buildAtprotoClientMetadata` — the same builder the OAuth
 * client is constructed with — so what the PDS validates here cannot drift from
 * what we actually authorize with. It used to be a second hand-written literal,
 * and adding the mobile redirect URI would have silently updated only one.
 *
 * ## Why the body depends on the request's `Host`
 *
 * In AT Protocol OAuth the **client id _is_ the metadata URL**, so this
 * document served from `admin.voxpop.audio` describes a genuinely different
 * client than the same document served from `inbox.voxpop.audio` — different
 * `client_id`, different `redirect_uris`, and a `client_name` that says so on
 * the consent screen (`specs/admin-dashboard.md` § 4). The PDS fetches whichever
 * URL the authorization request named, so deriving the body from `Host` is what
 * keeps the fetched document and the authorizing client the same client.
 *
 * Before `ADMIN_HOST` is set there is one origin and this resolves to
 * `APP_CONFIG.BASE_URL`, exactly as it did when it read that constant directly.
 *
 * @see https://atproto.com/specs/oauth#client-metadata
 */
export async function GET(req: NextRequest) {
    const metadata = buildAtprotoClientMetadata(resolveAtprotoBaseUrl(req));

    return NextResponse.json(metadata, {
        headers: {
            'Content-Type': 'application/json',
            // `Vary: Host` because the body is now per-origin. Cloudflare keys
            // its cache on the full URL including host, so this changes nothing
            // at our edge — it is for any intermediary that does not.
            'Cache-Control': 'public, max-age=3600',
            Vary: 'Host',
        },
    });
}

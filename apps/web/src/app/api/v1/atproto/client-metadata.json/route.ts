import { NextRequest, NextResponse } from 'next/server';
import { canonicalRequest, getAtprotoAuth } from '@/lib/atproto/auth';

export const dynamic = 'force-dynamic';

/**
 * GET /api/v1/atproto/client-metadata.json
 * Serves the AT Protocol OAuth client metadata.
 * The PDS fetches this URL to validate the OAuth client during authorization.
 *
 * The body comes from `@bbthorson/atproto-cf-auth` (`lib/atproto/auth.ts`), the
 * same instance that authorizes, so what the PDS validates here cannot drift
 * from what we actually authorize with. It names both redirect URIs: the
 * browser's `/callback`, and apps/mobile's `/callback/mobile`, which still runs
 * on its own client (`lib/atproto/client.ts`) against this same document.
 *
 * ## Why the body depends on the request's `Host`
 *
 * In AT Protocol OAuth the **client id _is_ the metadata URL**, so this
 * document served from `admin.voxpop.audio` describes a genuinely different
 * client than the same document served from `inbox.voxpop.audio` — different
 * `client_id`, different `redirect_uris`, and a `client_name` that says so on
 * the consent screen (`specs/admin-dashboard.md` § 4). Any other `Host` is
 * served the dashboard's document: `canonicalRequest` pins the origin.
 *
 * @see https://atproto.com/specs/oauth#client-metadata
 */
export async function GET(req: NextRequest) {
    const request = canonicalRequest(req);
    const metadata = getAtprotoAuth().clientMetadata(new URL(request.url).origin);

    return NextResponse.json(metadata, {
        headers: {
            'Content-Type': 'application/json',
            // `Vary: Host` because the body is per-origin. Cloudflare keys its
            // cache on the full URL including host, so this changes nothing at
            // our edge — it is for any intermediary that does not.
            'Cache-Control': 'public, max-age=3600',
            Vary: 'Host',
        },
    });
}
